export interface CubeadeConfig {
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
  /** Extra env vars injected into every sandbox (e.g. ANTHROPIC_API_KEY for Claude Code). */
  agentEnv: Record<string, string>;
  mock: boolean;
}

export interface SandboxRecord {
  id: string;
  name: string;
  template?: string;
  createdAt: string;
  /** Desired state set by the user: running | paused | stopped */
  desiredState: 'running' | 'paused' | 'stopped';
  /** Last known live state from the provider: running | paused | stopped | creating | error */
  state: string;
  vcpus?: number;
  memMiB?: number;
  rootfsSize?: string;
  autoSuspendMinutes: number; // 0 = off
  maxRunMinutes: number; // -1 = unlimited
  lastActivityAt: string;
  runningSince?: string;
  labels: Record<string, string>;
  ports: number[];
  lastError?: string;
  pausedAt?: string;
  pauseReason?: string;
  /** Port inside the sandbox serving a web desktop (noVNC / websockify). Default 6080. */
  desktopPort?: number;
  /** Seconds of no human input before the desktop is handed back to the agent. Default 60. */
  takeoverIdleSeconds?: number;
  /** Who is currently driving: the agent or the human. Default 'agent'. */
  controller?: 'agent' | 'human';
  humanSince?: string;
  lastHumanInputAt?: string;
  /** Regex (pgrep -f pattern) matching agent processes to SIGSTOP/SIGCONT on handoff. */
  agentPatterns?: string;
  /** Per-sandbox ingress token returned when allowPublicTraffic=false. */
  trafficAccessToken?: string;
  /** Outbound internet enabled on the sandbox (false = deny-all with explicit allowOut). */
  allowInternetAccess?: boolean;
  /** Public URL reachable without traffic token. */
  allowPublicTraffic?: boolean;
  /** Outbound allowlist (IPs / CIDRs / domains / port-scoped entries). */
  allowOut?: string[];
  /** Outbound denylist (IPv4 / CIDR). */
  denyOut?: string[];
}

export interface VolumeItem {
  volumeId: string;
  name?: string;
  token?: string;
}

export interface TemplateDetail extends TemplateItem {
  imageInfo?: string;
  instanceType?: string;
  version?: string;
  createdAt?: string;
  aliases?: string[];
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

export interface SandboxView extends SandboxRecord {
  remote: boolean;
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
  templateId?: string;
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

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}
