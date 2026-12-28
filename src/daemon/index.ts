import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { loadConfig, saveConfig, daemonInfoPath, cubeadeDir } from '../core/config.js';
import { Runtime, expandDuration, type CreateInput } from '../core/runtime.js';
import { PolicyEngine } from '../core/policy.js';
import type { CubeadeConfig } from '../core/types.js';
import { listKeys, createKey, revokeKey, verifyKey } from '../core/keys.js';

const AGENTS = [
  { id: 'shell', label: 'Shell', command: '' },
  { id: 'claude', label: 'Claude Code', command: 'claude' },
  { id: 'codex', label: 'Codex', command: 'codex' },
  { id: 'opencode', label: 'OpenCode', command: 'opencode' },
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

const here = path.dirname(fileURLToPath(import.meta.url));

function webRoot(): string {
  const candidates = [
    path.resolve(here, '../web'),
    path.resolve(here, '../../dist/web'),
    path.resolve(here, '../../web/dist'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return candidates[0];
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson<T = any>(req: http.IncomingMessage): Promise<T> {
  const buf = await readBody(req);
  if (!buf.length) return {} as T;
  try {
    return JSON.parse(buf.toString('utf8')) as T;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function maskConfig(cfg: CubeadeConfig): CubeadeConfig {
  return { ...cfg, apiKey: cfg.apiKey ? '••••••••' : '' };
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Open the user's LOCAL terminal attached to the sandbox (InstaADE's "Open in Terminal").
 * Writes a .command script and hands it to Terminal.app, mirroring InstaADE's ssh_config approach:
 * the shell line is `exec node <cli> ssh <sandbox> ...`, so the user lands in an interactive shell
 * inside the sandbox, just like `ssh`.
 */
function openLocalTerminal(
  name: string,
  opts: { agent?: string; cwd?: string; command?: string },
): { ok: true; command: string; terminal: string } {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new HttpError(400, 'The sandbox name has characters a terminal could run as commands, so it was not opened.');
  const agent = /^[a-zA-Z0-9_-]+$/.test(String(opts.agent ?? 'shell')) ? String(opts.agent ?? 'shell') : 'shell';
  const cli = path.resolve(here, '../cli/index.js');
  const args: string[] = ['ssh', name];
  if (agent && agent !== 'shell') args.push('--agent', agent);
  if (opts.cwd) args.push('--cwd', String(opts.cwd));
  if (opts.command) args.push('--command', String(opts.command));
  const line = `exec ${shQuote(process.execPath)} ${shQuote(cli)} ${args.map(shQuote).join(' ')}`;
  const dir = path.join(cubeadeDir(), 'terminal');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const file = path.join(dir, `cubeade-${safe}.command`);
  fs.writeFileSync(file, `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);

  if (process.platform !== 'darwin') {
    throw new HttpError(501, `Open a terminal and run: ${args.map(shQuote).join(' ')}`);
  }
  const child = spawn('open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true, command: `cubeade ${args.join(' ')}`, terminal: 'Terminal.app' };
}


/** Resolve the CubeProxy upstream (path-mode via proxyNodeIp, or host-mode via *.cube.app) for /p/<id>/<port><rest>. */
function sandboxUpstream(pathname: string, search: string, reqHeaders: http.IncomingHttpHeaders, cfg: CubeadeConfig, runtime: Runtime) {
  const m = pathname.match(/^\/p\/([^/]+)\/(\d+)(\/.*)?$/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  const port = Number(m[2]);
  const rest = m[3] || '/';
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  // Inject the per-sandbox traffic token when the sandbox has public traffic locked down.
  try {
    const rec = runtime.store.byId(id);
    if (rec?.trafficAccessToken) {
      headers['e2b-traffic-access-token'] = rec.trafficAccessToken;
      headers['cube-traffic-access-token'] = rec.trafficAccessToken;
    }
  } catch {
    /* ignore */
  }
  const scheme = cfg.proxyScheme || 'http';
  if (cfg.proxyNodeIp) {
    return {
      secure: scheme === 'https',
      host: cfg.proxyNodeIp,
      port: cfg.proxyPort || (scheme === 'https' ? 443 : 80),
      hostHeader: `${cfg.proxyNodeIp}:${cfg.proxyPort || 80}`,
      path: `/sandbox/${id}/${port}${rest}${search}`,
      headers,
    };
  }
  const domain = cfg.sandboxDomain || 'cube.app';
  return {
    secure: scheme === 'https',
    host: `${port}-${id}.${domain}`,
    port: cfg.proxyPort || (scheme === 'https' ? 443 : 80),
    hostHeader: `${port}-${id}.${domain}`,
    path: `${rest}${search}`,
    headers,
  };
}

/** Same-origin HTTP reverse proxy: /p/<sandboxId>/<port>/... -> CubeProxy. Lets the web UI embed noVNC without LAN/proxy issues. */
function proxyHttpToSandbox(req: http.IncomingMessage, res: http.ServerResponse, url: URL, cfg: CubeadeConfig, runtime: Runtime): void {
  const up = sandboxUpstream(url.pathname, url.search, req.headers, cfg, runtime);
  if (!up) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const headers: Record<string, string> = { ...up.headers, host: up.hostHeader };
  delete headers['accept-encoding'];
  const mod = up.secure ? https : http;
  const u = up; // stable non-null reference for the retry closure below
  const method = req.method || 'GET';
  const retriable = method === 'GET' || method === 'HEAD';
  const body: Buffer[] = [];
  let bodyLen = 0;
  const onBody = (c: Buffer) => {
    if (bodyLen < 8 * 1024 * 1024) {
      body.push(c);
      bodyLen += c.length;
    }
  };
  req.on('data', onBody);
  req.on('end', () => attempt(0));
  req.on('error', () => attempt(0));

  let attemptNum = 0;
  function attempt(n: number): void {
    const preq = mod.request(
      { host: u.host, port: u.port, path: u.path, method, headers, rejectUnauthorized: false },
      (pres) => {
        // CubeProxy returns 502 while the sandbox is waking or the proxy is churning; retry a few times.
        if (pres.statusCode && pres.statusCode >= 500 && retriable && n < 5) {
          pres.resume();
          attemptNum = n + 1;
          return setTimeout(() => attempt(attemptNum), 300 * attemptNum);
        }
        const outHeaders = { ...pres.headers };
        delete outHeaders['transfer-encoding'];
        res.writeHead(pres.statusCode || 502, outHeaders);
        pres.pipe(res);
      },
    );
    preq.on('error', (e: any) => {
      const code = e?.code;
      if (!res.headersSent && retriable && n < 5 && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN'].includes(code)) {
        attemptNum = n + 1;
        return setTimeout(() => attempt(attemptNum), 300 * attemptNum);
      }
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(`proxy error: ${e?.message ?? e}`);
      } else res.end();
    });
    if (body.length) {
      preq.write(Buffer.concat(body));
    }
    preq.end();
  }
}

/** Same-origin WebSocket reverse proxy for noVNC's websockify under /p/<sandboxId>/<port>/... */
function proxyWsToSandbox(req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, url: URL, cfg: CubeadeConfig, runtime: Runtime): void {
  const up = sandboxUpstream(url.pathname, url.search, req.headers, cfg, runtime);
  if (!up) {
    socket.destroy();
    return;
  }
  let attempts = 0;
  let done = false;
  const tryConnect = () => {
    const upstream = net.connect(up.port, up.host, () => {
      const lines: string[] = [`${req.method} ${up.path} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const key = k.toLowerCase();
        const val = key === 'host' ? up.hostHeader : Array.isArray(v) ? v.join(', ') : String(v);
        lines.push(`${key}: ${val}`);
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', (e: any) => {
      if (done || attempts++ > 5 || !['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE'].includes(e?.code)) {
        socket.destroy();
        return;
      }
      setTimeout(tryConnect, 400 * attempts);
    });
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => {
      done = true;
      upstream.destroy();
    });
    upstream.on('close', () => {
      if (done) socket.destroy();
    });
  };
  tryConnect();
}

function buildGlobalAgentPrompt(runtime: Runtime, cfg: CubeadeConfig, sandboxes: ReturnType<Runtime['list']> extends Promise<infer T> ? T : never): string {
  const apiBase = `http://127.0.0.1:${cfg.daemonPort}`;
  const names = sandboxes.map((s) => `- ${s.name} (${s.state}, ${s.template || 'default'})`).join('\n') || '- （当前没有沙箱，可用 cubeade create 新建）';
  return [
    `# CubeADE 沙箱集群管理提示词（给本地 Agent）`,
    ``,
    `你接管的是本机 CubeADE 沙箱集群。所有任务都在隔离的 CubeSandbox MicroVM 里执行，不要污染宿主机器。`,
    ``,
    `## 当前沙箱`,
    names,
    ``,
    `## 集群管理命令（CLI）`,
    ``,
    `  cubeade ls                        # 列出全部沙箱及状态`,
    `  cubeade status                    # 守护进程与 CubeAPI 健康状态`,
    `  cubeade doctor                    # 环境诊断`,
    `  cubeade create <name> --template <tpl>   # 新建沙箱`,
    `  cubeade templates                 # 可用模板`,
    `  cubeade pause <name> / resume <name> / rm <name> -y`,
    `  cubeade ssh <name>                # 交互式 shell`,
    `  cubeade exec <name> -- <cmd>      # 在沙箱里执行命令`,
    `  cubeade sync push <name> <本地目录> [远端目录]`,
    `  cubeade sync pull <name> <本地目录> [远端目录]`,
    `  cubeade snapshot save <name> / snapshot ls / snapshot rollback <name> <id> / snapshot rm <id>`,
    `  cubeade fork <name> --count <n>   # 基于当前状态复制 1~100 个沙箱`,
    `  cubeade network <name> [--public] [--internet] [--allow-out <target>]`,
    `  cubeade timeout <name> <seconds|-1>  # 设置服务端空闲超时（-1 永不超时）`,
    `  cubeade logs <name>               # 沙箱 CubeShim 事件日志`,
    `  cubeade volumes / volume create <name> / volume rm <id>`,
    `  cubeade template alias <id> <alias|-> / template build --image <image> --name <alias>`,
    ``,
    `## HTTP API（daemon 本机，Base: ${apiBase}）`,
    ``,
    `  GET    /api/sandboxes                     # 列表`,
    `  POST   /api/sandboxes  {"name","template"} # 创建`,
    `  GET    /api/sandboxes/<name>              # 详情`,
    `  PATCH  /api/sandboxes/<name>              # 改 autoSuspendMinutes / ports / desktopPort / takeoverIdleSeconds / agentPatterns`,
    `  DELETE /api/sandboxes/<name>              # 删除`,
    `  POST   /api/sandboxes/<name>/pause | /resume`,
    `  POST   /api/sandboxes/<name>/exec         {"cmd","cwd","timeoutMs"}`,
    `  POST   /api/sandboxes/<name>/run-code     {"code","language":"python"}`,
    `  GET    /api/sandboxes/<name>/files?path=/workspace`,
    `  GET|PUT /api/sandboxes/<name>/files/content?path=/workspace/x`,
    `  POST   /api/sandboxes/<name>/files/mkdir  {"path"}`,
    `  DELETE /api/sandboxes/<name>/files?path=...`,
    `  POST   /api/sandboxes/<name>/sync/push | /sync/pull  {"localDir","remoteDir"}`,
    `  GET|POST /api/sandboxes/<name>/snapshots  POST {"name"}`,
    `  POST   /api/sandboxes/<name>/rollback     {"snapshotId"}`,
    `  DELETE /api/snapshots/<snapshotId>`,
    `  GET|POST /api/sandboxes/<name>/ports      POST {"port":3000}`,
    `  GET    /api/sandboxes/<name>/metrics`,
    `  GET    /api/sandboxes/<name>/desktop`,
    `  POST   /api/sandboxes/<name>/desktop/handoff  {"to":"human"|"agent"}`,
    `  POST   /api/sandboxes/<name>/desktop/setup    {"port":6080}`,
    `  GET    /api/sandboxes/<name>/mcp-url      # MCP 网关地址（端口 50005）`,
    `  GET    /api/sandboxes/<name>/agent-prompt # 单沙箱接入提示词`,
    `  POST   /api/sandboxes/<name>/fork         {"count":1..100}`,
    `  PUT    /api/sandboxes/<name>/network      {"allowInternetAccess","allowPublicTraffic","allowOut","denyOut"}`,
    `  POST   /api/sandboxes/<name>/timeout      {"seconds":-1|3600}`,
    `  GET    /api/sandboxes/<name>/logs         ?limit=200&tail=true&cursor=&cursorSeq=`,
    `  GET    /api/sandboxes/<name>/exposed-port?port=<p>  # 节点直连端点（集群开启时）`,
    `  POST   /api/sandboxes/<name>/volumes      {"volumeId","path","readOnly"}`,
    `  GET|POST /api/volumes  POST {"name","sizeMB"}   DELETE /api/volumes/<id>`,
    `  GET    /api/templates/<id>  PUT /api/templates/<id>/alias {"alias"}`,
    `  POST   /api/templates/build {"image","name","cpu","memory","maxCpu","maxMemory"}`,
    `  GET    /api/templates/aliases/<alias>     # 解析模板别名`,
    `  GET    /api/templates/<id>/builds/<buildId>/status | /logs`,
    `  GET    /api/templates /api/snapshots /api/health /api/config`,
    ``,
    `## 鉴权`,
    ``,
    `  若客户端已创建 API Key，设置环境变量 export CUBEADE_KEY=<你的 Key>；所有 CLI 与 HTTP API 请求都需携带，否则返回 401。可在客户端「智能」页创建 Key。`,
    ``,
    `## 工作规范`,
    ``,
    `  1. 先 cubeade ls 看当前沙箱；优先复用已运行的沙箱，不重复创建。`,
    `  2. 写代码、装依赖、跑测试一律在沙箱内完成；产物放 /workspace，必要时 sync pull 回本地。`,
    `  3. 长时间服务用 nohup 启动并通过 POST /ports 暴露，再用返回的 URL 访问。`,
    `  4. 用完及时暂停（pause）避免资源浪费；删除前先确认。`,
  ].filter((l) => l !== '').join('\n');
}

function buildAgentPrompt(
  rec: ReturnType<Runtime['resolve']>,
  runtime: Runtime,
  cfg: CubeadeConfig,
): string {
  const name = rec.name;
  const state = rec.state;
  const apiBase = `http://127.0.0.1:${cfg.daemonPort}`;
  const proxy = rec.ports?.length
    ? rec.ports.map((p) => `  - 端口 ${p} -> ${runtime.portUrls(rec.id).find((x) => x.port === p)?.url ?? ''}`).join('\n')
    : '  - （暂无暴露端口，可用 POST /api/sandboxes/' + encodeURIComponent(name) + '/ports {"port": 3000} 添加）';
  return [
    `# CubeADE 沙箱接入说明（${name}）`,
    ``,
    `你有一个可用的隔离开发沙箱（CubeSandbox MicroVM，E2B 兼容）：`,
    ``,
    `- 名称：${name}`,
    `- 沙箱 ID：${rec.id}`,
    `- 状态：${state}`,
    `- 工作目录：/workspace（根目录只读，写文件请用 /workspace 或 /tmp）`,
    `- 模板：${rec.template ?? '未知'}`,
    ``,
    `## 鉴权`,
    ``,
    `本机 daemon 如已启用 API Key，请先在环境变量中设置 CUBEADE_KEY=<你的 Key>（可在客户端「智能」页创建），或在 HTTP 请求里带 X-CubeADE-Key 头。`,
    ``,
    `## 在沙箱里执行命令（推荐）`,
    ``,
    `  cubeade exec ${name} -- <你的命令>`,
    `  cubeade exec ${name} -- bash -c 'set -e; …'   # 多步骤`,
    `  cubeade ssh ${name}          # 交互式 shell（人用；Agent 用 exec 即可）`,
    `  cubeade sync push ${name} <本地目录>   # 本地文件拷进 /workspace`,
    `  cubeade sync pull ${name} <本地目录>   # 把 /workspace 拉回本地`,
    state !== 'running' ? `  沙箱当前是 ${state}：先执行  cubeade resume ${name}  再继续。` : ``,
    ``,
    `## HTTP API（daemon 本机）`,
    ``,
    `  Base: ${apiBase}   （需带 X-CubeADE-Key 头，或设置 CUBEADE_KEY 环境变量）`,
    `  - POST /api/sandboxes/${encodeURIComponent(name)}/exec   {"cmd": "...", "cwd": "/workspace"}`,
    `  - GET  /api/sandboxes/${encodeURIComponent(name)}/files?path=/workspace`,
    `  - PUT  /api/sandboxes/${encodeURIComponent(name)}/files/content?path=/workspace/x   （请求体为文件内容）`,
    `  - POST /api/sandboxes/${encodeURIComponent(name)}/resume | /pause | DELETE 删除`,
    `  - GET  /api/sandboxes/${encodeURIComponent(name)}/ports   （暴露端口的访问 URL）`,
    `  - POST /api/sandboxes/${encodeURIComponent(name)}/run-code   {"code":"print(1+1)","language":"python"}`,
    `  - GET  /api/sandboxes/${encodeURIComponent(name)}/logs?limit=200&tail=true   （CubeShim 事件日志）`,
    `  - PUT  /api/sandboxes/${encodeURIComponent(name)}/network   {"allowPublicTraffic":false}  （入站加锁，需带 e2b-traffic-access-token）`,
    `  - GET  /api/sandboxes/${encodeURIComponent(name)}/mcp-url   （MCP 网关地址，端口 50005）`,
    `  浏览器访问沙箱内服务：${proxy}`,
    ``,
    `## 规则`,
    ``,
    `  1. 所有文件读写、安装依赖、运行测试都在沙箱内通过上面的命令完成，不要污染宿主机器。`,
    `  2. 需要长时间运行的服务：nohup + 暴露端口（POST ports），用返回的 URL 访问。`,
    `  3. 交付产物放在 /workspace，结束前用 cubeade sync pull 拉回本地。`,
  ].filter((l) => l !== '').join('\n');
}

export function startDaemon(opts?: { port?: number; config?: CubeadeConfig }): { server: http.Server; port: number; runtime: Runtime } {
  const config = opts?.config ?? loadConfig();
  const runtime = new Runtime(config);
  const policy = new PolicyEngine(runtime);
  const wss = new WebSocketServer({ noServer: true });
  const port = opts?.port ?? config.daemonPort;
  // A random per-process secret given to the human's browser when it loads the UI page.
  // Requests carrying this cookie (UI fetches, iframe assets, WebSocket) are authorized
  // without an API key; local Agents / CLI still need CUBEADE_KEY (no cookie).
  // Persist the UI session secret so the browser's HttpOnly session cookie stays
  // valid across daemon / app restarts (otherwise every restart pops up the API-key
  // modal and breaks open terminals with 401).
  const uiSessionSecret = (() => {
    const file = path.join(cubeadeDir(), 'ui-session.key');
    try {
      const cur = fs.readFileSync(file, 'utf8').trim();
      if (/^[0-9a-f]{32,128}$/.test(cur)) return cur;
    } catch {
      /* create below */
    }
    const sec = crypto.randomBytes(24).toString('hex');
    try {
      fs.mkdirSync(cubeadeDir(), { recursive: true });
      fs.writeFileSync(file, sec, { mode: 0o600 });
    } catch {
      /* best-effort persistence */
    }
    return sec;
  })();

  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const method = req.method || 'GET';
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    // /api/health
    if (parts[1] === 'health' && method === 'GET') {
      const h = await runtime.provider.health();
      return sendJson(res, 200, { ok: true, provider: runtime.provider.kind, cube: h, apiVersion: 2, version: '0.2.0' });
    }
    if (parts[1] === 'config') {
      if (method === 'GET') return sendJson(res, 200, maskConfig(runtime.config));
      if (method === 'PUT' || method === 'PATCH') {
        const body = await readJson<Partial<CubeadeConfig>>(req);
        if (body.apiKey === '••••••••') delete body.apiKey;
        for (const k of Object.keys(body)) {
          if (!(k in runtime.config)) delete (body as any)[k];
        }
        const next = saveConfig(body);
        runtime.setConfig(loadConfig());
        return sendJson(res, 200, maskConfig(next));
      }
    }
    if (parts[1] === 'agents' && method === 'GET') return sendJson(res, 200, AGENTS);
    if (parts[1] === 'keys') {
      if (parts.length === 2 && method === 'GET') return sendJson(res, 200, listKeys());
      if (parts.length === 2 && method === 'POST') {
        const body = await readJson<any>(req);
        return sendJson(res, 201, createKey(body?.name || 'Agent'));
      }
      if (parts.length === 3 && method === 'DELETE') {
        return sendJson(res, 200, { ok: revokeKey(decodeURIComponent(parts[2])) });
      }
    }
    if (parts[1] === 'agent-prompt' && method === 'GET') {
      return sendJson(res, 200, { prompt: buildGlobalAgentPrompt(runtime, config, await runtime.list()) });
    }
    if (parts[1] === 'templates') {
      if (parts.length === 2 && method === 'GET') {
        try {
          return sendJson(res, 200, await runtime.templatesList());
        } catch (e: any) {
          return sendJson(res, 200, []);
        }
      }
      if (parts[2] === 'build' && method === 'POST') {
        const body = await readJson<any>(req);
        return sendJson(res, 201, await runtime.templateBuild(body));
      }
      if (parts[2] === 'aliases' && parts.length === 4 && method === 'GET') {
        const alias = decodeURIComponent(parts[3]);
        try {
          return sendJson(res, 200, await runtime.templateDetail(alias));
        } catch (e: any) {
          throw new HttpError(404, `Template alias "${alias}" not found: ${e?.message ?? e}`);
        }
      }
      if (parts.length >= 4 && parts[3] === 'alias' && method === 'PUT') {
        const body = await readJson<any>(req);
        const alias = body.alias === undefined || body.alias === '' ? null : String(body.alias);
        return sendJson(res, 200, await runtime.templateSetAlias(decodeURIComponent(parts[2]), alias));
      }
      if (parts.length >= 5 && parts[3] === 'builds' && parts[5] === 'status' && method === 'GET') {
        const r = await fetch(`${runtime.config.apiUrl.replace(/\/$/, '')}/templates/${encodeURIComponent(parts[2])}/builds/${encodeURIComponent(parts[4])}/status`);
        return sendJson(res, r.status, await r.json().catch(() => ({})));
      }
      if (parts.length >= 5 && parts[3] === 'builds' && parts[5] === 'logs' && method === 'GET') {
        const r = await fetch(`${runtime.config.apiUrl.replace(/\/$/, '')}/templates/${encodeURIComponent(parts[2])}/builds/${encodeURIComponent(parts[4])}/logs`);
        return sendJson(res, r.status, await r.json().catch(() => ({})));
      }
      if (parts.length === 3 && method === 'GET') {
        return sendJson(res, 200, await runtime.templateDetail(decodeURIComponent(parts[2])));
      }
      if (parts.length === 3 && method === 'DELETE') {
        const r = await fetch(`${runtime.config.apiUrl.replace(/\/$/, '')}/templates/${encodeURIComponent(parts[2])}`, { method: 'DELETE' });
        return sendJson(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : await r.json().catch(() => ({ ok: false })));
      }
    }
    if (parts[1] === 'volumes') {
      if (parts.length === 2 && method === 'GET') return sendJson(res, 200, await runtime.volumeList());
      if (parts.length === 2 && method === 'POST') {
        const body = await readJson<any>(req);
        return sendJson(res, 201, await runtime.volumeCreate(body.name, body.sizeMB ? Number(body.sizeMB) : undefined));
      }
      if (parts.length === 3 && method === 'DELETE') {
        return sendJson(res, 200, { ok: await runtime.volumeDelete(decodeURIComponent(parts[2])) });
      }
    }
    if (parts[1] === 'snapshots') {
      if (parts.length === 2 && method === 'GET') return sendJson(res, 200, await runtime.snapshotList());
      if (parts.length === 3 && method === 'DELETE') {
        const ok = await runtime.snapshotDelete(decodeURIComponent(parts[2]));
        return sendJson(res, 200, { ok });
      }
    }
    if (parts[1] === 'sandboxes') {
      if (parts.length === 2) {
        if (method === 'GET') return sendJson(res, 200, await runtime.list());
        if (method === 'POST') {
          const body = await readJson<any>(req);
          const input: CreateInput = {
            name: body.name,
            template: body.template,
            vcpus: body.vcpus ? Number(body.vcpus) : undefined,
            memMiB: body.memMiB ? Number(body.memMiB) : undefined,
            rootfsSize: body.rootfsSize || undefined,
            autoSuspendMinutes: body.autoSuspendMinutes !== undefined ? expandDuration(body.autoSuspendMinutes) : undefined,
            maxRunMinutes: body.maxRunMinutes !== undefined ? expandDuration(body.maxRunMinutes) : undefined,
            allowInternetAccess: body.allowInternetAccess !== undefined ? body.allowInternetAccess === true || body.allowInternetAccess === 'true' : undefined,
            allowPublicTraffic: body.allowPublicTraffic !== undefined ? body.allowPublicTraffic === true || body.allowPublicTraffic === 'true' : undefined,
            allowOut: Array.isArray(body.allowOut) ? body.allowOut.map(String) : body.allowOut ? String(body.allowOut).split(',').map((s: string) => s.trim()).filter(Boolean) : undefined,
            denyOut: Array.isArray(body.denyOut) ? body.denyOut.map(String) : body.denyOut ? String(body.denyOut).split(',').map((s: string) => s.trim()).filter(Boolean) : undefined,
            volumeMounts: Array.isArray(body.volumeMounts) ? body.volumeMounts : undefined,
          };
          const rec = await runtime.create(input);
          return sendJson(res, 201, rec);
        }
      }
      const ref = decodeURIComponent(parts[2]);
      if (parts.length === 3) {
        if (method === 'GET') return sendJson(res, 200, await runtime.get(ref));
        if (method === 'PATCH') {
          const body = await readJson<any>(req);
          const patch: any = {};
          if (body.name !== undefined) patch.name = body.name;
          if (body.autoSuspendMinutes !== undefined) patch.autoSuspendMinutes = expandDuration(body.autoSuspendMinutes);
          if (body.maxRunMinutes !== undefined) patch.maxRunMinutes = expandDuration(body.maxRunMinutes);
          if (body.ports !== undefined) patch.ports = body.ports;
          if (body.labels !== undefined) patch.labels = body.labels;
          if (body.desktopPort !== undefined) patch.desktopPort = Number(body.desktopPort);
          if (body.takeoverIdleSeconds !== undefined) patch.takeoverIdleSeconds = Number(body.takeoverIdleSeconds);
          if (body.agentPatterns !== undefined) patch.agentPatterns = String(body.agentPatterns);
          return sendJson(res, 200, await runtime.update(ref, patch));
        }
        if (method === 'DELETE') {
          await runtime.kill(ref);
          return sendJson(res, 200, { ok: true });
        }
      }
      const action = parts[3];
      if (parts.length === 4) {
        if (action === 'pause' && method === 'POST') return sendJson(res, 200, await runtime.pause(ref, 'manual'));
        if (action === 'resume' && method === 'POST') return sendJson(res, 200, await runtime.resume(ref));
        if (action === 'connect' && method === 'POST') {
          await runtime.provider.connect(runtime.resolve(ref).id);
          return sendJson(res, 200, await runtime.resume(ref));
        }
        if (action === 'exec' && method === 'POST') {
          const body = await readJson<any>(req);
          const cmd = String(body.cmd ?? '');
          if (!cmd) throw new HttpError(400, 'cmd is required');
          return sendJson(res, 200, await runtime.exec(ref, cmd, { cwd: body.cwd, timeoutMs: body.timeoutMs }));
        }
        if (action === 'files' && method === 'GET') {
          const p = url.searchParams.get('path') || '/';
          return sendJson(res, 200, await runtime.filesList(ref, p));
        }
        if (action === 'files' && method === 'DELETE') {
          const p = url.searchParams.get('path');
          if (!p || p === '/') throw new HttpError(400, 'path is required');
          await runtime.filesRemove(ref, p);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'ports' && method === 'GET') return sendJson(res, 200, runtime.portUrls(ref));
        if (action === 'snapshots' && method === 'GET') return sendJson(res, 200, await runtime.snapshotList());
        if (action === 'snapshots' && method === 'POST') {
          const body = await readJson<any>(req);
          return sendJson(res, 201, await runtime.snapshotCreate(ref, {
            name: body.name || undefined,
            ttlSeconds: body.ttlSeconds !== undefined ? Number(body.ttlSeconds) : undefined,
            mode: body.mode === 'fs-only' ? 'fs-only' : body.mode === 'full' ? 'full' : undefined,
          }));
        }
        if (action === 'rollback' && method === 'POST') {
          const body = await readJson<any>(req);
          if (!body.snapshotId) throw new HttpError(400, 'snapshotId is required');
          await runtime.rollback(ref, String(body.snapshotId));
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'ports' && method === 'POST') {
          const body = await readJson<any>(req);
          const port = Number(body.port);
          if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new HttpError(400, 'Invalid port');
          const rec = runtime.resolve(ref);
          const ports = Array.from(new Set([...(rec.ports ?? []), port]));
          await runtime.update(rec.id, { ports });
          return sendJson(res, 200, runtime.portUrls(rec.id));
        }
        if (action === 'desktop' && method === 'GET') return sendJson(res, 200, await runtime.desktopStatus(ref));
        if (action === 'metrics' && method === 'GET') return sendJson(res, 200, await runtime.metrics(ref));
        if (action === 'agent-prompt' && method === 'GET') {
          const rec = runtime.resolve(ref);
          return sendJson(res, 200, { prompt: buildAgentPrompt(rec, runtime, config) });
        }
        if (action === 'run-code' && method === 'POST') {
          const body = await readJson<any>(req);
          const code = String(body.code ?? '');
          if (!code) throw new HttpError(400, 'code is required');
          const lang = String(body.language || 'python').toLowerCase();
          const cmd = lang === 'python' ? `python3 -c ${shQuote(code)}` : code;
          return sendJson(res, 200, await runtime.exec(ref, cmd, { cwd: body.cwd || '/workspace', timeoutMs: body.timeoutMs || 30000 }));
        }
        if (action === 'mcp-url' && method === 'GET') {
          const rec = runtime.resolve(ref);
          return sendJson(res, 200, { port: 50005, ...runtime.provider.getHost(rec.id, 50005) });
        }
        if (action === 'open-terminal' && method === 'POST') {
          const body = await readJson<any>(req).catch(() => ({}) as any);
          const rec = runtime.resolve(ref);
          return sendJson(res, 200, openLocalTerminal(rec.name, body ?? {}));
        }
        if (action === 'fork' && method === 'POST') {
          const body = await readJson<any>(req).catch(() => ({}) as any);
          const count = body?.count !== undefined ? Number(body.count) : 1;
          if (!Number.isInteger(count) || count < 1 || count > 100) throw new HttpError(400, 'count must be an integer between 1 and 100');
          return sendJson(res, 201, await runtime.fork(ref, count));
        }
        if (action === 'network' && method === 'PUT') {
          const body = await readJson<any>(req);
          const policy: any = {};
          if (body.allowInternetAccess !== undefined) policy.allowInternetAccess = body.allowInternetAccess === true || body.allowInternetAccess === 'true';
          if (body.allowPublicTraffic !== undefined) policy.allowPublicTraffic = body.allowPublicTraffic === true || body.allowPublicTraffic === 'true';
          if (body.allowOut !== undefined) policy.allowOut = Array.isArray(body.allowOut) ? body.allowOut.map(String) : String(body.allowOut).split(',').map((s: string) => s.trim()).filter(Boolean);
          if (body.denyOut !== undefined) policy.denyOut = Array.isArray(body.denyOut) ? body.denyOut.map(String) : String(body.denyOut).split(',').map((s: string) => s.trim()).filter(Boolean);
          return sendJson(res, 200, await runtime.updateNetwork(ref, policy));
        }
        if (action === 'timeout' && method === 'POST') {
          const body = await readJson<any>(req);
          const seconds = body.seconds !== undefined ? Number(body.seconds) : body.timeout !== undefined ? Number(body.timeout) : NaN;
          if (!Number.isFinite(seconds) || (seconds < 0 && seconds !== -1)) throw new HttpError(400, 'seconds must be >= 0 or -1 (never)');
          await runtime.setTimeout(ref, Math.ceil(seconds));
          return sendJson(res, 200, { ok: true, seconds: Math.ceil(seconds) });
        }
        if (action === 'logs' && method === 'GET') {
          const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined;
          const tail = url.searchParams.get('tail') === 'true';
          const cursor = url.searchParams.get('cursor') ? Number(url.searchParams.get('cursor')) : undefined;
          const cursorSeq = url.searchParams.get('cursorSeq') ? Number(url.searchParams.get('cursorSeq')) : undefined;
          return sendJson(res, 200, await runtime.getLogs(ref, { limit, tail, cursor, cursorSeq }));
        }
        if (action === 'exposed-port' && method === 'GET') {
          const p = Number(url.searchParams.get('port'));
          if (!Number.isInteger(p) || p < 1 || p > 65535) throw new HttpError(400, 'port is required');
          return sendJson(res, 200, { port: p, endpoint: await runtime.exposedPortEndpoint(ref, p) });
        }
        if (action === 'volumes' && method === 'GET') {
          return sendJson(res, 200, (await runtime.volumeList()).map((v) => ({ volumeId: v.volumeId, name: v.name })));
        }
      }
      if (parts.length === 5) {
        const sub = parts[4];
        if (action === 'volumes' && sub === 'attach' && method === 'POST') {
          const body = await readJson<any>(req);
          if (!body.volumeId || !body.path) throw new HttpError(400, 'volumeId and path are required');
          await runtime.attachVolume(ref, String(body.volumeId), String(body.path), body.readOnly === true || body.readOnly === 'true');
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'files' && sub === 'content') {
          const p = url.searchParams.get('path');
          if (!p) throw new HttpError(400, 'path is required');
          if (method === 'GET') {
            const data = await runtime.filesRead(ref, p);
            res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length });
            res.end(data);
            return;
          }
          if (method === 'PUT' || method === 'POST') {
            const data = await readBody(req);
            await runtime.filesWrite(ref, p, data);
            return sendJson(res, 200, { ok: true, bytes: data.length });
          }
        }
        if (action === 'files' && sub === 'mkdir' && method === 'POST') {
          const body = await readJson<any>(req);
          await runtime.filesMkdir(ref, String(body.path));
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'sync' && sub === 'push' && method === 'POST') {
          const body = await readJson<any>(req);
          if (!body.localDir) throw new HttpError(400, 'localDir is required');
          return sendJson(res, 200, await runtime.syncPush(ref, String(body.localDir), body.remoteDir || '/workspace'));
        }
        if (action === 'desktop' && sub === 'handoff' && method === 'POST') {
          const body = await readJson<any>(req);
          const to = body.to === 'human' ? 'human' : body.to === 'agent' ? 'agent' : null;
          if (!to) throw new HttpError(400, 'to must be "human" or "agent"');
          return sendJson(res, 200, await runtime.handoff(ref, to));
        }
        if (action === 'desktop' && sub === 'activity' && method === 'POST') {
          runtime.desktopActivity(ref);
          return sendJson(res, 200, { ok: true });
        }
        if (action === 'desktop' && sub === 'setup' && method === 'POST') {
          const body = await readJson<any>(req);
          const port = body.port !== undefined ? Number(body.port) : undefined;
          if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new HttpError(400, 'Invalid port');
          return sendJson(res, 200, await runtime.desktopSetup(ref, port));
        }
        if (action === 'sync' && sub === 'pull' && method === 'POST') {
          const body = await readJson<any>(req);
          if (!body.localDir) throw new HttpError(400, 'localDir is required');
          return sendJson(res, 200, await runtime.syncPull(ref, String(body.localDir), body.remoteDir || '/workspace'));
        }
      }
    }
    throw new HttpError(404, `Unknown API route: ${method} ${url.pathname}`);
  }

  function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    const root = webRoot();
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || !path.extname(rel)) rel = '/index.html';
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root)) {
      res.writeHead(403);
      return void res.end('Forbidden');
    }
    const isHtml = file.endsWith('index.html');
    const htmlHeaders: Record<string, string> = {
      'content-type': MIME['.html'],
      'set-cookie': `${UI_SESSION_COOKIE}=${uiSessionSecret}; Path=/; HttpOnly; SameSite=Strict`,
    };
    fs.readFile(file, (err, data) => {
      if (err) {
        // SPA fallback
        fs.readFile(path.join(root, 'index.html'), (err2, html) => {
          if (err2) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return void res.end('CubeADE web UI is not built yet. Run `npm run build` in the cubeade repo.');
          }
          res.writeHead(200, htmlHeaders);
          res.end(html);
        });
        return;
      }
      if (isHtml) {
        res.writeHead(200, htmlHeaders);
        return void res.end(data);
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  }

function cookieValue(req: http.IncomingMessage, name: string): string {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(String(req.headers.cookie || ''));
  return m ? decodeURIComponent(m[1]) : '';
}
function cookieKey(req: http.IncomingMessage): string {
  return cookieValue(req, 'cubeade_key');
}
/** Per-process session secret handed to the web UI (the human's browser) on page load. */
const UI_SESSION_COOKIE = 'cubeade_ui';
function uiSessionFor(req: http.IncomingMessage, secret: string): boolean {
  const v = cookieValue(req, UI_SESSION_COOKIE);
  return !!v && v === secret;
}

function providedApiKey(req: http.IncomingMessage, url: URL): string {
  return String(req.headers['x-cubeade-key'] || req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('key') || cookieKey(req) || '');
}

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    // API key enforcement: once keys exist, every API / proxy / websocket request must present one.
    const providedKey = providedApiKey(req, url);
    const isStatic = !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/p/');
    if (!isStatic && !uiSessionFor(req, uiSessionSecret) && !verifyKey(providedKey)) {
      return sendJson(res, 401, { error: 'Unauthorized: a valid CubeADE API key is required (X-CubeADE-Key or Authorization: Bearer). Open Settings → Access keys to create one.' });
    }
    try {
      if (url.pathname.startsWith('/p/')) {
        proxyHttpToSandbox(req, res, url, runtime.config, runtime);
      } else if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, url);
      } else {
        res.writeHead(405);
        res.end();
      }
    } catch (e: any) {
      const status = e instanceof HttpError ? e.status : /not found/i.test(String(e?.message)) ? 404 : 400;
      if (!res.headersSent) sendJson(res, status, { error: e?.message ?? String(e) });
      else res.end();
    }
  });

  // --- Terminal websocket: /ws/terminal/:id?agent=claude&cwd=/workspace&cols=100&rows=30 ---
  wss.on('connection', async (ws: WebSocket, req: http.IncomingMessage, url: URL) => {
    const ref = decodeURIComponent(url.pathname.split('/')[3] || '');
    const agentId = url.searchParams.get('agent') || 'shell';
    const cwd = url.searchParams.get('cwd') || '/workspace';
    const cols = Number(url.searchParams.get('cols')) || 100;
    const rows = Number(url.searchParams.get('rows')) || 30;
    const agent = AGENTS.find((a) => a.id === agentId);
    const custom = url.searchParams.get('command') || '';
    const command = custom || agent?.command || '';
    let pty: Awaited<ReturnType<Runtime['createPty']>> | undefined;
    let closed = false;

    const send = (obj: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
    };
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'input') {
          runtime.touch(ref);
          pty?.write(String(msg.data ?? ''));
        } else if (msg.type === 'resize' && msg.rows && msg.cols) pty?.resize(Number(msg.rows), Number(msg.cols));
        else if (msg.type === 'interrupt') pty?.write('\x03');
      } catch {
        /* ignore malformed frames */
      }
    });
    ws.on('close', () => {
      closed = true;
      pty?.disconnect();
    });
    ws.on('error', () => {
      closed = true;
      pty?.disconnect();
    });

    try {
      pty = await runtime.createPty(ref, {
        rows,
        cols,
        cwd,
        command: command || undefined,
        onData: (data) => send({ type: 'output', data }),
        onExit: (code) => {
          send({ type: 'exit', code });
          if (!closed && ws.readyState === ws.OPEN) ws.close(1000, 'pty exited');
        },
        onError: (message) => send({ type: 'error', message }),
      });
      send({ type: 'ready', ptyId: pty.id, agent: agentId, cwd });
    } catch (e: any) {
      send({ type: 'error', message: e?.message ?? String(e) });
      ws.close(1011, 'pty failed');
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const providedKey = providedApiKey(req, url);
    if (!uiSessionFor(req, uiSessionSecret) && !verifyKey(providedKey)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname.startsWith('/ws/terminal/')) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url));
    } else if (url.pathname.startsWith('/p/')) {
      proxyWsToSandbox(req, socket, head, url, runtime.config, runtime);
    } else {
      socket.destroy();
    }
  });

  server.listen(port, '127.0.0.1', () => {
    policy.start();
    try {
      fs.mkdirSync(cubeadeDir(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(daemonInfoPath(), JSON.stringify({ pid: process.pid, port, host: '127.0.0.1', startedAt: new Date().toISOString() }) + '\n');
    } catch {
      /* ignore */
    }
    const kind = runtime.provider.kind === 'mock' ? 'MOCK (offline demo)' : `CubeAPI ${runtime.config.apiUrl}`;
    console.log(`[cubeade] daemon listening on http://127.0.0.1:${port}  ·  provider: ${kind}`);
    if (runtime.config.mock) console.log('[cubeade] mock mode enabled: sandboxes are backed by local folders under ~/.cubeade/mock');
  });

  server.on('error', (e: any) => {
    if (e?.code === 'EADDRINUSE') {
      console.error(`[cubeade] port ${port} is already in use — is the daemon already running?`);
      process.exit(0);
    }
    throw e;
  });

  const shutdown = () => {
    policy.stop();
    server.close();
    try {
      fs.rmSync(daemonInfoPath(), { force: true });
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, port, runtime };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  let port: number | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) port = Number(args[++i]);
  }
  startDaemon({ port });
}
