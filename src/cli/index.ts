#!/usr/bin/env node
import { Command } from 'commander';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { loadConfig, saveConfig, cubeadeDir, daemonInfoPath } from '../core/config.js';

const VERSION = '0.2.7';
const here = path.dirname(fileURLToPath(import.meta.url));

function baseUrl(): string {
  const cfg = loadConfig();
  return `http://127.0.0.1:${cfg.daemonPort}`;
}

function log(msg: string): void {
  process.stdout.write(msg + '\n');
}

function die(msg: string): never {
  process.stderr.write(`error: ${msg}\n`);
  process.exit(1);
}

function keyHeader(): Record<string, string> {
  const k = process.env.CUBEADE_KEY || '';
  return k ? { 'x-cubeade-key': k } : {};
}

async function api<T = any>(method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(baseUrl() + p, {
    method,
    headers: { ...keyHeader(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  if (!res.ok) throw new Error(data?.error || text || `${res.status} ${res.statusText}`);
  return data as T;
}

async function daemonState(): Promise<'ok' | 'unauthorized' | 'down'> {
  try {
    const res = await fetch(baseUrl() + '/api/health', { headers: keyHeader() });
    if (res.status === 401) return 'unauthorized';
    return res.ok ? 'ok' : 'down';
  } catch {
    return 'down';
  }
}

async function ensureDaemon(): Promise<void> {
  const state = await daemonState();
  if (state === 'ok') return;
  if (state === 'unauthorized') {
    die('未授权（401）：本机 daemon 已启用 API Key，请设置 export CUBEADE_KEY=<你的 Key>（可在客户端「智能」页创建）');
  }
  const daemonJs = path.resolve(here, '../daemon/index.js');
  if (!fs.existsSync(daemonJs)) {
    die(`daemon not built (${daemonJs} missing). Run "npm run build" in the cubeade repo.`);
  }
  const logFile = path.join(cubeadeDir(), 'daemon.log');
  fs.mkdirSync(cubeadeDir(), { recursive: true, mode: 0o700 });
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [daemonJs], { detached: true, stdio: ['ignore', out, out], env: process.env });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if ((await daemonState()) === 'ok') return;
  }
  die(`daemon did not start; see ${logFile}`);
}

function stateColor(state: string): string {
  switch (state) {
    case 'running':
      return '\x1b[32m●\x1b[0m';
    case 'paused':
      return '\x1b[33m◐\x1b[0m';
    case 'creating':
      return '\x1b[36m◌\x1b[0m';
    default:
      return '\x1b[90m○\x1b[0m';
  }
}

function printTable(rows: string[][]): void {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => stripAnsi(r[i] ?? '').length)));
  for (const r of rows) {
    log(r.map((c, i) => c + ' '.repeat(Math.max(0, widths[i] - stripAnsi(c).length))).join('  '));
  }
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*m/g, '');
}

function fmtDuration(min: number): string {
  if (min < 0) return '不限';
  if (min === 0) return '关闭';
  if (min % 60 === 0) return `${min / 60}h`;
  return `${min}m`;
}

const program = new Command();
program.name('cubeade').description('CubeADE — run AI coding agents inside CubeSandbox MicroVM sandboxes').version(VERSION);

program
  .command('serve')
  .description('Run the local daemon (HTTP API + web UI + terminal websocket)')
  .option('--port <port>', 'listen port')
  .action(async (opts) => {
    const { startDaemon } = await import('../daemon/index.js');
    startDaemon(opts.port ? { port: Number(opts.port) } : undefined);
  });

program
  .command('status')
  .description('Show daemon + provider status')
  .action(async () => {
    await ensureDaemon();
    const h = await api('GET', '/api/health');
    log(`daemon:   ${baseUrl()} (${h.version})`);
    log(`provider: ${h.provider === 'mock' ? 'mock (offline demo)' : 'CubeSandbox'}`);
    if (h.provider === 'cube') log(`CubeAPI:  ${h.cube?.ok ? 'reachable' : 'unreachable — ' + (h.cube?.detail ?? '')}`);
  });

program
  .command('doctor')
  .description('Check configuration and connectivity')
  .action(async () => {
    const cfg = loadConfig();
    log(`config file: ${path.join(cubeadeDir(), 'config.json')}`);
    log(`mode:        ${cfg.mock ? 'mock (offline demo)' : 'CubeSandbox'}`);
    log(`apiUrl:      ${cfg.apiUrl}`);
    log(`apiKey:      ${cfg.apiKey ? 'set' : '(unset)'}`);
    log(`templateId:  ${cfg.templateId || '(unset)'}`);
    log(`proxyNodeIp: ${cfg.proxyNodeIp || '(unset)'}`);
    await ensureDaemon();
    const h = await api('GET', '/api/health');
    log(`daemon:      ${baseUrl()} — ok`);
    log(`provider:    ${h.provider === 'mock' ? 'mock' : h.cube?.ok ? 'CubeAPI reachable' : 'CubeAPI unreachable: ' + (h.cube?.detail ?? '')}`);
  });

const configCmd = program.command('config').description('View or change CubeADE configuration');
configCmd
  .command('show', { isDefault: true })
  .action(() => {
    const cfg = loadConfig();
    log(JSON.stringify({ ...cfg, apiKey: cfg.apiKey ? '••••••••' : '' }, null, 2));
  });
configCmd
  .command('set <key> <value>')
  .action(async (key: string, value: string) => {
    const cfg = loadConfig();
    if (!(key in cfg)) die(`unknown config key "${key}". Keys: ${Object.keys(cfg).join(', ')}`);
    let parsed: any = value;
    if (key === 'daemonPort' || key === 'proxyPort' || key === 'defaultAutoSuspendMinutes' || key === 'defaultMaxRunMinutes') parsed = Number(value);
    if (key === 'mock') parsed = value === 'true' || value === '1';
    if (key === 'agentEnv') parsed = JSON.parse(value);
    saveConfig({ [key]: parsed } as any);
    log(`${key} = ${JSON.stringify(parsed)}`);
    if ((await daemonState()) === 'ok') {
      try {
        await api('PUT', '/api/config', { [key]: parsed });
        log('(applied to running daemon)');
      } catch (e: any) {
        log(`(daemon reload failed: ${e.message})`);
      }
    }
  });

program
  .command('ls')
  .option('--json', 'output JSON')
  .description('List sandboxes')
  .action(async (opts) => {
    await ensureDaemon();
    const list = await api<any[]>('GET', '/api/sandboxes');
    if (opts.json) return log(JSON.stringify(list, null, 2));
    if (!list.length) return log('No sandboxes yet. Create one: cubeade create <name>');
    printTable([
      ['', 'NAME', 'ID', 'STATE', 'AUTO-SUSPEND', 'MAX-RUN', 'CREATED'],
      ...list.map((s) => [
        stateColor(s.state),
        s.name,
        s.id.slice(0, 12),
        s.state,
        fmtDuration(s.autoSuspendMinutes),
        fmtDuration(s.maxRunMinutes),
        new Date(s.createdAt).toLocaleString(),
      ]),
    ]);
  });

program
  .command('create <name>')
  .description('Create a sandbox')
  .option('--template <template>', 'template id or alias')
  .option('--vcpus <n>', 'vCPU count', Number)
  .option('--mem <mib>', 'memory in MiB', Number)
  .option('--rootfs <size>', 'rootfs size e.g. 20Gi (512Mi multiples, scale-up only)')
  .option('--allow-out <targets>', 'comma-separated outbound allowlist (IPs/CIDRs/domains)')
  .option('--deny-out <targets>', 'comma-separated outbound denylist')
  .option('--private', 'lock public URL behind per-sandbox traffic token')
  .option('--offline', 'disable outbound internet access')
  .option('--volume <volumeId:path>', 'mount a persistent volume at creation (repeatable)', (val: string, acc: string[]) => [...acc, val], [])
  .option('--auto-suspend <duration>', 'idle minutes before auto-pause (0 = off)')
  .option('--max-run <duration>', 'max running minutes before pause (-1 = unlimited)')
  .option('--json', 'output JSON')
  .action(async (name: string, opts: any) => {
    await ensureDaemon();
    const body: any = { name };
    if (opts.template) body.template = opts.template;
    if (opts.vcpus) body.vcpus = opts.vcpus;
    if (opts.mem) body.memMiB = opts.mem;
    if (opts.rootfs) body.rootfsSize = opts.rootfs;
    if (opts.autoSuspend !== undefined) body.autoSuspendMinutes = opts.autoSuspend;
    if (opts.maxRun !== undefined) body.maxRunMinutes = opts.maxRun;
    if (opts.allowOut) body.allowOut = String(opts.allowOut).split(',').map((s: string) => s.trim()).filter(Boolean);
    if (opts.denyOut) body.denyOut = String(opts.denyOut).split(',').map((s: string) => s.trim()).filter(Boolean);
    if (opts.private) body.allowPublicTraffic = false;
    if (opts.offline) body.allowInternetAccess = false;
    if (opts.volume?.length) {
      body.volumeMounts = opts.volume.map((v: string) => {
        const idx = v.lastIndexOf(':');
        if (idx < 1) die(`invalid --volume "${v}" (expected volumeId:/mount/path)`);
        return { volumeId: v.slice(0, idx), path: v.slice(idx + 1) };
      });
    }
    const rec = await api('POST', '/api/sandboxes', body);
    if (opts.json) return log(JSON.stringify(rec, null, 2));
    log(`created ${rec.name}  (${rec.id})  state=${rec.state}`);
    if (rec.trafficAccessToken) log(`traffic token: ${rec.trafficAccessToken}  # 保存好，访问沙箱服务需在请求头带 e2b-traffic-access-token`);
  });

program
  .command('get <ref>')
  .option('--json', 'output JSON')
  .description('Show a sandbox')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const s = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}`);
    if (opts.json) return log(JSON.stringify(s, null, 2));
    log(`name:         ${s.name}`);
    log(`id:           ${s.id}`);
    log(`state:        ${s.state}`);
    log(`template:     ${s.template ?? '—'}`);
    log(`size:         ${s.vcpus ? s.vcpus + ' vCPU' : 'default'} / ${s.memMiB ? s.memMiB + ' MiB' : 'default'}`);
    log(`auto-suspend: ${fmtDuration(s.autoSuspendMinutes)}`);
    log(`max-run:      ${fmtDuration(s.maxRunMinutes)}`);
    log(`last active:  ${new Date(s.lastActivityAt).toLocaleString()}`);
    if (s.ports?.length) log(`ports:        ${s.ports.join(', ')}`);
  });

for (const action of ['pause', 'resume'] as const) {
  program
    .command(`${action} <ref>`)
    .description(`${action} a sandbox`)
    .action(async (ref: string) => {
      await ensureDaemon();
      const rec = await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/${action}`);
      log(`${rec.name}: ${rec.state}`);
    });
}

program
  .command('rm <ref>')
  .alias('delete')
  .description('Delete a sandbox permanently')
  .option('-y, --yes', 'skip confirmation')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const s = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}`);
    if (!opts.yes && process.stdin.isTTY) {
      const rl = await import('node:readline/promises');
      const iface = rl.createInterface({ input: process.stdin, output: process.stdout });
      const ans = await iface.question(`Delete sandbox "${s.name}" (${s.id})? [y/N] `);
      iface.close();
      if (!/^y/i.test(ans.trim())) return log('aborted');
    }
    await api('DELETE', `/api/sandboxes/${encodeURIComponent(s.id)}`);
    log(`deleted ${s.name}`);
  });

program
  .command('exec <ref> [cmd...]')
  .description('Run a command inside a sandbox (e.g. cubeade exec box -- uname -a)')
  .option('--cwd <dir>', 'working directory', '/workspace')
  .option('--timeout <ms>', 'timeout in ms', Number)
  .allowUnknownOption(true)
  .action(async (ref: string, cmdParts: string[], opts: any) => {
    await ensureDaemon();
    const cmd = (cmdParts || []).join(' ');
    if (!cmd) die('command required: cubeade exec <ref> -- <command>');
    const res = await api<any>('POST', `/api/sandboxes/${encodeURIComponent(ref)}/exec`, { cmd, cwd: opts.cwd, timeoutMs: opts.timeout });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    process.exitCode = res.exitCode ?? 0;
  });

const snap = program.command('snapshot').alias('snap').description('Manage snapshots');
snap
  .command('ls')
  .option('--json', 'output JSON')
  .action(async (opts: any) => {
    await ensureDaemon();
    const list = await api<any[]>('GET', '/api/snapshots');
    if (opts.json) return log(JSON.stringify(list, null, 2));
    if (!list.length) return log('No snapshots yet.');
    printTable([
      ['SNAPSHOT ID', 'NAME', 'SANDBOX', 'STATUS', 'CREATED'],
      ...list.map((s) => [s.snapshotId, s.name ?? '—', s.sandboxId ?? '—', s.status ?? '—', s.createdAt ? new Date(s.createdAt).toLocaleString() : '—']),
    ]);
  });
snap
  .command('save <ref>')
  .option('--name <name>', 'snapshot name')
  .option('--ttl <seconds>', 'expire after N seconds', Number)
  .option('--mode <mode>', 'full | fs-only', 'full')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const body: any = { name: opts.name };
    if (opts.ttl !== undefined) body.ttlSeconds = opts.ttl;
    if (opts.mode === 'fs-only') body.mode = 'fs-only';
    const r = await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/snapshots`, body);
    log(`snapshot created: ${r.snapshotId}`);
  });
snap
  .command('rollback <ref> <snapshotId>')
  .action(async (ref: string, snapshotId: string) => {
    await ensureDaemon();
    await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/rollback`, { snapshotId });
    log(`rolled back ${ref} to ${snapshotId}`);
  });
snap
  .command('rm <snapshotId>')
  .action(async (snapshotId: string) => {
    await ensureDaemon();
    const r = await api('DELETE', `/api/snapshots/${encodeURIComponent(snapshotId)}`);
    log(r.ok ? `deleted snapshot ${snapshotId}` : `snapshot ${snapshotId} not found`);
  });

const sync = program.command('sync').description('Push/pull a local directory to/from a sandbox');
sync
  .command('push <ref> <localDir> [remoteDir]')
  .action(async (ref: string, localDir: string, remoteDir = '/workspace') => {
    await ensureDaemon();
    const r = await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/sync/push`, { localDir, remoteDir });
    log(`pushed ${r.files} files (${(r.bytes / 1024).toFixed(1)} KB) -> ${remoteDir}`);
  });
sync
  .command('pull <ref> <localDir> [remoteDir]')
  .action(async (ref: string, localDir: string, remoteDir = '/workspace') => {
    await ensureDaemon();
    const r = await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/sync/pull`, { localDir, remoteDir });
    log(`pulled ${(r.bytes / 1024).toFixed(1)} KB -> ${localDir}`);
  });

program
  .command('open [ref]')
  .description('Open the CubeADE web dashboard in your browser')
  .option('--agent <agent>', 'agent to launch in the terminal', 'shell')
  .action(async (ref: string | undefined, opts: any) => {
    await ensureDaemon();
    let url = baseUrl() + '/';
    if (ref) {
      const s = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}`);
      url += `?sandbox=${encodeURIComponent(s.id)}&agent=${encodeURIComponent(opts.agent)}`;
    }
    log(url);
    const { execFile } = await import('node:child_process');
    execFile('open', [url], () => {});
  });

program
  .command('agent <ref> [agent]')
  .description('Open a sandbox terminal with an agent: shell | claude | codex | opencode')
  .action(async (ref: string, agent = 'claude') => {
    await ensureDaemon();
    const s = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}`);
    if (s.state !== 'running') {
      await api('POST', `/api/sandboxes/${encodeURIComponent(s.id)}/resume`);
      log(`resumed ${s.name}`);
    }
    const url = `${baseUrl()}/?sandbox=${encodeURIComponent(s.id)}&agent=${encodeURIComponent(agent)}`;
    log(url);
    const { execFile } = await import('node:child_process');
    execFile('open', [url], () => {});
  });

program
  .command('key <name>')
  .description('Create an API key for Agent access (set CUBEADE_KEY=<key> in the Agent environment)')
  .action(async (name: string) => {
    await ensureDaemon();
    const r = await api('POST', '/api/keys', { name });
    log(`CUBEADE_KEY=${r.key}`);
    log(`# Save this key now — it is only shown once. Export it as CUBEADE_KEY for local Agents.`);
  });

program
  .command('ssh <ref>')
  .description('Attach an interactive shell to a sandbox in THIS terminal (like ssh into the sandbox)')
  .option('--agent <agent>', 'agent to start: shell | claude | codex | opencode', 'shell')
  .option('--cwd <dir>', 'working directory inside the sandbox', '/workspace')
  .option('--command <cmd>', 'custom command to run instead of a shell')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    let s = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}`);
    if (s.state !== 'running') {
      process.stderr.write(`cubeade: sandbox ${s.name} is ${s.state}, resuming...\r\n`);
      await api('POST', `/api/sandboxes/${encodeURIComponent(s.id)}/resume`);
    }
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;
    const q = new URLSearchParams({
      agent: opts.agent || 'shell',
      cwd: opts.cwd || '/workspace',
      cols: String(cols),
      rows: String(rows),
    });
    if (opts.command) q.set('command', String(opts.command));
    const cfg = loadConfig();
    const k = process.env.CUBEADE_KEY || '';
    if (k) q.set('key', k);
    const wsUrl = `ws://127.0.0.1:${cfg.daemonPort}/ws/terminal/${encodeURIComponent(s.id)}?${q.toString()}`;
    const ws = new WebSocket(wsUrl);
    let raw = false;
    const restore = () => {
      if (raw) {
        try {
          process.stdin.setRawMode(false);
        } catch {
          /* ignore */
        }
        raw = false;
      }
      try {
        process.stdin.pause();
      } catch {
        /* ignore */
      }
    };
    const finish = (code: number) => {
      restore();
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      process.exit(code);
    };
    ws.on('open', () => {
      if (process.stdin.isTTY) {
        try {
          process.stdin.setRawMode(true);
          raw = true;
        } catch {
          /* ignore */
        }
      }
      process.stdin.resume();
      process.stdin.on('data', (d: Buffer) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data: d.toString('utf8') }));
      });
      process.stdout.on('resize', () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: process.stdout.columns || cols, rows: process.stdout.rows || rows }));
        }
      });
    });
    ws.on('message', (buf) => {
      let msg: any;
      try {
        msg = JSON.parse(String(buf));
      } catch {
        return;
      }
      if (msg.type === 'output') process.stdout.write(String(msg.data ?? ''));
      else if (msg.type === 'error') {
        restore();
        process.stderr.write(`\r\nerror: ${msg.message}\r\n`);
        finish(1);
      } else if (msg.type === 'exit') {
        finish(Number(msg.code ?? 0) || 0);
      }
    });
    ws.on('close', () => finish(0));
    ws.on('error', (e: any) => {
      restore();
      process.stderr.write(`\r\nerror: ${e?.message ?? String(e)}\r\n`);
      process.exit(1);
    });
    process.on('SIGTERM', () => finish(0));
    process.on('SIGHUP', () => finish(0));
  });

program
  .command('templates')
  .description('List available templates')
  .action(async () => {
    await ensureDaemon();
    const list = await api<any[]>('GET', '/api/templates');
    if (!list.length) return log('No templates returned (check CubeAPI connection).');
    printTable([['ID', 'ALIAS', 'STATUS'], ...list.map((t) => [t.id, t.alias ?? '—', t.status ?? '—'])]);
  });

program
  .command('fork <ref>')
  .description('Fork a sandbox into 1..100 copies (server-side snapshot + clone)')
  .option('-n, --count <n>', 'number of copies', Number, 1)
  .option('--json', 'output JSON')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const r = await api<any[]>('POST', `/api/sandboxes/${encodeURIComponent(ref)}/fork`, { count: opts.count });
    if (opts.json) return log(JSON.stringify(r, null, 2));
    const ok = r.filter((x) => x.sandboxId);
    log(`forked ${ok.length}/${r.length}: ${ok.map((x) => x.sandboxId).join(', ') || '(none)'}`);
    for (const e of r.filter((x) => x.error)) log(`  error: ${e.error}`);
  });

program
  .command('network <ref>')
  .description('Update egress / public traffic policy of a sandbox')
  .option('--public', 'allow public URL without token')
  .option('--private', 'require e2b-traffic-access-token on public URL')
  .option('--internet', 'allow outbound internet (default)')
  .option('--offline', 'deny outbound internet except --allow-out')
  .option('--allow-out <targets>', 'comma-separated outbound allowlist')
  .option('--deny-out <targets>', 'comma-separated outbound denylist')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const body: any = {};
    if (opts.public) body.allowPublicTraffic = true;
    if (opts.private) body.allowPublicTraffic = false;
    if (opts.internet) body.allowInternetAccess = true;
    if (opts.offline) body.allowInternetAccess = false;
    if (opts.allowOut !== undefined) body.allowOut = String(opts.allowOut).split(',').map((s: string) => s.trim()).filter(Boolean);
    if (opts.denyOut !== undefined) body.denyOut = String(opts.denyOut).split(',').map((s: string) => s.trim()).filter(Boolean);
    if (!Object.keys(body).length) die('specify at least one of --public / --private / --internet / --offline / --allow-out / --deny-out');
    const r = await api<any>('PUT', `/api/sandboxes/${encodeURIComponent(ref)}/network`, body);
    log(`network updated: ${JSON.stringify(r.policy || body)}`);
  });

program
  .command('timeout <ref> <seconds>')
  .description('Set server-side idle timeout in seconds (-1 = never)')
  .action(async (ref: string, seconds: string) => {
    await ensureDaemon();
    await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/timeout`, { seconds: Number(seconds) });
    log(`timeout set to ${seconds}s`);
  });

const events = program.command('events').description('Inspect CubeShim sandbox events / logs');
events
  .command('show <ref>')
  .option('--limit <n>', 'max entries (max 2000)', Number, 200)
  .option('--tail', 'newest entries', false)
  .option('--cursor <n>', 'pagination cursor', Number)
  .option('--cursor-seq <n>', 'pagination cursorSeq', Number)
  .option('--json', 'output JSON')
  .action(async (ref: string, opts: any) => {
    await ensureDaemon();
    const q = new URLSearchParams({ limit: String(opts.limit) });
    if (opts.tail) q.set('tail', 'true');
    if (opts.cursor !== undefined) q.set('cursor', String(opts.cursor));
    if (opts.cursorSeq !== undefined) q.set('cursorSeq', String(opts.cursorSeq));
    const r = await api<any>('GET', `/api/sandboxes/${encodeURIComponent(ref)}/logs?${q}`);
    if (opts.json) return log(JSON.stringify(r, null, 2));
    for (const e of r.logs ?? []) log(`${e.timestamp || ''} [${e.level || 'info'}] ${e.message ?? e.line ?? ''}`);
    if (r.hasMore) log(`(hasMore=true nextCursor=${r.nextCursor} nextCursorSeq=${r.nextCursorSeq})`);
  });

const volumes = program.command('volumes').description('Manage persistent volumes');
volumes
  .command('ls')
  .action(async () => {
    await ensureDaemon();
    const list = await api<any[]>('GET', '/api/volumes');
    if (!list.length) return log('No volumes.');
    printTable([['VOLUME ID', 'NAME'], ...list.map((v) => [v.volumeId, v.name ?? '—'])]);
  });
volumes
  .command('create [name]')
  .option('--size <mib>', 'size in MiB', Number)
  .action(async (name: string | undefined, opts: any) => {
    await ensureDaemon();
    const v = await api<any>('POST', '/api/volumes', { name, sizeMB: opts.size });
    log(`created volume ${v.volumeId}`);
  });
volumes
  .command('rm <id>')
  .action(async (id: string) => {
    await ensureDaemon();
    await api('DELETE', `/api/volumes/${encodeURIComponent(id)}`);
    log(`deleted volume ${id}`);
  });
volumes
  .command('attach <ref> <volumeId> <path>')
  .option('--read-only', 'mount read-only', false)
  .action(async (ref: string, volumeId: string, p: string, opts: any) => {
    await ensureDaemon();
    await api('POST', `/api/sandboxes/${encodeURIComponent(ref)}/volumes/attach`, { volumeId, path: p, readOnly: !!opts.readOnly });
    log(`attached ${volumeId} at ${p}`);
  });

const tpl = program.command('template').description('Inspect and manage templates');
tpl
  .command('info <id>')
  .action(async (id: string) => {
    await ensureDaemon();
    log(JSON.stringify(await api('GET', `/api/templates/${encodeURIComponent(id)}`), null, 2));
  });
tpl
  .command('alias <id> <alias>')
  .description('Set a template alias (use "-" to clear)')
  .action(async (id: string, alias: string) => {
    await ensureDaemon();
    const r = await api<any>('PUT', `/api/templates/${encodeURIComponent(id)}/alias`, { alias: alias === '-' ? '' : alias });
    log(`alias updated: ${r.id} -> ${r.alias || '(cleared)'}`);
  });
tpl
  .command('build')
  .description('Build a new template from an OCI image')
  .requiredOption('--image <image>', 'container image')
  .option('--name <alias>', 'template alias')
  .option('--cpu <millicores>', 'base CPU in millicores', Number)
  .option('--memory <mib>', 'base memory in MiB', Number)
  .option('--max-cpu <millicores>', 'hotplug CPU ceiling', Number)
  .option('--max-memory <mib>', 'hotplug memory ceiling', Number)
  .option('--rootfs <size>', 'writable layer size e.g. 2Gi')
  .action(async (opts: any) => {
    await ensureDaemon();
    const body: any = { image: opts.image };
    if (opts.name) body.name = opts.name;
    if (opts.cpu) body.cpu = opts.cpu;
    if (opts.memory) body.memory = opts.memory;
    if (opts.maxCpu) body.maxCpu = opts.maxCpu;
    if (opts.maxMemory) body.maxMemory = opts.maxMemory;
    if (opts.rootfs) body.writableLayerSize = opts.rootfs;
    const r = await api<any>('POST', '/api/templates/build', body);
    log(`build started: templateId=${r.templateId} buildId=${r.buildId} status=${r.status}`);
  });

program
  .command('logs')
  .description('Show the path of the daemon log file')
  .action(() => log(path.join(cubeadeDir(), 'daemon.log')));

program.parseAsync().catch((e) => {
  die(e?.message ?? String(e));
});
