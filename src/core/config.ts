import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { CubeadeConfig } from './types.js';

export function cubeadeDir(): string {
  return process.env.CUBEADE_HOME || path.join(os.homedir(), '.cubeade');
}

export function configPath(): string {
  return path.join(cubeadeDir(), 'config.json');
}

export function statePath(): string {
  return path.join(cubeadeDir(), 'state.json');
}

export function daemonInfoPath(): string {
  return path.join(cubeadeDir(), 'daemon.json');
}

export const DEFAULT_CONFIG: CubeadeConfig = {
  apiUrl: 'http://127.0.0.1:3000',
  apiKey: '',
  templateId: '',
  proxyNodeIp: '',
  proxyPort: 80,
  proxyScheme: 'http',
  sandboxDomain: 'cube.app',
  daemonPort: 47800,
  defaultAutoSuspendMinutes: 30,
  defaultMaxRunMinutes: -1,
  agentEnv: {},
  mock: false,
};

function ensureDir(): void {
  fs.mkdirSync(cubeadeDir(), { recursive: true, mode: 0o700 });
}

export function loadConfig(): CubeadeConfig {
  let fileCfg: Partial<CubeadeConfig> = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    /* no config yet */
  }
  const cfg: CubeadeConfig = { ...DEFAULT_CONFIG, ...fileCfg };
  // Env overrides (never persisted).
  if (process.env.CUBE_API_URL) cfg.apiUrl = process.env.CUBE_API_URL;
  if (process.env.CUBE_API_KEY) cfg.apiKey = process.env.CUBE_API_KEY;
  if (process.env.CUBE_TEMPLATE_ID) cfg.templateId = process.env.CUBE_TEMPLATE_ID;
  if (process.env.CUBE_PROXY_NODE_IP) cfg.proxyNodeIp = process.env.CUBE_PROXY_NODE_IP;
  if (process.env.CUBEADE_MOCK === '1' || process.env.CUBEADE_MOCK === 'true') cfg.mock = true;
  if (process.env.CUBEADE_PORT) cfg.daemonPort = Number(process.env.CUBEADE_PORT) || cfg.daemonPort;
  return cfg;
}

export function saveConfig(patch: Partial<CubeadeConfig>): CubeadeConfig {
  ensureDir();
  let fileCfg: Partial<CubeadeConfig> = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    /* fresh */
  }
  const next = { ...DEFAULT_CONFIG, ...fileCfg, ...patch };
  fs.writeFileSync(configPath(), JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  return next;
}
