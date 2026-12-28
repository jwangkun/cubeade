import type { CubeadeConfig, ExecResult, FileItem, SandboxLogsResult, SnapshotItem, TemplateDetail, TemplateItem, VolumeItem } from './types.js';

export interface RemoteSandbox {
  id: string;
  state: string;
  metadata: Record<string, string>;
  template?: string;
  allowInternetAccess?: boolean;
  allowPublicTraffic?: boolean;
  trafficAccessToken?: string;
  expiresAt?: string;
  endAt?: string;
  endAtStatus?: string;
  diskSizeMB?: number;
  cpuCount?: number;
  memoryMB?: number;
}

export interface PtySession {
  id: string;
  write(data: string): void;
  resize(rows: number, cols: number): void;
  kill(): void;
  disconnect(): void;
}

export interface PtyOptions {
  rows: number;
  cols: number;
  cwd?: string;
  envs?: Record<string, string>;
  /** Optional command to launch inside the shell (e.g. "claude"). */
  command?: string;
  onData: (data: string) => void;
  onExit: (code: number | null) => void;
  onError?: (message: string) => void;
}

export interface CreateSandboxOptions {
  template?: string;
  vcpus?: number;
  memMiB?: number;
  rootfsSize?: string;
  envs?: Record<string, string>;
  metadata?: Record<string, string>;
  timeoutSec?: number;
  allowInternetAccess?: boolean;
  allowPublicTraffic?: boolean;
  allowOut?: string[];
  denyOut?: string[];
  volumeMounts?: { volumeId: string; path: string; readOnly?: boolean }[];
}

export interface NetworkPolicy {
  allowInternetAccess?: boolean;
  allowPublicTraffic?: boolean;
  allowOut?: string[];
  denyOut?: string[];
}

export interface SandboxProvider {
  readonly kind: 'cube' | 'mock';
  health(): Promise<{ ok: boolean; detail?: unknown }>;
  listRemote(): Promise<RemoteSandbox[]>;
  getInfo(id: string): Promise<Record<string, any>>;
  create(opts: CreateSandboxOptions): Promise<{ id: string; trafficAccessToken?: string }>;
  connect(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  kill(id: string): Promise<void>;
  exec(id: string, cmd: string, opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number }): Promise<ExecResult>;
  createPty(id: string, opts: PtyOptions): Promise<PtySession>;
  filesList(id: string, path: string): Promise<FileItem[]>;
  filesRead(id: string, path: string): Promise<Buffer>;
  filesWrite(id: string, path: string, data: Buffer | string): Promise<void>;
  filesRemove(id: string, path: string): Promise<void>;
  filesMkdir(id: string, path: string): Promise<void>;
  setTimeout?(id: string, seconds: number): Promise<void>;
  updateNetwork?(id: string, policy: NetworkPolicy): Promise<void>;
  fork?(id: string, count: number): Promise<{ sandboxId: string; error?: string }[]>;
  getLogs?(id: string, opts?: { limit?: number; tail?: boolean; cursor?: number; cursorSeq?: number }): Promise<SandboxLogsResult>;
  snapshotCreate(id: string, opts?: { name?: string; ttlSeconds?: number; mode?: 'full' | 'fs-only' }): Promise<{ snapshotId: string }>;
  snapshotList(): Promise<SnapshotItem[]>;
  snapshotDelete(idOrName: string): Promise<boolean>;
  rollback(id: string, snapshotId: string): Promise<void>;
  templatesList(): Promise<TemplateItem[]>;
  templateDetail?(id: string): Promise<TemplateDetail>;
  templateSetAlias?(id: string, alias: string | null): Promise<TemplateDetail>;
  templateBuild?(opts: Record<string, unknown>): Promise<{ templateId: string; buildId: string; status: string }>;
  volumeList?(): Promise<VolumeItem[]>;
  volumeCreate?(name?: string, sizeMB?: number): Promise<VolumeItem>;
  volumeDelete?(id: string): Promise<boolean>;
  attachVolume?(id: string, volumeId: string, path: string, readOnly?: boolean): Promise<void>;
  exposedPortEndpoint?(id: string, port: number): Promise<string>;
  getHost(id: string, port: number): { host: string; url: string };
}

export function normalizeRemote(r: Record<string, any>): RemoteSandbox {
  const id: string = r.sandboxId ?? r.sandboxID ?? r.id ?? r.sandbox_id ?? '';
  let state: string = r.state ?? r.status ?? 'unknown';
  state = String(state).toLowerCase();
  const metadata: Record<string, string> = {};
  const rawMeta = r.metadata ?? r.labels ?? {};
  if (rawMeta && typeof rawMeta === 'object') {
    for (const [k, v] of Object.entries(rawMeta)) metadata[k] = String(v);
  }
  const template = r.templateId ?? r.templateID ?? (typeof r.template === 'string' ? r.template : r.template?.id);
  return {
    id,
    state,
    metadata,
    template,
    allowInternetAccess: r.allowInternetAccess,
    allowPublicTraffic: r.network?.allowPublicTraffic,
    trafficAccessToken: r.trafficAccessToken,
    expiresAt: r.expiresAt,
    endAt: r.endAt,
    endAtStatus: r.endAtStatus,
    diskSizeMB: r.diskSizeMB,
    cpuCount: r.cpuCount,
    memoryMB: r.memoryMB,
  };
}

export function configSignature(cfg: CubeadeConfig): string {
  return JSON.stringify([cfg.mock, cfg.apiUrl, cfg.apiKey, cfg.templateId, cfg.proxyNodeIp, cfg.proxyPort, cfg.proxyScheme, cfg.sandboxDomain]);
}
