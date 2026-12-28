export interface Sandbox {
  id: string;
  name: string;
  template?: string;
  createdAt: string;
  desiredState: string;
  state: string;
  vcpus?: number;
  memMiB?: number;
  rootfsSize?: string;
  autoSuspendMinutes: number;
  maxRunMinutes: number;
  lastActivityAt: string;
  runningSince?: string;
  labels: Record<string, string>;
  ports: number[];
  lastError?: string;
  pausedAt?: string;
  pauseReason?: string;
  desktopPort?: number;
  takeoverIdleSeconds?: number;
  controller?: 'agent' | 'human';
  humanSince?: string;
  lastHumanInputAt?: string;
  agentPatterns?: string;
  trafficAccessToken?: string;
  allowInternetAccess?: boolean;
  allowPublicTraffic?: boolean;
  allowOut?: string[];
  denyOut?: string[];
}

export interface VolumeItem {
  volumeId: string;
  name?: string;
  token?: string;
}

export interface TemplateDetail extends TemplateItem {
  aliases?: string[];
  imageInfo?: string;
  instanceType?: string;
  version?: string;
  createdAt?: string;
  cpuCount?: number;
  memoryMb?: number;
  allowInternetAccess?: boolean;
}

export interface SandboxLogEntry {
  timestamp?: string;
  message?: string;
  line?: string;
  level?: string;
  fields?: Record<string, unknown>;
}

export interface SandboxLogsResult {
  logs: SandboxLogEntry[];
  hasMore?: boolean;
  nextCursor?: number;
  nextCursorSeq?: number;
}

export interface FileItem {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified?: string;
}

export interface SnapshotItem {
  snapshotId: string;
  name?: string;
  sandboxId?: string;
  createdAt?: string;
  status?: string;
  expiresAt?: string;
  mode?: 'full' | 'fs-only';
  backend?: string;
}

export interface TemplateItem {
  id: string;
  alias?: string;
  status?: string;
  imageInfo?: string;
}

export interface AgentItem {
  id: string;
  label: string;
  command: string;
}

export interface Config {
  apiUrl: string;
  apiKey: string;
  templateId: string;
  proxyNodeIp: string;
  proxyPort: number;
  proxyScheme: string;
  sandboxDomain: string;
  daemonPort: number;
  defaultAutoSuspendMinutes: number;
  defaultMaxRunMinutes: number;
  agentEnv: Record<string, string>;
  mock: boolean;
}

export function getStoredKey(): string {
  try { return sessionStorage.getItem('cubeade.key') || ''; } catch { return ''; }
}
export function setStoredKey(key: string): void {
  try {
    if (key) {
      sessionStorage.setItem('cubeade.key', key);
      // Cookie lets same-origin iframe subresources (noVNC assets, websockify WS) pass auth.
      document.cookie = `cubeade_key=${encodeURIComponent(key)}; path=/; SameSite=Strict`;
    } else {
      sessionStorage.removeItem('cubeade.key');
      document.cookie = 'cubeade_key=; path=/; Max-Age=0';
    }
  } catch { /* ignore */ }
}

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  const key = getStoredKey();
  if (key) headers.set('X-CubeADE-Key', key);
  const res = await fetch('/api' + path, { ...init, headers });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  if (res.status === 401) window.dispatchEvent(new Event('cubeade:unauthorized'));
  if (!res.ok) throw new Error(data?.error || text || `${res.status} ${res.statusText}`);
  return data as T;
}

export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function fmtBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function fmtDuration(min: number): string {
  if (min < 0) return '不限';
  if (min === 0) return '关闭';
  if (min % 60 === 0) return `${min / 60} 小时`;
  return `${min} 分钟`;
}

export function ago(iso?: string): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}
