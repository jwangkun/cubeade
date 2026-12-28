import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import type { CubeadeConfig, ExecResult, FileItem, SnapshotItem, TemplateItem } from './types.js';
import type {
  CreateSandboxOptions,
  PtyOptions,
  PtySession,
  RemoteSandbox,
  SandboxProvider,
} from './provider.js';

interface MockBox {
  id: string;
  state: 'running' | 'paused' | 'stopped';
  metadata: Record<string, string>;
  template?: string;
  createdAt: string;
  envs: Record<string, string>;
  snapshots: { snapshotId: string; name?: string; createdAt: string }[];
}

interface MockDb {
  boxes: MockBox[];
}

/**
 * Offline demo provider. Sandboxes live under ~/.cubeade/mock/<id>/root and are
 * backed by the local machine (bash / real files), so the whole UI + CLI can be
 * exercised without a CubeSandbox deployment. Never use for real isolation.
 */
export class MockProvider implements SandboxProvider {
  readonly kind = 'mock' as const;
  private db: MockDb;
  private dbPath: string;
  private readonly templates: TemplateItem[] = [
    { id: 'code', alias: 'code', status: 'READY' },
    { id: 'desktop', alias: 'desktop', status: 'READY' },
    { id: 'agent-browser', alias: 'agent-browser', status: 'READY' },
  ];

  constructor(private cfg: CubeadeConfig) {
    const dir = this.baseDir();
    fs.mkdirSync(dir, { recursive: true });
    this.dbPath = path.join(dir, 'db.json');
    try {
      this.db = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      if (!Array.isArray(this.db.boxes)) this.db.boxes = [];
    } catch {
      this.db = { boxes: [] };
    }
  }

  private baseDir(): string {
    return process.env.CUBEADE_HOME ? path.join(process.env.CUBEADE_HOME, 'mock') : path.join(os.homedir(), '.cubeade', 'mock');
  }

  private save(): void {
    fs.writeFileSync(this.dbPath, JSON.stringify(this.db, null, 2));
  }

  private box(id: string): MockBox {
    const b = this.db.boxes.find((x) => x.id === id);
    if (!b) throw new Error(`Sandbox ${id} not found`);
    return b;
  }

  private root(id: string): string {
    const r = path.join(this.baseDir(), 'sandboxes', id, 'root');
    fs.mkdirSync(r, { recursive: true });
    return r;
  }

  private resolvePath(id: string, p: string): string {
    const root = this.root(id);
    const clean = path.posix.normalize('/' + (p || '/')).replace(/^\/+/, '');
    const abs = path.resolve(root, clean);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Path escapes sandbox root');
    return abs;
  }

  /** Host path backing a sandbox path (used by sync in mock mode). */
  hostPath(id: string, p: string): string {
    return this.resolvePath(id, p);
  }

  async health(): Promise<{ ok: boolean; detail?: unknown }> {
    return { ok: true, detail: { mock: true } };
  }

  async listRemote(): Promise<RemoteSandbox[]> {
    return this.db.boxes.map((b) => ({ id: b.id, state: b.state, metadata: b.metadata, template: b.template }));
  }

  async getInfo(id: string): Promise<Record<string, any>> {
    const b = this.box(id);
    return { sandboxId: b.id, state: b.state, metadata: b.metadata, templateId: b.template, createdAt: b.createdAt };
  }

  async create(opts: CreateSandboxOptions): Promise<{ id: string }> {
    const id = 'mock-' + crypto.randomBytes(6).toString('hex');
    const b: MockBox = {
      id,
      state: 'running',
      metadata: opts.metadata ?? {},
      template: opts.template || this.cfg.templateId || 'code',
      createdAt: new Date().toISOString(),
      envs: opts.envs ?? {},
      snapshots: [],
    };
    this.db.boxes.push(b);
    this.save();
    const root = this.root(id);
    fs.mkdirSync(path.join(root, 'workspace'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'), { recursive: true });
    // A tiny welcome file so the file browser is not empty.
    fs.writeFileSync(
      path.join(root, 'workspace', 'README.md'),
      '# CubeADE mock sandbox\n\nThis sandbox is in offline demo mode (CUBEADE_MOCK=1).\n',
    );
    return { id };
  }

  async connect(id: string): Promise<void> {
    const b = this.box(id);
    if (b.state !== 'running') {
      b.state = 'running';
      this.save();
    }
  }

  async pause(id: string): Promise<void> {
    const b = this.box(id);
    b.state = 'paused';
    this.save();
  }

  async resume(id: string): Promise<void> {
    await this.connect(id);
  }

  async kill(id: string): Promise<void> {
    this.db.boxes = this.db.boxes.filter((b) => b.id !== id);
    this.save();
    try {
      fs.rmSync(path.join(this.baseDir(), 'sandboxes', id), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  async exec(id: string, cmd: string, opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number }): Promise<ExecResult> {
    const b = this.box(id);
    if (b.state !== 'running') throw new Error(`Sandbox ${id} is ${b.state}; resume it first`);
    const cwd = this.resolvePath(id, opts?.cwd || '/workspace');
    fs.mkdirSync(cwd, { recursive: true });
    return new Promise((resolve) => {
      execFile(
        '/bin/bash',
        ['-lc', cmd],
        {
          cwd,
          env: { ...process.env, ...b.envs, ...(opts?.envs ?? {}), HOME: this.resolvePath(id, '/home'), CUBEADE_SANDBOX: id },
          timeout: opts?.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 0,
          maxBuffer: 16 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
          resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && !String(stderr) ? String(err.message) : ''), exitCode: code });
        },
      );
    });
  }

  async createPty(id: string, opts: PtyOptions): Promise<PtySession> {
    const b = this.box(id);
    if (b.state !== 'running') throw new Error(`Sandbox ${id} is ${b.state}; resume it first`);
    const cwd = this.resolvePath(id, opts.cwd || '/workspace');
    fs.mkdirSync(cwd, { recursive: true });
    const child = spawn('/bin/bash', ['--noprofile', '--norc', '-i'], {
      cwd,
      env: {
        ...process.env,
        ...b.envs,
        ...(opts.envs ?? {}),
        HOME: this.resolvePath(id, '/home'),
        PS1: '\\[\\e[32m\\]cubeade\\[\\e[0m\\]:\\[\\e[34m\\]\\w\\[\\e[0m\\]$ ',
        TERM: 'xterm-256color',
        CUBEADE_SANDBOX: id,
      },
    });
    child.stdout.on('data', (d: Buffer) => opts.onData(d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => opts.onData(d.toString('utf8')));
    child.on('exit', (code) => opts.onExit(code));
    child.on('error', (e) => opts.onError?.(e.message));
    if (opts.command && opts.command.trim()) {
      setTimeout(() => child.stdin.write(opts.command!.trim() + '\n'), 200);
    }
    return {
      id: String(child.pid ?? 'mock-pty'),
      write: (data) => child.stdin.write(data),
      resize: () => {},
      kill: () => child.kill('SIGKILL'),
      disconnect: () => child.kill('SIGHUP'),
    };
  }

  async filesList(id: string, p: string): Promise<FileItem[]> {
    const abs = this.resolvePath(id, p || '/');
    if (!fs.existsSync(abs)) return [];
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    return entries.map((e) => {
      const full = path.join(abs, e.name);
      let size = 0;
      let modified: string | undefined;
      try {
        const st = fs.statSync(full);
        size = st.size;
        modified = st.mtime.toISOString();
      } catch {
        /* ignore */
      }
      const rel = path.posix.join(p || '/', e.name);
      return { name: e.name, path: rel, isDir: e.isDirectory(), size, modified };
    });
  }

  async filesRead(id: string, p: string): Promise<Buffer> {
    return fs.readFileSync(this.resolvePath(id, p));
  }

  async filesWrite(id: string, p: string, data: Buffer | string): Promise<void> {
    const abs = this.resolvePath(id, p);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
  }

  async filesRemove(id: string, p: string): Promise<void> {
    fs.rmSync(this.resolvePath(id, p), { recursive: true, force: true });
  }

  async filesMkdir(id: string, p: string): Promise<void> {
    fs.mkdirSync(this.resolvePath(id, p), { recursive: true });
  }

  async snapshotCreate(id: string, opts?: { name?: string }): Promise<{ snapshotId: string }> {
    const name = typeof opts === 'string' ? opts : opts?.name;
    const b = this.box(id);
    // Copy current root into a snapshot directory.
    const snapId = 'snap-' + crypto.randomBytes(5).toString('hex');
    const from = this.root(id);
    const to = path.join(this.baseDir(), 'snapshots', snapId);
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true });
    b.snapshots.push({ snapshotId: snapId, name, createdAt: new Date().toISOString() });
    this.save();
    return { snapshotId: snapId };
  }

  async snapshotList(): Promise<SnapshotItem[]> {
    const items: SnapshotItem[] = [];
    for (const b of this.db.boxes) {
      for (const s of b.snapshots) {
        items.push({ snapshotId: s.snapshotId, name: s.name, sandboxId: b.id, createdAt: s.createdAt, status: 'ready' });
      }
    }
    return items;
  }

  async snapshotDelete(idOrName: string): Promise<boolean> {
    let removed = false;
    for (const b of this.db.boxes) {
      const before = b.snapshots.length;
      b.snapshots = b.snapshots.filter((s) => s.snapshotId !== idOrName && s.name !== idOrName);
      if (b.snapshots.length !== before) removed = true;
    }
    if (removed) {
      this.save();
      fs.rmSync(path.join(this.baseDir(), 'snapshots', idOrName), { recursive: true, force: true });
    }
    return removed;
  }

  async rollback(id: string, snapshotId: string): Promise<void> {
    const b = this.box(id);
    if (!b.snapshots.some((s) => s.snapshotId === snapshotId)) throw new Error(`Snapshot ${snapshotId} not found for ${id}`);
    const from = path.join(this.baseDir(), 'snapshots', snapshotId);
    const to = this.root(id);
    fs.cpSync(from, to, { recursive: true });
  }

  async templatesList(): Promise<TemplateItem[]> {
    return this.templates;
  }

  getHost(id: string, port: number): { host: string; url: string } {
    const host = `localhost:${port}`;
    return { host, url: `http://${host}` };
  }
}
