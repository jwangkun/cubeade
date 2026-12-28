import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import type {
  CubeadeConfig,
  ExecResult,
  FileItem,
  SandboxLogsResult,
  SandboxRecord,
  SandboxView,
  SnapshotItem,
  TemplateDetail,
  TemplateItem,
  VolumeItem,
} from './types.js';
import { Store } from './store.js';
import { CubeProvider } from './cube.js';
import { MockProvider } from './mock.js';
import { configSignature, type CreateSandboxOptions, type NetworkPolicy, type PtyOptions, type PtySession, type SandboxProvider } from './provider.js';

export const DEFAULT_DESKTOP_PORT = 6080;
export const DEFAULT_TAKEOVER_IDLE_SECONDS = 60;
export const DEFAULT_AGENT_PATTERNS = 'claude|codex|opencode|playwright';

export interface AgentProcess {
  pid: number;
  command: string;
}

export interface DesktopStatus {
  controller: 'agent' | 'human';
  desktopPort: number;
  takeoverIdleSeconds: number;
  agentPatterns: string;
  humanSince?: string;
  lastHumanInputAt?: string;
  idleRemainingSeconds: number;
  host: string;
  url: string;
  /** true when Xvfb + x11vnc + websockify/noVNC are actually running inside the sandbox */
  desktopRunning: boolean;
  agentProcesses: AgentProcess[];
}

export interface SandboxMetrics {
  load1: number[];
  cpuCount: number;
  cpuPercent: number | null;
  memTotalMiB: number;
  memUsedMiB: number;
  diskTotalMiB: number;
  diskUsedMiB: number;
  uptimeSeconds: number;
  processes: AgentProcess[];
}

export interface CreateInput {
  name?: string;
  template?: string;
  vcpus?: number;
  memMiB?: number;
  rootfsSize?: string;
  autoSuspendMinutes?: number;
  maxRunMinutes?: number;
  labels?: Record<string, string>;
  envs?: Record<string, string>;
  allowInternetAccess?: boolean;
  allowPublicTraffic?: boolean;
  allowOut?: string[];
  denyOut?: string[];
  volumeMounts?: { volumeId: string; path: string; readOnly?: boolean }[];
}

const ADJECTIVES = ['swift', 'calm', 'bright', 'lunar', 'amber', 'quiet', 'rapid', 'noble', 'vivid', 'polar', 'cobalt', 'misty'];
const NOUNS = ['falcon', 'otter', 'maple', 'harbor', 'comet', 'willow', 'cedar', 'ridge', 'ember', 'delta', 'orbit', 'pine'];

function randomName(): string {
  const a = ADJECTIVES[crypto.randomInt(ADJECTIVES.length)];
  const n = NOUNS[crypto.randomInt(NOUNS.length)];
  return `${a}-${n}-${crypto.randomInt(1000, 9999)}`;
}

function normState(s: string | undefined): string {
  const v = String(s ?? '').toLowerCase();
  if (!v) return 'unknown';
  if (v === 'running' || v === 'ready') return 'running';
  if (v === 'paused' || v === 'pausing' || v === 'suspending') return 'paused';
  if (v === 'stopped' || v === 'exited' || v === 'killed' || v === 'terminated') return 'stopped';
  if (v === 'creating' || v === 'starting' || v === 'pending') return 'creating';
  return v;
}

export class Runtime {
  config: CubeadeConfig;
  store: Store;
  provider: SandboxProvider;
  private sig: string;
  private lastRefresh = 0;
  private refreshing?: Promise<void>;

  constructor(config: CubeadeConfig, store = new Store()) {
    this.config = config;
    this.store = store;
    this.sig = configSignature(config);
    this.provider = this.buildProvider();
  }

  private buildProvider(): SandboxProvider {
    return this.config.mock ? new MockProvider(this.config) : new CubeProvider(this.config);
  }

  setConfig(cfg: CubeadeConfig): void {
    this.config = cfg;
    const sig = configSignature(cfg);
    if (sig !== this.sig) {
      this.sig = sig;
      this.provider = this.buildProvider();
    }
  }

  /** Pull live states from the provider and reconcile with local records. */
  async refresh(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastRefresh < 1500) return;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      let remote: Awaited<ReturnType<SandboxProvider['listRemote']>>;
      try {
        remote = await this.provider.listRemote();
      } catch (e: any) {
        console.warn('[cubeade] refresh failed:', e?.message ?? e);
        this.lastRefresh = Date.now();
        return;
      }
      const seen = new Set<string>();
      for (const r of remote) {
        seen.add(r.id);
        const rec = this.store.byId(r.id);
        const state = normState(r.state);
        if (rec) {
          rec.state = state;
          if (state === 'running' && !rec.runningSince) rec.runningSince = new Date().toISOString();
          if (state !== 'running') rec.runningSince = undefined;
          if (r.template && !rec.template) rec.template = r.template;
          if (r.allowInternetAccess !== undefined) rec.allowInternetAccess = r.allowInternetAccess;
          if (r.allowPublicTraffic !== undefined) rec.allowPublicTraffic = r.allowPublicTraffic;
          if (r.trafficAccessToken) rec.trafficAccessToken = r.trafficAccessToken;
        } else {
          this.store.upsert({
            id: r.id,
            name: r.metadata?.cubeade_name || r.metadata?.name || randomName(),
            template: r.template,
            createdAt: new Date().toISOString(),
            desiredState: state === 'paused' ? 'paused' : 'running',
            state,
            // Only sandboxes we created (metadata.cubeade) are governed by our sleep policy;
            // foreign sandboxes discovered on the cluster are left alone.
            autoSuspendMinutes: r.metadata?.cubeade ? this.config.defaultAutoSuspendMinutes : 0,
            maxRunMinutes: r.metadata?.cubeade ? this.config.defaultMaxRunMinutes : -1,
            lastActivityAt: new Date().toISOString(),
            runningSince: state === 'running' ? new Date().toISOString() : undefined,
            labels: Object.fromEntries(Object.entries(r.metadata ?? {}).filter(([k]) => !k.startsWith('cubeade'))),
            allowInternetAccess: r.allowInternetAccess,
            allowPublicTraffic: r.allowPublicTraffic,
            trafficAccessToken: r.trafficAccessToken,
            ports: [],
          });
        }
      }
      for (const rec of this.store.all()) {
        if (!seen.has(rec.id)) {
          const age = Date.now() - new Date(rec.createdAt).getTime();
          if (rec.state === 'creating' || age < 90_000) rec.state = 'creating';
          else if (rec.state !== 'stopped') {
            rec.state = 'stopped';
            rec.runningSince = undefined;
          }
        }
      }
      this.store.persist();
      this.lastRefresh = Date.now();
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  async list(): Promise<SandboxView[]> {
    await this.refresh(true);
    return this.store
      .all()
      .map((r) => ({ ...r, remote: false }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  resolve(ref: string): SandboxRecord {
    const rec = this.store.resolve(ref);
    if (!rec) throw new Error(`Sandbox "${ref}" not found`);
    return rec;
  }

  async get(ref: string): Promise<SandboxRecord> {
    await this.refresh(true);
    return this.resolve(ref);
  }

  async create(input: CreateInput): Promise<SandboxRecord> {
    const cfg = this.config;
    const name = (input.name || randomName()).trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(name)) {
      throw new Error('Name must match [a-zA-Z0-9][a-zA-Z0-9._-]{0,62}');
    }
    if (this.store.byName(name)) throw new Error(`A sandbox named "${name}" already exists`);
    const template = input.template || cfg.templateId || undefined;
    if (!cfg.mock && !template) {
      throw new Error('No template configured. Set CUBE_TEMPLATE_ID / template in settings, or pick a template.');
    }
    const metadata: Record<string, string> = { cubeade: '1', cubeade_name: name, ...(input.labels ?? {}) };
    const envs = { ...cfg.agentEnv, ...(input.envs ?? {}) };
    if (input.vcpus && (input.vcpus < 1 || input.vcpus > 64)) throw new Error('vcpus must be between 1 and 64');
    if (input.memMiB && (input.memMiB < 128 || input.memMiB > 262144)) throw new Error('memMiB out of range');

    let id: string;
    let trafficAccessToken: string | undefined;
    try {
      const created = await this.provider.create({
        template,
        vcpus: input.vcpus,
        memMiB: input.memMiB,
        rootfsSize: input.rootfsSize,
        envs,
        metadata,
        timeoutSec: -1, // never let the server idle-kill; CubeADE's own policy handles pause
        allowInternetAccess: input.allowInternetAccess,
        allowPublicTraffic: input.allowPublicTraffic,
        allowOut: input.allowOut,
        denyOut: input.denyOut,
        volumeMounts: input.volumeMounts,
      });
      id = created.id;
      trafficAccessToken = created.trafficAccessToken;
    } catch (e: any) {
      throw new Error(`Failed to create sandbox: ${e?.message ?? e}`);
    }
    const now = new Date().toISOString();
    const rec: SandboxRecord = {
      id,
      name,
      template,
      createdAt: now,
      desiredState: 'running',
      state: 'running',
      vcpus: input.vcpus,
      memMiB: input.memMiB,
      rootfsSize: input.rootfsSize,
      autoSuspendMinutes: input.autoSuspendMinutes ?? cfg.defaultAutoSuspendMinutes,
      maxRunMinutes: input.maxRunMinutes ?? cfg.defaultMaxRunMinutes,
      lastActivityAt: now,
      runningSince: now,
      labels: input.labels ?? {},
      allowInternetAccess: input.allowInternetAccess,
      allowPublicTraffic: input.allowPublicTraffic,
      trafficAccessToken,
      allowOut: input.allowOut,
      denyOut: input.denyOut,
      ports: [],
    };
    this.store.upsert(rec);
    // Best-effort: make sure /workspace exists inside the sandbox.
    try {
      await this.provider.exec(id, 'mkdir -p /workspace', { cwd: '/' });
      await this.store.touch(id);
    } catch {
      /* non-fatal */
    }
    return rec;
  }

  async pause(ref: string, reason?: string): Promise<SandboxRecord> {
    const rec = this.resolve(ref);
    try {
      await this.provider.pause(rec.id);
    } catch (e: any) {
      rec.lastError = e?.message ?? String(e);
      this.store.upsert(rec);
      throw e;
    }
    return this.store.patch(rec.id, {
      state: 'paused',
      desiredState: 'paused',
      runningSince: undefined,
      pausedAt: new Date().toISOString(),
      pauseReason: reason,
      lastError: undefined,
    })!;
  }

  async resume(ref: string): Promise<SandboxRecord> {
    const rec = this.resolve(ref);
    await this.provider.resume(rec.id);
    const now = new Date().toISOString();
    return this.store.patch(rec.id, {
      state: 'running',
      desiredState: 'running',
      runningSince: now,
      lastActivityAt: now,
      pausedAt: undefined,
      pauseReason: undefined,
      lastError: undefined,
    })!;
  }

  async kill(ref: string): Promise<void> {
    const rec = this.resolve(ref);
    await this.provider.kill(rec.id);
    this.store.remove(rec.id);
  }

  async rename(ref: string, name: string): Promise<SandboxRecord> {
    const rec = this.resolve(ref);
    const clean = name.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(clean)) throw new Error('Invalid name');
    const clash = this.store.byName(clean);
    if (clash && clash.id !== rec.id) throw new Error(`A sandbox named "${clean}" already exists`);
    return this.store.patch(rec.id, { name: clean })!;
  }

  async update(
    ref: string,
    patch: Partial<Pick<SandboxRecord, 'autoSuspendMinutes' | 'maxRunMinutes' | 'ports' | 'labels' | 'name' | 'desktopPort' | 'takeoverIdleSeconds' | 'agentPatterns'>>,
  ): Promise<SandboxRecord> {
    const rec = this.resolve(ref);
    const clean: Partial<SandboxRecord> = {};
    if (patch.autoSuspendMinutes !== undefined) {
      if (!Number.isFinite(patch.autoSuspendMinutes) || patch.autoSuspendMinutes < 0) throw new Error('autoSuspendMinutes must be >= 0');
      clean.autoSuspendMinutes = Math.floor(patch.autoSuspendMinutes);
    }
    if (patch.maxRunMinutes !== undefined) {
      if (!Number.isFinite(patch.maxRunMinutes) || patch.maxRunMinutes < -1) throw new Error('maxRunMinutes must be >= -1');
      clean.maxRunMinutes = Math.floor(patch.maxRunMinutes);
    }
    if (patch.ports !== undefined) clean.ports = patch.ports.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
    if (patch.labels !== undefined) clean.labels = patch.labels;
    if (patch.desktopPort !== undefined) {
      const p = Number(patch.desktopPort);
      if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('desktopPort must be an integer between 1 and 65535');
      clean.desktopPort = p;
    }
    if (patch.takeoverIdleSeconds !== undefined) {
      const s = Number(patch.takeoverIdleSeconds);
      if (!Number.isFinite(s) || s < 5) throw new Error('takeoverIdleSeconds must be >= 5');
      clean.takeoverIdleSeconds = Math.floor(s);
    }
    if (patch.agentPatterns !== undefined) {
      const cleanPat = String(patch.agentPatterns).replace(/['"`\\]/g, '').trim();
      if (!cleanPat || cleanPat.length > 200) throw new Error('agentPatterns must be a non-empty string of at most 200 characters');
      clean.agentPatterns = cleanPat;
    }
    if (patch.name !== undefined) {
      return this.rename(rec.id, patch.name);
    }
    if (Object.keys(clean).length) this.store.patch(rec.id, clean);
    return this.store.byId(rec.id)!;
  }

  async exec(ref: string, cmd: string, opts?: { cwd?: string; timeoutMs?: number }): Promise<ExecResult> {
    const rec = this.resolve(ref);
    if (rec.state !== 'running') {
      throw new Error(`Sandbox "${rec.name}" is ${rec.state}. Resume it first.`);
    }
    this.store.touch(rec.id);
    return this.provider.exec(rec.id, cmd, { cwd: opts?.cwd, timeoutMs: opts?.timeoutMs });
  }

  async createPty(ref: string, opts: PtyOptions): Promise<PtySession> {
    const rec = this.resolve(ref);
    if (rec.state !== 'running') {
      throw new Error(`Sandbox "${rec.name}" is ${rec.state}. Resume it first.`);
    }
    this.store.touch(rec.id);
    const envs = { ...this.config.agentEnv, ...(this.config.agentEnv ? {} : {}) };
    return this.provider.createPty(rec.id, { ...opts, envs: { ...envs, ...(opts.envs ?? {}) } });
  }

  async filesList(ref: string, p: string): Promise<FileItem[]> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    const items = await this.provider.filesList(rec.id, p || '/');
    return items.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  async filesRead(ref: string, p: string): Promise<Buffer> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    return this.provider.filesRead(rec.id, p);
  }

  async filesWrite(ref: string, p: string, data: Buffer | string): Promise<void> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    await this.provider.filesWrite(rec.id, p, data);
  }

  async filesRemove(ref: string, p: string): Promise<void> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    await this.provider.filesRemove(rec.id, p);
  }

  async filesMkdir(ref: string, p: string): Promise<void> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    await this.provider.filesMkdir(rec.id, p);
  }

  async snapshotCreate(ref: string, opts?: { name?: string; ttlSeconds?: number; mode?: 'full' | 'fs-only' }): Promise<{ snapshotId: string }> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    return this.provider.snapshotCreate(rec.id, opts);
  }

  async snapshotList(): Promise<SnapshotItem[]> {
    return this.provider.snapshotList();
  }

  async snapshotDelete(idOrName: string): Promise<boolean> {
    return this.provider.snapshotDelete(idOrName);
  }

  async rollback(ref: string, snapshotId: string): Promise<void> {
    const rec = this.resolve(ref);
    this.store.touch(rec.id);
    await this.provider.rollback(rec.id, snapshotId);
  }

  async templatesList(): Promise<TemplateItem[]> {
    return this.provider.templatesList();
  }

  async templateDetail(id: string): Promise<TemplateDetail> {
    if (!this.provider.templateDetail) throw new Error('Template detail is unavailable in this mode');
    return this.provider.templateDetail(id);
  }

  async templateSetAlias(id: string, alias: string | null): Promise<TemplateDetail> {
    if (!this.provider.templateSetAlias) throw new Error('Template alias is unavailable in this mode');
    return this.provider.templateSetAlias(id, alias);
  }

  async templateBuild(opts: Record<string, unknown>): Promise<{ templateId: string; buildId: string; status: string }> {
    if (!this.provider.templateBuild) throw new Error('Template build is unavailable in this mode');
    return this.provider.templateBuild(opts);
  }

  async volumeList(): Promise<VolumeItem[]> {
    if (!this.provider.volumeList) return [];
    return this.provider.volumeList();
  }

  async volumeCreate(name?: string, sizeMB?: number): Promise<VolumeItem> {
    if (!this.provider.volumeCreate) throw new Error('Volumes are unavailable in this mode');
    return this.provider.volumeCreate(name, sizeMB);
  }

  async volumeDelete(id: string): Promise<boolean> {
    if (!this.provider.volumeDelete) throw new Error('Volumes are unavailable in this mode');
    return this.provider.volumeDelete(id);
  }

  async attachVolume(ref: string, volumeId: string, path: string, readOnly = false): Promise<void> {
    if (!this.provider.attachVolume) throw new Error('Volume attach is unavailable in this mode');
    const rec = this.resolve(ref);
    await this.provider.attachVolume(rec.id, volumeId, path, readOnly);
    this.store.touch(rec.id);
  }

  async setTimeout(ref: string, seconds: number): Promise<void> {
    if (!this.provider.setTimeout) throw new Error('Server timeout control is unavailable in this mode');
    const rec = this.resolve(ref);
    await this.provider.setTimeout(rec.id, seconds);
    this.store.touch(rec.id);
  }

  async updateNetwork(ref: string, policy: NetworkPolicy): Promise<{ rec: SandboxRecord; policy: NetworkPolicy }> {
    if (!this.provider.updateNetwork) throw new Error('Network policy control is unavailable in this mode');
    const rec = this.resolve(ref);
    await this.provider.updateNetwork(rec.id, policy);
    const clean: Partial<SandboxRecord> = {};
    if (policy.allowInternetAccess !== undefined) clean.allowInternetAccess = policy.allowInternetAccess;
    if (policy.allowPublicTraffic !== undefined) clean.allowPublicTraffic = policy.allowPublicTraffic;
    if (policy.allowOut !== undefined) clean.allowOut = policy.allowOut;
    if (policy.denyOut !== undefined) clean.denyOut = policy.denyOut;
    const updated = this.store.patch(rec.id, clean) ?? rec;
    this.store.touch(rec.id);
    const actual: NetworkPolicy = {};
    if (updated.allowInternetAccess !== undefined) actual.allowInternetAccess = updated.allowInternetAccess;
    if (updated.allowPublicTraffic !== undefined) actual.allowPublicTraffic = updated.allowPublicTraffic;
    if (updated.allowOut !== undefined) actual.allowOut = updated.allowOut;
    if (updated.denyOut !== undefined) actual.denyOut = updated.denyOut;
    return { rec: updated, policy: actual };
  }

  async fork(ref: string, count: number): Promise<{ sandboxId: string; error?: string }[]> {
    if (!this.provider.fork) throw new Error('Sandbox fork is unavailable in this mode');
    const rec = this.resolve(ref);
    const out = await this.provider.fork(rec.id, count);
    for (const entry of out) {
      if (entry.sandboxId && !this.store.byId(entry.sandboxId)) {
        this.store.upsert({
          id: entry.sandboxId,
          name: `clone-${entry.sandboxId.slice(0, 8)}`,
          template: rec.template,
          createdAt: new Date().toISOString(),
          desiredState: 'running',
          state: 'running',
          vcpus: rec.vcpus,
          memMiB: rec.memMiB,
          autoSuspendMinutes: rec.autoSuspendMinutes,
          maxRunMinutes: rec.maxRunMinutes,
          lastActivityAt: new Date().toISOString(),
          runningSince: new Date().toISOString(),
          labels: { ...rec.labels, forked_from: rec.name },
          ports: [],
        });
      }
    }
    void this.refresh(true);
    return out;
  }

  async getLogs(ref: string, opts?: { limit?: number; tail?: boolean; cursor?: number; cursorSeq?: number }): Promise<SandboxLogsResult> {
    if (!this.provider.getLogs) return { logs: [], hasMore: false };
    const rec = this.resolve(ref);
    return this.provider.getLogs(rec.id, opts);
  }

  async exposedPortEndpoint(ref: string, port: number): Promise<string> {
    if (!this.provider.exposedPortEndpoint) throw new Error('Exposed port endpoint lookup is unavailable in this mode');
    const rec = this.resolve(ref);
    return this.provider.exposedPortEndpoint(rec.id, port);
  }

  /** Mark external activity on a sandbox (keeps idle auto-suspend from firing). */
  touch(ref: string): void {
    try {
      const rec = this.store.resolve(ref);
      if (rec) this.store.touch(rec.id);
    } catch {
      /* ignore unknown refs */
    }
  }

  private desktopPortOf(rec: SandboxRecord): number {
    return rec.desktopPort && rec.desktopPort > 0 ? rec.desktopPort : DEFAULT_DESKTOP_PORT;
  }

  private takeoverIdleOf(rec: SandboxRecord): number {
    return rec.takeoverIdleSeconds && rec.takeoverIdleSeconds >= 5 ? rec.takeoverIdleSeconds : DEFAULT_TAKEOVER_IDLE_SECONDS;
  }

  private agentPatternsOf(rec: SandboxRecord): string {
    return (rec.agentPatterns || DEFAULT_AGENT_PATTERNS).replace(/['"`\\]/g, '').trim() || DEFAULT_AGENT_PATTERNS;
  }

  /** Desktop is considered running when Xvfb + x11vnc + websockify are alive inside the sandbox. */
  private async isDesktopRunning(rec: SandboxRecord): Promise<boolean> {
    if (rec.state !== 'running') return false;
    try {
      const res = await this.provider.exec(
        rec.id,
        `pgrep -f x11vnc >/dev/null 2>&1 && pgrep -f websockify >/dev/null 2>&1 && echo DESKTOP_UP || echo DESKTOP_DOWN`,
        { cwd: '/' },
      );
      return /DESKTOP_UP/.test(res.stdout);
    } catch {
      return false;
    }
  }

  private async listAgentProcesses(rec: SandboxRecord): Promise<AgentProcess[]> {
    if (rec.state !== 'running') return [];
    try {
      const res = await this.provider.exec(rec.id, `pgrep -af '${selfSafePattern(this.agentPatternsOf(rec))}' 2>/dev/null || true`, { cwd: '/' });
      return parseProcessList(res.stdout);
    } catch {
      return [];
    }
  }

  async desktopStatus(ref: string): Promise<DesktopStatus> {
    const rec = this.resolve(ref);
    const desktopPort = this.desktopPortOf(rec);
    const takeoverIdleSeconds = this.takeoverIdleOf(rec);
    const controller: 'agent' | 'human' = rec.controller === 'human' ? 'human' : 'agent';
    let idleRemainingSeconds = 0;
    if (controller === 'human') {
      const base = rec.lastHumanInputAt || rec.humanSince;
      const elapsed = base ? (Date.now() - new Date(base).getTime()) / 1000 : 0;
      idleRemainingSeconds = Math.max(0, Math.ceil(takeoverIdleSeconds - elapsed));
    }
    const { host, url: baseUrl } = this.provider.getHost(rec.id, desktopPort);
    const url = this.novncUrl(rec.id, desktopPort, baseUrl);
    const agentProcesses = await this.listAgentProcesses(rec);
    const desktopRunning = await this.isDesktopRunning(rec);
    return {
      controller,
      desktopPort,
      takeoverIdleSeconds,
      agentPatterns: this.agentPatternsOf(rec),
      humanSince: rec.humanSince,
      lastHumanInputAt: rec.lastHumanInputAt,
      idleRemainingSeconds,
      host,
      url,
      desktopRunning,
      agentProcesses,
    };
  }

  /** Build the noVNC entry URL (vnc.html) for a desktop port, handling CubeProxy path-mode websocket routing. */
  private novncUrl(id: string, port: number, base: string): string {
    const q = new URLSearchParams({ autoconnect: 'true', resize: 'scale', reconnect: 'true', reconnect_delay: '1500' }).toString();
    if (this.provider.kind !== 'mock' && this.config.proxyNodeIp) {
      // Serve noVNC through the local daemon's same-origin reverse proxy (/p/<id>/<port>/...).
      // This avoids browser issues with CubeProxy path-mode websockets, wildcard *.cube.app DNS
      // and system HTTP proxies that intercept LAN addresses.
      const prefix = `/p/${id}/${port}`;
      return `http://127.0.0.1:${this.config.daemonPort}${prefix}/vnc.html?${q}&path=${prefix.slice(1)}/websockify`;
    }
    const root = base.endsWith('/') ? base : base + '/';
    return `${root}vnc.html?${q}`;
  }

  /** Hand the desktop to the human (freeze agent processes with SIGSTOP) or back to the agent (SIGCONT). */
  async handoff(ref: string, to: 'human' | 'agent'): Promise<DesktopStatus> {
    const rec = this.resolve(ref);
    if (to !== 'human' && to !== 'agent') throw new Error('to must be "human" or "agent"');
    const patterns = this.agentPatternsOf(rec);
    if (this.provider.kind !== 'mock' && rec.state === 'running') {
      const signal = to === 'human' ? 'STOP' : 'CONT';
      try {
        await this.provider.exec(rec.id, `pkill -${signal} -f '${selfSafePattern(patterns)}' 2>/dev/null || true`, { cwd: '/' });
      } catch (e: any) {
        // No matching processes or pgrep/pkill missing: not fatal for the handoff itself.
        console.warn(`[cubeade] pkill -${signal} failed for ${rec.name}: ${e?.message ?? e}`);
      }
    }
    const now = new Date().toISOString();
    if (to === 'human') {
      this.store.patch(rec.id, { controller: 'human', humanSince: now, lastHumanInputAt: now });
    } else {
      this.store.patch(rec.id, { controller: 'agent', humanSince: undefined, lastHumanInputAt: now });
    }
    this.store.touch(rec.id);
    return this.desktopStatus(rec.id);
  }

  /** Heartbeat while the human is driving the desktop; extends the takeover window. */
  desktopActivity(ref: string): void {
    const rec = this.resolve(ref);
    const now = new Date().toISOString();
    this.store.patch(rec.id, { lastHumanInputAt: now });
    this.store.touch(rec.id);
  }

  /** Upload scripts/sandbox-desktop-setup.sh and run it inside the sandbox (x11vnc + noVNC/websockify). */
  async desktopSetup(ref: string, port?: number): Promise<ExecResult> {
    const rec = this.resolve(ref);
    if (this.provider.kind === 'mock') {
      return { stdout: 'mock mode: desktop setup skipped', stderr: '', exitCode: 0 };
    }
    if (rec.state !== 'running') throw new Error(`Sandbox "${rec.name}" is ${rec.state}. Resume it first.`);
    const desktopPort = port && port > 0 && port < 65536 ? Math.floor(port) : this.desktopPortOf(rec);
    const here = path.dirname(fileURLToPath(import.meta.url));
    const scriptPath = path.resolve(here, '../../scripts/sandbox-desktop-setup.sh');
    if (!fs.existsSync(scriptPath)) throw new Error(`Bootstrap script not found: ${scriptPath}`);
    const script = fs.readFileSync(scriptPath);
    const remote = '/tmp/cubeade-desktop-setup.sh';
    await this.provider.filesWrite(rec.id, remote, script);
    this.store.touch(rec.id);
    const res = await this.provider.exec(rec.id, `DESKTOP_PORT=${desktopPort} bash ${remote}`, { cwd: '/', timeoutMs: 180000 });
    return res;
  }

  async metrics(ref: string): Promise<SandboxMetrics> {
    const rec = this.resolve(ref);
    const empty: SandboxMetrics = {
      load1: [],
      cpuCount: 0,
      cpuPercent: null,
      memTotalMiB: 0,
      memUsedMiB: 0,
      diskTotalMiB: 0,
      diskUsedMiB: 0,
      uptimeSeconds: 0,
      processes: [],
    };
    if (rec.state !== 'running') return empty;
    this.store.touch(rec.id);
    const snippet = [
      'echo "CPU $(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 0)"',
      'echo "LOAD $(cat /proc/loadavg 2>/dev/null || uptime | sed \'s/.*load averages*: //\')"',
      'echo "MEM $(awk \'/^MemTotal|^MemAvailable/{printf "%s ", $2}\' /proc/meminfo 2>/dev/null)"',
      'echo "DISK $(df -Pm / 2>/dev/null | tail -1)"',
      'echo "UP $(cut -d" " -f1 /proc/uptime 2>/dev/null)"',
      'echo "CPUUSE $(top -bn1 2>/dev/null | grep -iE \'^%?Cpu\\(s\\)?\' | head -1)"',
      'echo "PROCS $(pgrep -af \'' + selfSafePattern(this.agentPatternsOf(rec)) + '\' 2>/dev/null | tr \'\\n\' \';\' || true)"',
    ].join('; ');
    let stdout = '';
    try {
      const res = await this.provider.exec(rec.id, snippet, { cwd: '/', timeoutMs: 15000 });
      stdout = res.stdout || '';
    } catch {
      return empty;
    }
    return parseMetrics(stdout, this.agentPatternsOf(rec));
  }

  portUrls(ref: string): { port: number; host: string; url: string }[] {
    const rec = this.resolve(ref);
    return (rec.ports ?? []).map((port) => ({ port, ...this.provider.getHost(rec.id, port) }));
  }

  /** Upload a local directory into the sandbox as a gzipped tar. */
  async syncPush(ref: string, localDir: string, remoteDir = '/workspace'): Promise<{ files: number; bytes: number }> {
    const rec = this.resolve(ref);
    const abs = path.resolve(localDir);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`Local directory not found: ${abs}`);
    if (this.provider.kind === 'mock') {
      // Mock sandboxes are plain host folders — copy directly.
      const target = (this.provider as MockProvider).hostPath(rec.id, remoteDir);
      fs.mkdirSync(target, { recursive: true });
      fs.cpSync(abs, target, { recursive: true });
      this.store.touch(rec.id);
      let files = 0;
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) walk(path.join(d, e.name));
          else files++;
        }
      };
      walk(abs);
      return { files, bytes: 0 };
    }
    const tmp = path.join(os.tmpdir(), `cubeade-sync-${crypto.randomBytes(6).toString('hex')}.tgz`);
    try {
      await tar.c({ gzip: true, cwd: abs, file: tmp }, ['.']);
      const data = fs.readFileSync(tmp);
      const remoteTgz = `/tmp/cubeade-sync-${crypto.randomBytes(6).toString('hex')}.tgz`;
      await this.provider.filesWrite(rec.id, remoteTgz, data);
      const res = await this.provider.exec(
        rec.id,
        `mkdir -p ${JSON.stringify(remoteDir)} && tar -xzf ${JSON.stringify(remoteTgz)} -C ${JSON.stringify(remoteDir)} && rm -f ${JSON.stringify(remoteTgz)}`,
        { cwd: '/' },
      );
      if (res.exitCode !== 0) throw new Error(`Remote extract failed: ${res.stderr || res.stdout}`);
      this.store.touch(rec.id);
      let files = 0;
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          if (e.isDirectory()) walk(path.join(d, e.name));
          else files++;
        }
      };
      walk(abs);
      return { files, bytes: data.length };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  /** Download a directory from the sandbox and extract it locally. */
  async syncPull(ref: string, localDir: string, remoteDir = '/workspace'): Promise<{ bytes: number }> {
    const rec = this.resolve(ref);
    const abs = path.resolve(localDir);
    if (this.provider.kind === 'mock') {
      const src = (this.provider as MockProvider).hostPath(rec.id, remoteDir);
      if (!fs.existsSync(src)) throw new Error(`Remote directory not found: ${remoteDir}`);
      fs.cpSync(src, abs, { recursive: true });
      this.store.touch(rec.id);
      return { bytes: 0 };
    }
    fs.mkdirSync(abs, { recursive: true });
    const res = await this.provider.exec(
      rec.id,
      `tar -czf - -C ${JSON.stringify(remoteDir)} . | base64`,
      { cwd: '/', timeoutMs: 120000 },
    );
    if (res.exitCode !== 0) throw new Error(`Remote tar failed: ${res.stderr || res.stdout}`);
    const b64 = res.stdout.replace(/\s+/g, '');
    const data = Buffer.from(b64, 'base64');
    const tmp = path.join(os.tmpdir(), `cubeade-pull-${crypto.randomBytes(6).toString('hex')}.tgz`);
    try {
      fs.writeFileSync(tmp, data);
      await tar.x({ file: tmp, cwd: abs });
      this.store.touch(rec.id);
      return { bytes: data.length };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

/**
 * Rewrite each alternation's leading literal char into a bracket class so the
 * pattern text itself (which appears in our own `bash -lc` / `pgrep` / `pkill`
 * command line) is not matched by pgrep/pkill -f. "claude|codex" -> "[c]laude|[c]odex".
 */
export function selfSafePattern(patterns: string): string {
  return patterns
    .split('|')
    .map((alt) => {
      const m = /^([A-Za-z0-9])/.exec(alt);
      return m ? `[${m[1]}]${alt.slice(1)}` : alt;
    })
    .join('|');
}

export function parseProcessList(stdout: string): AgentProcess[] {
  const out: AgentProcess[] = [];
  const seen = new Set<number>();
  for (const line of String(stdout || '').split(/[\r\n;]+/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    if (!Number.isFinite(pid) || seen.has(pid)) continue;
    seen.add(pid);
    out.push({ pid, command: m[2].trim() });
  }
  return out;
}

export function parseMetrics(stdout: string, _patterns?: string): SandboxMetrics {
  const text = String(stdout || '');
  const field = (name: string): string => {
    const re = new RegExp(`^${name}(?:[ \\t]+(.*))?$`, 'm');
    const m = re.exec(text);
    return m && m[1] ? m[1].trim() : '';
  };
  const cpuCount = Math.max(0, Math.floor(Number(field('CPU')) || 0));
  const load1 = field('LOAD')
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .slice(0, 3);
  const memNums = field('MEM')
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const memTotalMiB = memNums[0] ? Math.round(memNums[0] / 1024) : 0;
  const memAvailableMiB = memNums[1] ? Math.round(memNums[1] / 1024) : 0;
  const memUsedMiB = Math.max(0, memTotalMiB - memAvailableMiB);
  // df -Pm: Filesystem 1M-blocks Used Available Capacity Mounted-on
  const diskCols = field('DISK').split(/\s+/);
  let diskTotalMiB = 0;
  let diskUsedMiB = 0;
  if (diskCols.length >= 4) {
    const total = Number(diskCols[1]);
    const used = Number(diskCols[2]);
    if (Number.isFinite(total)) diskTotalMiB = total;
    if (Number.isFinite(used)) diskUsedMiB = used;
  }
  const uptimeSeconds = Math.max(0, Math.round(Number(field('UP')) || 0));
  let cpuPercent: number | null = null;
  const idleMatch = /([\d.]+)\s*id/i.exec(field('CPUUSE'));
  if (idleMatch) {
    const idle = Number(idleMatch[1]);
    if (Number.isFinite(idle)) cpuPercent = Math.max(0, Math.min(100, Math.round((100 - idle) * 10) / 10));
  }
  const processes = parseProcessList(field('PROCS'));
  return { load1, cpuCount, cpuPercent, memTotalMiB, memUsedMiB, diskTotalMiB, diskUsedMiB, uptimeSeconds, processes };
}

export function expandDuration(input: string | number | undefined): number | undefined {
  if (input === undefined) return undefined;
  if (typeof input === 'number') return input;
  const m = /^(\d+)\s*([mh]?)$/i.exec(input.trim());
  if (!m) throw new Error(`Invalid duration "${input}" (use e.g. 10m, 2h, or 0)`);
  const n = Number(m[1]);
  return (m[2] || 'm').toLowerCase() === 'h' ? n * 60 : n;
}
