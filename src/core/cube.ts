import { Config, Sandbox, Template, Volume, VolumeMount } from '@cubesandbox/sdk';
import type { CubeadeConfig, ExecResult, FileItem, SandboxLogsResult, SnapshotItem, TemplateDetail, TemplateItem, VolumeItem } from './types.js';
import {
  normalizeRemote,
  type CreateSandboxOptions,
  type NetworkPolicy,
  type PtyOptions,
  type PtySession,
  type RemoteSandbox,
  type SandboxProvider,
} from './provider.js';

/**
 * Turn a CubeProxy 502/404 on the envd port into an actionable message: it
 * almost always means the template image does not run envd (port 49983), so
 * exec / PTY / files / metrics are unavailable for that sandbox.
 */
export function explainEnvdError(e: unknown): Error {
  const msg = e instanceof Error ? e.message : String(e);
  if (/HTTP 502/.test(msg) && /openresty|Bad Gateway|502/i.test(msg)) {
    return new Error(
      '该沙箱模板没有运行 envd（数据面 49983 端口返回 502 Bad Gateway），所以终端/执行命令/文件等能力不可用。' +
        '请改用包含 envd 的模板（如 sandbox-code / agent-browser 模板），或按 CubeSandbox 文档「Custom Template Images」在镜像里加入 envd 并暴露 49983 端口后重建模板。' +
        ` 原始错误：${msg.slice(0, 240)}`,
    );
  }
  return e instanceof Error ? e : new Error(msg);
}

export class CubeProvider implements SandboxProvider {
  readonly kind = 'cube' as const;
  private cache = new Map<string, Sandbox>();

  constructor(private cfg: CubeadeConfig) {}

  private config(): Config {
    return new Config({
      apiUrl: this.cfg.apiUrl,
      apiKey: this.cfg.apiKey || null,
      templateId: this.cfg.templateId || null,
      proxyNodeIp: this.cfg.proxyNodeIp || null,
      proxyPort: this.cfg.proxyPort || 80,
      proxyScheme: this.cfg.proxyScheme || 'http',
      sandboxDomain: this.cfg.sandboxDomain || 'cube.app',
    });
  }

  private async sb(id: string): Promise<Sandbox> {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const s = await Sandbox.connect(id, { config: this.config() });
    this.cache.set(id, s);
    return s;
  }

  private async withSb<T>(id: string, fn: (sb: Sandbox) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.sb(id));
    } catch (e) {
      // Drop the cached handle; the next call reconnects (and auto-resumes if paused).
      this.cache.delete(id);
      throw explainEnvdError(e);
    }
  }

  private async raw(method: string, path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = {};
    if (this.cfg.apiKey) headers.Authorization = `Bearer ${this.cfg.apiKey}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${this.cfg.apiUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* keep text */
    }
    if (!res.ok) {
      const msg = (data && (data.message || data.error || data.detail)) || text || res.statusText;
      throw new Error(`CubeAPI ${method} ${path} -> ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    }
    return data;
  }

  async health(): Promise<{ ok: boolean; detail?: unknown }> {
    try {
      const detail = await Sandbox.health(this.config());
      return { ok: true, detail };
    } catch (e: any) {
      return { ok: false, detail: e?.message ?? String(e) };
    }
  }

  async listRemote(): Promise<RemoteSandbox[]> {
    const out = new Map<string, RemoteSandbox>();
    try {
      const list = await Sandbox.list(this.config());
      for (const r of list) {
        const n = normalizeRemote(r);
        if (n.id) out.set(n.id, n);
      }
    } catch {
      /* v1 list may be unavailable on some deployments */
    }
    try {
      const listV2 = await Sandbox.listV2(this.config());
      for (const r of listV2) {
        const n = normalizeRemote(r);
        if (n.id) out.set(n.id, { ...out.get(n.id), ...n });
      }
    } catch {
      /* v2 list may be unavailable on older servers; v1 result is enough */
    }
    return [...out.values()];
  }

  async getInfo(id: string): Promise<Record<string, any>> {
    return this.raw('GET', `/sandboxes/${encodeURIComponent(id)}`);
  }

  async create(opts: CreateSandboxOptions): Promise<{ id: string; trafficAccessToken?: string }> {
    const template = opts.template || this.cfg.templateId || undefined;
    const network: Record<string, unknown> = {};
    if (opts.allowPublicTraffic !== undefined) network.allowPublicTraffic = opts.allowPublicTraffic;
    if (opts.allowOut?.length) network.allowOut = opts.allowOut;
    if (opts.denyOut?.length) network.denyOut = opts.denyOut;
    const sb = await Sandbox.create({
      template,
      envVars: opts.envs,
      metadata: opts.metadata,
      cpuCount: opts.vcpus ? opts.vcpus * 1000 : undefined,
      memoryMb: opts.memMiB,
      rootfsSize: opts.rootfsSize || undefined,
      timeout: opts.timeoutSec,
      allowInternetAccess: opts.allowInternetAccess,
      network: Object.keys(network).length ? (network as any) : undefined,
      volumeMounts: opts.volumeMounts?.length
        ? Object.fromEntries(
            opts.volumeMounts.map((m) => [
              m.path,
              m.readOnly ? new VolumeMount(m.volumeId, { readOnly: true }) : m.volumeId,
            ]),
          )
        : undefined,
      config: this.config(),
    });
    const created: any = (sb as any)._data ?? (sb as any);
    this.cache.set(sb.sandboxId, sb);
    return { id: sb.sandboxId, trafficAccessToken: sb.trafficAccessToken || created?.trafficAccessToken || undefined };
  }

  async connect(id: string): Promise<void> {
    this.cache.delete(id);
    await this.sb(id);
  }

  async pause(id: string): Promise<void> {
    try {
      await (await this.sb(id)).pause();
    } finally {
      this.cache.delete(id);
    }
  }

  async resume(id: string): Promise<void> {
    await this.connect(id);
  }

  async setTimeout(id: string, seconds: number): Promise<void> {
    await this.withSb(id, (sb) => sb.setTimeout(seconds));
  }

  async updateNetwork(id: string, policy: NetworkPolicy): Promise<void> {
    await this.withSb(id, (sb) =>
      sb.updateNetwork({
        allowInternetAccess: policy.allowInternetAccess,
        allowPublicTraffic: policy.allowPublicTraffic,
        allowOut: policy.allowOut,
        denyOut: policy.denyOut,
      }),
    );
  }

  async fork(id: string, count: number): Promise<{ sandboxId: string; error?: string }[]> {
    const entries = await this.withSb(id, (sb) =>
      sb.fork({ count: Math.min(100, Math.max(1, Math.floor(count))) }),
    );
    return entries.map((e: any) =>
      e instanceof Error
        ? { sandboxId: '', error: e.message }
        : { sandboxId: String(e?.sandboxId ?? e?.sandboxID ?? ''), error: e?.error?.message },
    );
  }

  async getLogs(
    id: string,
    opts?: { limit?: number; tail?: boolean; cursor?: number; cursorSeq?: number },
  ): Promise<SandboxLogsResult> {
    const q = new URLSearchParams();
    if (opts?.limit) q.set('limit', String(Math.min(2000, Math.max(1, Math.floor(opts.limit)))));
    if (opts?.tail) q.set('tail', 'true');
    if (opts?.cursor !== undefined) q.set('cursor', String(opts.cursor));
    if (opts?.cursorSeq !== undefined) q.set('cursorSeq', String(opts.cursorSeq));
    const qs = q.toString();
    return this.raw('GET', `/v2/sandboxes/${encodeURIComponent(id)}/logs${qs ? '?' + qs : ''}`);
  }

  async exposedPortEndpoint(id: string, port: number): Promise<string> {
    return this.raw('GET', `/sandboxes/${encodeURIComponent(id)}/exposed-ports/${port}`).then((d) => String(d?.endpoint ?? ''));
  }

  async volumeList(): Promise<VolumeItem[]> {
    const list = await Volume.list({ config: this.config() });
    return (list ?? []).map((v: any) => ({ volumeId: String(v.volumeId ?? v.volumeID ?? v.id ?? ''), name: v.name, token: v.token || undefined }));
  }

  async volumeCreate(name?: string, sizeMB?: number): Promise<VolumeItem> {
    const body: Record<string, unknown> = {};
    if (name) body.name = name;
    if (sizeMB) body.sizeMB = sizeMB;
    const v = await this.raw('POST', '/volumes', body);
    return { volumeId: String(v.volumeID ?? v.volumeId ?? ''), name: v.name, token: v.token || undefined };
  }

  async volumeDelete(id: string): Promise<boolean> {
    return Volume.destroy(id, { config: this.config() });
  }

  async attachVolume(id: string, volumeId: string, path: string, readOnly = false): Promise<void> {
    await this.withSb(id, (sb) => sb.attachVolume(volumeId, path, readOnly));
  }

  async templateDetail(id: string): Promise<TemplateDetail> {
    const t: any = await this.raw('GET', `/templates/${encodeURIComponent(id)}`);
    return {
      id: String(t.templateID ?? t.templateId ?? t.id ?? ''),
      alias: t.aliases?.[0] ?? t.alias ?? undefined,
      aliases: t.aliases ?? [],
      status: t.status ?? t.state,
      imageInfo: t.imageInfo,
      instanceType: t.instanceType,
      version: t.version,
      createdAt: t.createdAt,
      cpuCount: t.cpuCount,
      memoryMb: t.memoryMb,
      allowInternetAccess: t.allowInternetAccess,
    };
  }

  async templateSetAlias(id: string, alias: string | null): Promise<TemplateDetail> {
    const t = await Template.setAlias(id, alias, { config: this.config() });
    return {
      id: t.templateId,
      alias: t.name || undefined,
      status: t.status,
      aliases: alias ? [alias] : [],
      instanceType: t.instanceType,
      version: t.version,
    };
  }

  async templateBuild(opts: Record<string, unknown>): Promise<{ templateId: string; buildId: string; status: string }> {
    const b = await Template.build(opts as any);
    return { templateId: b.templateId, buildId: b.buildId, status: b.status || String((b as any).phase || 'queued') };
  }

  async kill(id: string): Promise<void> {
    try {
      await this.raw('DELETE', `/sandboxes/${encodeURIComponent(id)}`);
    } finally {
      this.cache.delete(id);
    }
  }

  async exec(id: string, cmd: string, opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number }): Promise<ExecResult> {
    const res = await this.withSb(id, (sb) =>
      sb.commands.run(cmd, { cwd: opts?.cwd, envs: opts?.envs, timeoutMs: opts?.timeoutMs }),
    );
    return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: res.exitCode ?? 0 };
  }

  async createPty(id: string, opts: PtyOptions): Promise<PtySession> {
    const sb = await this.sb(id);
    let handle: Awaited<ReturnType<Sandbox['pty']['create']>>;
    try {
      handle = await sb.pty.create(
        { rows: opts.rows || 24, cols: opts.cols || 80 },
        { cwd: opts.cwd, envs: opts.envs, timeoutMs: 0 },
      );
    } catch (e) {
      this.cache.delete(id);
      throw explainEnvdError(e);
    }
    let closed = false;
    // NOTE: PtyHandle has a single event stream — wait(onData) is the only
    // consumer. Iterating `handle` and calling `wait()` at the same time makes
    // the two race for chunks (symptom: terminal shows only the first bytes
    // and never the prompt).
    handle
      .wait((chunk) => {
        if (closed) return;
        opts.onData(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      })
      .then((code) => {
        if (!closed) opts.onExit(code ?? null);
      })
      .catch((e: any) => {
        if (!closed) opts.onError?.(e?.message ?? String(e));
      });

    if (opts.command) {
      const cmd = opts.command.trim();
      if (cmd) {
        const launch = opts.cwd ? `cd ${JSON.stringify(opts.cwd)} 2>/dev/null; ${cmd}` : cmd;
        setTimeout(() => {
          handle.sendStdin(launch + '\n').catch(() => {});
        }, 250);
      }
    }

    return {
      id: String(handle.pid),
      write: (data) => {
        handle.sendStdin(data).catch(() => {});
      },
      resize: (rows, cols) => {
        handle.resize({ rows, cols }).catch(() => {});
      },
      kill: () => {
        closed = true;
        handle.kill().catch(() => {});
      },
      disconnect: () => {
        closed = true;
        handle.disconnect();
      },
    };
  }

  async filesList(id: string, path: string): Promise<FileItem[]> {
    return this.withSb(id, async (sb) => {
      const raw = (await sb.files.list(path)) as Record<string, any>[];
      const items = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.entries) ? (raw as any).entries : [];
      return items.map((e: Record<string, any>) => {
        const name = String(e.name ?? (typeof e.path === 'string' ? e.path.split('/').pop() : '') ?? '');
        const type = String(e.type ?? '');
        const isDir = e.isDir === true || /DIR/i.test(type);
        const parent = path.endsWith('/') ? path : path + '/';
        return {
          name,
          path: typeof e.path === 'string' && e.path.startsWith('/') ? e.path : parent + name,
          isDir,
          size: Number(e.size ?? 0),
          modified: e.modifiedTime ?? e.modified ?? e.mtime ?? undefined,
        };
      });
    });
  }

  async filesRead(id: string, path: string): Promise<Buffer> {
    const bytes = await this.withSb(id, (sb) => sb.files.read(path, { format: 'bytes' as const }));
    return Buffer.from(bytes as Uint8Array);
  }

  async filesWrite(id: string, path: string, data: Buffer | string): Promise<void> {
    await this.withSb(id, (sb) => sb.files.write(path, data as any));
  }

  async filesRemove(id: string, path: string): Promise<void> {
    await this.withSb(id, (sb) => sb.files.remove(path));
  }

  async filesMkdir(id: string, path: string): Promise<void> {
    await this.withSb(id, (sb) => sb.files.makeDir(path));
  }

  async snapshotCreate(
    id: string,
    opts?: { name?: string; ttlSeconds?: number; mode?: 'full' | 'fs-only' },
  ): Promise<{ snapshotId: string }> {
    if (opts?.mode) {
      // SDK createSnapshot only forwards ttlSeconds; send mode (full | fs-only) directly.
      const body: Record<string, unknown> = {};
      if (opts.name) body.name = opts.name;
      if (opts.ttlSeconds !== undefined) body.ttlSeconds = opts.ttlSeconds;
      body.mode = opts.mode;
      const snap = await this.raw('POST', `/sandboxes/${encodeURIComponent(id)}/snapshots`, body);
      return { snapshotId: String(snap?.snapshotID ?? snap?.snapshotId ?? '') };
    }
    const snap: any = await this.withSb(id, (sb) =>
      sb.createSnapshot(opts?.name, { ttlSeconds: opts?.ttlSeconds }),
    );
    return { snapshotId: String(snap?.snapshotId ?? snap?.snapshotID ?? snap?.id ?? snap?.templateId ?? '') };
  }

  async snapshotList(): Promise<SnapshotItem[]> {
    const { snapshots } = await Sandbox.listSnapshots({ limit: 100, config: this.config() });
    return (snapshots ?? []).map((s: any) => ({
      snapshotId: String(s.snapshotId ?? s.snapshotID ?? s.id ?? s.templateId ?? ''),
      name: s.name ?? (Array.isArray(s.names) ? s.names[0] : undefined),
      sandboxId: s.sandboxId ?? s.sandboxID ?? s.originSandboxID,
      templateId: s.templateId ?? s.templateID,
      createdAt: s.createdAt ?? s.created_at ?? s.createdTime,
      status: s.status ?? s.state,
      expiresAt: s.expiresAt,
      mode: s.mode,
      backend: s.backend,
    }));
  }

  async snapshotDelete(idOrName: string): Promise<boolean> {
    return Sandbox.deleteSnapshot(idOrName, { config: this.config() });
  }

  async rollback(id: string, snapshotId: string): Promise<void> {
    await this.withSb(id, (sb) => sb.rollback(snapshotId));
  }

  async templatesList(): Promise<TemplateItem[]> {
    const list = await Template.list({ config: this.config() });
    return (list ?? []).map((t: any) => ({
      id: String(t.templateId ?? t.templateID ?? t.id ?? ''),
      alias: t.alias ?? (Array.isArray(t.aliases) ? t.aliases[0] : undefined),
      status: t.status ?? t.state,
      imageInfo: t.imageInfo,
    }));
  }

  getHost(id: string, port: number): { host: string; url: string } {
    const domain = this.cfg.sandboxDomain || 'cube.app';
    const host = `${port}-${id}.${domain}`;
    const scheme = this.cfg.proxyScheme || 'http';
    const portPart = this.cfg.proxyPort && this.cfg.proxyPort !== 80 && this.cfg.proxyPort !== 443 ? `:${this.cfg.proxyPort}` : '';
    // Prefer CubeProxy path-mode URLs when a proxy node IP is configured: they
    // work straight from a browser without wildcard DNS for *.cube.app.
    if (this.cfg.proxyNodeIp) {
      return { host, url: `${scheme}://${this.cfg.proxyNodeIp}${portPart}/sandbox/${id}/${port}/` };
    }
    return { host, url: `${scheme}://${host}${portPart}` };
  }
}
