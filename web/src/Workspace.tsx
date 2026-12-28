import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, jsonInit, ago, getStoredKey, type AgentItem, type Sandbox, type SandboxLogsResult, type VolumeItem } from './api';
import type { ToastFn } from './App';
import TerminalSheet from './TerminalSheet';
import Files from './Files';
import Metrics from './Metrics';
import Ports from './Ports';
import Snapshots from './Snapshots';
import {
  IconGrid,
  IconTerminal,
  IconDesktop,
  IconFolder,
  IconActivity,
  IconNetwork,
  IconGear,
  IconRefresh,
  IconExternal,
  IconX,
  IconCopy,
  IconCheck,
  IconCli,
  IconPause,
  IconPlay,
  AgentGlyph,
} from './ui';

type TabId = 'computer' | 'details' | 'metrics' | 'ports' | 'filesystem' | 'integrations' | 'settings';

const TABS: { id: TabId; label: string }[] = [
  { id: 'computer', label: 'Computer' },
  { id: 'details', label: 'Details' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'ports', label: 'Ports' },
  { id: 'filesystem', label: 'Filesystem' },
  { id: 'integrations', label: 'Intelligence' },
  { id: 'settings', label: 'Settings' },
];

interface DesktopStatus {
  controller: 'agent' | 'human';
  desktopPort: number;
  takeoverIdleSeconds: number;
  agentPatterns: string;
  humanSince?: string;
  lastHumanInputAt?: string;
  idleRemainingSeconds: number;
  host: string;
  url: string;
  agentProcesses: { pid: number; command: string }[];
}

const AUTO_SLEEP_OPTIONS = [0, 10, 30, 60, 120, 240];

function errMsg(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e && typeof e.message === 'string') return e.message;
  return String(e);
}

export default function Workspace(props: {
  sandbox: Sandbox;
  agents: AgentItem[];
  initialTab?: TabId;
  initialAgent?: string;
  onBack: () => void;
  onChanged: () => void;
  toast: ToastFn;
}) {
  const { sandbox: sb, onChanged, toast } = props;
  const [tab, setTab] = useState<TabId>(props.initialTab || 'computer');
  const [split, setSplit] = useState(42);
  const [termCollapsed, setTermCollapsed] = useState(false);
  const [reconnectSignal, setReconnectSignal] = useState(0);
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState(false);
  const [syncLocal, setSyncLocal] = useState('');
  const [syncRemote, setSyncRemote] = useState('/workspace');
  const [syncMode, setSyncMode] = useState<'push' | 'pull'>('push');
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [frameErr, setFrameErr] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [logOpen, setLogOpen] = useState(false);
  const [setupOut, setSetupOut] = useState<string | null>(null);
  const [autoSleep, setAutoSleep] = useState(sb.autoSuspendMinutes);
  const [desktopPort, setDesktopPort] = useState(String(sb.desktopPort || 6080));
  const [idleSec, setIdleSec] = useState(String(sb.takeoverIdleSeconds || 60));
  const [patterns, setPatterns] = useState(sb.agentPatterns || 'claude|codex|opencode|playwright');
  const [logs, setLogs] = useState<SandboxLogsResult | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [volumes, setVolumes] = useState<VolumeItem[]>([]);
  const [volId, setVolId] = useState('');
  const [volPath, setVolPath] = useState('/data');
  const [volReadOnly, setVolReadOnly] = useState(false);
  const [netPublic, setNetPublic] = useState(sb.allowPublicTraffic !== false);
  const [netInternet, setNetInternet] = useState(sb.allowInternetAccess !== false);
  const [netAllowOut, setNetAllowOut] = useState((sb.allowOut || []).join(', '));
  const [netDenyOut, setNetDenyOut] = useState((sb.denyOut || []).join(', '));
  const [timeoutSec, setTimeoutSec] = useState('');
  const splitRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastInputRef = useRef<number | null>(null);
  const lastSentRef = useRef(0);
  const portTouched = useRef(false);

  const running = sb.state === 'running';

  const loadDesktop = useCallback(async () => {
    try {
      const st = await api<DesktopStatus>(`/sandboxes/${sb.id}/desktop`);
      setDesktop(st);
      if (!portTouched.current) setDesktopPort(String(st.desktopPort));
      if (st.controller === 'human') {
        const base = st.lastHumanInputAt || st.humanSince;
        if (base) lastInputRef.current = new Date(base).getTime();
      } else {
        lastInputRef.current = null;
      }
    } catch (e: unknown) {
      toast(errMsg(e), 'err');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sb.id, toast]);

  useEffect(() => {
    void loadDesktop();
    const t = window.setInterval(() => void loadDesktop(), 3000);
    return () => window.clearInterval(t);
  }, [loadDesktop]);

  useEffect(() => {
    if (desktop?.controller !== 'human') return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [desktop?.controller]);

  useEffect(() => {
    if (!desktop?.url) return;
    // Healthcheck hits vnc.html (websockify answers plain HTTP with 404 but the
    // WebSocket upgrade itself works fine); only network errors / 5xx mean down.
    const probe = new URL(desktop.url);
    probe.search = probe.search.replace(/([&?])path=[^&]*/, '$1path=' + (probe.pathname.match(/^\/p\/[^/]+\/\d+/)?.[0].slice(1) ?? '') + '/websockify');
    probe.pathname = probe.pathname.replace(/vnc\.html.*$/, 'vnc.html');
    fetch(probe.toString(), { cache: 'no-store' })
      .then((r) => setFrameErr(r.status >= 500))
      .catch(() => setFrameErr(true));
  }, [desktop?.url, frameKey]);

  useEffect(() => {
    if (!frameErr) return;
    const t = window.setInterval(() => setFrameKey((k) => k + 1), 8000);
    return () => window.clearInterval(t);
  }, [frameErr]);

  const action = async (label: string, fn: () => Promise<any>, okMsg?: string) => {
    setBusy(label);
    try {
      const r = await fn();
      if (okMsg) toast(okMsg);
      onChanged();
      return r;
    } catch (e: unknown) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy('');
    }
  };

  const snapshotNow = () =>
    action(
      'snap',
      () => api(`/sandboxes/${sb.id}/snapshots`, jsonInit('POST', { name: `${sb.name}-${new Date().toISOString().slice(5, 16).replace(/[:T]/g, '')}` })),
      '快照已创建',
    );

  const pauseOrResume = () =>
    running
      ? action('power', () => api(`/sandboxes/${sb.id}/pause`, { method: 'POST' }), '已暂停')
      : action('power', () => api(`/sandboxes/${sb.id}/resume`, { method: 'POST' }), '已恢复运行');

  const patchSandbox = (body: Record<string, unknown>, msg: string) =>
    action('patch', () => api(`/sandboxes/${sb.id}`, jsonInit('PATCH', body)), msg);

  const handoff = async (to: 'human' | 'agent') => {
    if (!running) return;
    try {
      const st = await api<DesktopStatus>(`/sandboxes/${sb.id}/desktop/handoff`, jsonInit('POST', { to }));
      setDesktop(st);
      lastInputRef.current = to === 'human' ? Date.now() : null;
      setNow(Date.now());
      onChanged();
    } catch (e: unknown) {
      toast(errMsg(e), 'err');
    }
  };

  const sendActivity = useCallback(() => {
    if (desktop?.controller !== 'human') return;
    const t = Date.now();
    lastInputRef.current = t;
    if (t - lastSentRef.current < 2000) return;
    lastSentRef.current = t;
    void fetch(`/api/sandboxes/${sb.id}/desktop/activity`, { method: 'POST' }).catch(() => {});
  }, [sb.id, desktop?.controller]);

  const setupDesktop = async () => {
    setBusy('setup');
    setSetupOut('正在沙箱内安装 / 启动 x11vnc + noVNC（可能需要 1~3 分钟）…');
    setLogOpen(true);
    try {
      const r = await api<{ stdout: string; stderr: string; exitCode: number }>(
        `/sandboxes/${sb.id}/desktop/setup`,
        jsonInit('POST', { port: Number(desktopPort) || undefined }),
      );
      const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || '(no output)';
      setSetupOut(`${out}\n\nexit code: ${r.exitCode}`);
      toast(r.exitCode === 0 ? '桌面环境已就绪' : `准备桌面失败（exit ${r.exitCode}）`, r.exitCode === 0 ? 'ok' : 'err');
      await loadDesktop();
    } catch (e: unknown) {
      setSetupOut('✗ ' + errMsg(e));
      toast(errMsg(e), 'err');
    } finally {
      setBusy('');
    }
  };

  const fullscreen = () => {
    const el = viewportRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  const loadLogs = async (opts?: { tail?: boolean }) => {
    setLogsOpen(true);
    try {
      const q = new URLSearchParams({ limit: '200' });
      if (opts?.tail) q.set('tail', 'true');
      setLogs(await api<SandboxLogsResult>(`/sandboxes/${sb.id}/logs?${q}`));
    } catch (e: unknown) {
      toast(errMsg(e), 'err');
    }
  };

  const loadVolumes = useCallback(async () => {
    try {
      setVolumes(await api<VolumeItem[]>('/volumes'));
    } catch {
      /* volumes may be unavailable in mock mode */
    }
  }, []);

  useEffect(() => {
    if (tab === 'integrations') void loadVolumes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      const box = splitRef.current?.getBoundingClientRect();
      if (!box) return;
      const pct = ((ev.clientX - box.left) / box.width) * 100;
      setSplit(Math.min(72, Math.max(22, pct)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const cliCmd = `cubeade ssh ${sb.name}`;
  const copyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast('复制失败', 'err');
    }
  };

  const isHuman = desktop?.controller === 'human';
  // noVNC loads in an iframe and opens its own WebSocket — both are /p/ proxied
  // requests that need the API key, so append it as ?key= like the terminal does.
  const url = useMemo(() => {
    const base = desktop?.url || '';
    if (!base || !base.includes('/p/')) return base;
    const k = getStoredKey();
    if (!k) return base;
    return base + (base.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(k);
  }, [desktop?.url]);
  const procs = desktop?.agentProcesses ?? [];
  const idleSeconds = desktop?.takeoverIdleSeconds ?? sb.takeoverIdleSeconds ?? 60;
  let remaining = 0;
  if (isHuman) {
    const base = lastInputRef.current ?? (desktop?.lastHumanInputAt ? new Date(desktop.lastHumanInputAt).getTime() : 0);
    remaining = base ? Math.max(0, Math.ceil(idleSeconds - (now - base) / 1000)) : desktop?.idleRemainingSeconds ?? idleSeconds;
  }

  const openSheetTab = (t: TabId) => {
    setTab(t);
    if (t === 'computer') setTermCollapsed(false);
  };

  return (
    <div className="workspace">
      <div className="ws-rail">
        <button className="ws-rail-btn" title="All sandboxes" onClick={props.onBack}>
          <IconGrid size={16} />
        </button>
        <div className="ws-rail-sep" />
        <button className={`ws-rail-btn ${!termCollapsed ? 'active' : ''}`} title="Toggle terminal" onClick={() => setTermCollapsed((v) => !v)}>
          <IconTerminal size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'computer' ? 'active' : ''}`} title="Computer" onClick={() => openSheetTab('computer')}>
          <IconDesktop size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'filesystem' ? 'active' : ''}`} title="Filesystem" onClick={() => openSheetTab('filesystem')}>
          <IconFolder size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'metrics' ? 'active' : ''}`} title="Metrics" onClick={() => openSheetTab('metrics')}>
          <IconActivity size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'ports' ? 'active' : ''}`} title="Ports" onClick={() => openSheetTab('ports')}>
          <IconNetwork size={16} />
        </button>
        <div className="ws-rail-sep" />
        <button className={`ws-rail-btn ${tab === 'settings' ? 'active' : ''}`} title="Sandbox connection settings" onClick={() => openSheetTab('settings')}>
          <IconGear size={16} />
        </button>
      </div>

      <div className="ws-main">
        <header className="ws-topbar drag-region">
          <div className="ws-title">
            <span>{sb.name}</span>
            <span className={`dot ${sb.state}`} />
            <span className="ws-state">{sb.state === 'running' ? 'Running' : sb.state === 'paused' ? 'Paused' : sb.state}</span>
          </div>
          <div className="ws-top-actions">
            <button className="ws-save-btn" onClick={() => void snapshotNow()} disabled={!running || busy === 'snap'}>
              {busy === 'snap' ? 'Saving…' : 'Save snapshot'}
            </button>
            <button className="ws-close-btn" onClick={props.onBack} title="Back to sandboxes">
              <IconX size={17} />
            </button>
          </div>
        </header>

        <div className="ws-split" ref={splitRef}>
          {!termCollapsed && (
            <>
              <section className="ws-terminal" style={{ width: `${split}%` }}>
                <div className="ws-pane-head">
                  <span className="ws-pane-title">
                    <IconTerminal size={13} />
                    TERMINAL
                  </span>
                  <span className="ws-pane-actions">
                    <button className="ws-mini-icon" title="Reconnect terminal" onClick={() => setReconnectSignal((n) => n + 1)} disabled={!running}>
                      <IconRefresh size={13} />
                    </button>
                    <button className="ws-mini-icon" title="Collapse terminal" onClick={() => setTermCollapsed(true)}>
                      «
                    </button>
                  </span>
                </div>
                <div className="ws-terminal-body">
                  <TerminalSheet
                    sandbox={sb}
                    agents={props.agents}
                    initialAgent={props.initialAgent || 'shell'}
                    compact
                    reconnectSignal={reconnectSignal}
                    onResume={() => void pauseOrResume()}
                  />
                </div>
              </section>
              <div className="ws-divider" onPointerDown={startResize} title="Drag to resize" />
            </>
          )}

          <section className="ws-right">
            <nav className="ws-tabs">
              {TABS.map((t) => (
                <button key={t.id} className={`ws-tab ${tab === t.id ? 'active' : ''}`} onClick={() => openSheetTab(t.id)}>
                  {t.label}
                </button>
              ))}
              <span className="spacer" />
              {termCollapsed && (
                <button className="ws-mini-icon" title="Show terminal" onClick={() => setTermCollapsed(false)}>
                  »
                </button>
              )}
            </nav>

            <div className="ws-tab-body">
              {tab === 'computer' && (
                <div className="computer-pane">
                  <div className="computer-bar">
                    <span className={`computer-status ${isHuman ? 'human' : ''}`}>
                      <span className={`dot ${isHuman ? 'paused' : 'running'}`} />
                      {isHuman ? `接管中 · ${remaining}s` : running ? 'Idle' : 'Stopped'}
                    </span>
                    <span className="spacer" />
                    {isHuman ? (
                      <button className="computer-cta secondary" onClick={() => void handoff('agent')} disabled={busy === 'agent'}>
                        交还给 Agent
                      </button>
                    ) : (
                      <button className="computer-cta" onClick={() => void handoff('human')} disabled={!running || busy === 'human'}>
                        Take control
                      </button>
                    )}
                    <button className="ws-mini-icon" title="Fullscreen desktop" onClick={fullscreen}>
                      <IconExternal size={13} />
                    </button>
                  </div>

                  <div
                    className={`computer-viewport ${isHuman ? 'interactive' : ''}`}
                    ref={viewportRef}
                    onPointerMove={sendActivity}
                    onPointerDown={sendActivity}
                    onKeyDown={sendActivity}
                    onWheel={sendActivity}
                  >
                    {running && url ? (
                      <>
                        <iframe
                          key={`${url}-${frameKey}`}
                          src={url}
                          className="desktop-frame"
                          allow="clipboard-read; clipboard-write"
                          title="沙箱桌面"
                        />
                        {!isHuman && (
                          <div className="computer-takeover-layer" onClick={() => void handoff('human')} title="Click the desktop to take control">
                            <span className="computer-takeover-badge">Click the desktop to take control</span>
                          </div>
                        )}
                        {frameErr && (
                          <div className="term-overlay">
                            <div className="term-overlay-card">
                              <div className="term-overlay-title err">桌面暂时连不上</div>
                              <p>桌面进程仍在沙箱内运行，可重连或重新准备桌面环境。</p>
                              <div className="row" style={{ justifyContent: 'center' }}>
                                <button className="btn small" onClick={() => setFrameKey((k) => k + 1)}>重新连接</button>
                                <button className="btn small primary" onClick={() => void setupDesktop()} disabled={!!busy}>
                                  {busy === 'setup' ? '准备中…' : '准备桌面环境'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="term-overlay" style={{ position: 'static' }}>
                        <div className="term-overlay-card">
                          <div className="term-overlay-title">桌面未运行</div>
                          <p>{running ? '点下方「准备桌面环境」在沙箱内启动 Xvfb + noVNC。' : '恢复沙箱后即可查看桌面。'}</p>
                          {running && (
                            <button className="btn small primary" onClick={() => void setupDesktop()} disabled={!!busy}>
                              {busy === 'setup' ? '准备中…' : '准备桌面环境'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="computer-osbar">
                    <span>{isHuman ? 'user' : 'agent'} · {desktop?.host || `port-${desktopPort}`}</span>
                    <span className="spacer" />
                    <span className="mono">:{desktop?.desktopPort || desktopPort}</span>
                  </div>

                  <div className="computer-activity">
                    <button className="computer-log-toggle" onClick={() => setLogOpen((v) => !v)}>
                      {procs.length === 0 ? 'No agent activity yet' : `${procs.length} agent process${procs.length > 1 ? 'es' : ''}`}
                    </button>
                    <span className="spacer" />
                    <button className="computer-log-toggle" onClick={() => setLogOpen((v) => !v)}>Log</button>
                    <button className="computer-log-toggle" onClick={() => void loadLogs({ tail: true })}>Events</button>
                  </div>
                  {logOpen && (
                    <div className="computer-log">
                      {procs.length === 0 && !setupOut ? 'No agent activity yet.' : (
                        <>
                          {procs.map((p) => <div key={p.pid} className="mono">[{p.pid}] {p.command}</div>)}
                          {setupOut && <pre className="setup-output">{setupOut}</pre>}
                        </>
                      )}
                      <div className="row" style={{ marginTop: 8 }}>
                        <button className="btn small" onClick={() => void setupDesktop()} disabled={!!busy || !running}>
                          {busy === 'setup' ? '准备中…' : '准备桌面环境'}
                        </button>
                      </div>
                    </div>
                  )}
                  {logsOpen && logs && (
                    <div className="computer-log">
                      <div className="row" style={{ marginBottom: 6 }}>
                        <span className="cell-title">CubeShim Events</span>
                        <span className="spacer" />
                        <button className="btn small" onClick={() => void loadLogs({ tail: true })}>Refresh</button>
                        <button className="btn small" onClick={() => setLogsOpen(false)}>✕</button>
                      </div>
                      {logs.logs.length === 0 ? '暂无事件（沙箱暂停时无 shim 事件）。' : (
                        <pre className="gv-log">{logs.logs.map((e, i) => `${e.timestamp || ''} [${e.level || 'info'}] ${e.message ?? e.line ?? ''}`).join('\n')}</pre>
                      )}
                    </div>
                  )}
                  <div className="computer-hint">
                    Click the desktop to take control; it goes back to the agent after {idleSeconds === 60 ? 'a minute' : `${idleSeconds} seconds`} idle.
                  </div>
                </div>
              )}

              {tab === 'details' && (
                <div className="ws-page">
                  <div className="ws-section">Power</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Status</span><span className="cell-value"><span className={`dot ${sb.state}`} />{running ? 'Running' : sb.state}</span></div>
                    <div className="cell"><span className="cell-label">Size</span><span className="cell-value">{sb.vcpus || 2} vCPU / {sb.memMiB ? `${(sb.memMiB / 1024).toFixed(sb.memMiB % 1024 === 0 ? 0 : 1)} GB` : '2 GB'}</span></div>
                    <div className="cell"><span className="cell-label">Created</span><span className="cell-value">{ago(sb.createdAt)}</span></div>
                    <div className="cell"><span className="cell-label">Auto sleep</span>
                      <select className="cell-select" value={autoSleep} onChange={(e) => {
                        const m = Number(e.target.value);
                        setAutoSleep(m);
                        void patchSandbox({ autoSuspendMinutes: m }, m === 0 ? '已关闭自动休眠' : `已设置空闲 ${m < 60 ? `${m} 分钟` : `${m / 60} 小时`}后休眠`);
                      }}>
                        {AUTO_SLEEP_OPTIONS.map((m) => <option key={m} value={m}>{m === 0 ? 'Never' : m < 60 ? `After ${m} min` : `After ${m / 60} h`}</option>)}
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">Power</span>
                      <button className="btn small" onClick={pauseOrResume} disabled={busy === 'power'}>
                        {running ? <><IconPause size={13} /> Pause</> : <><IconPlay size={13} /> Resume</>}
                      </button>
                    </div>
                  </div>

                  <div className="ws-section">CLI</div>
                  <div className="cli-box">
                    <span>{cliCmd}</span>
                    <button className="icon-btn" onClick={() => void copyCli()} title="Copy command">{copied ? <IconCheck /> : <IconCopy />}</button>
                    <button className="icon-btn" title="Copy Agent prompt" onClick={async () => {
                      try {
                        const r = await api<{ prompt: string }>(`/sandboxes/${sb.id}/agent-prompt`);
                        await navigator.clipboard.writeText(r.prompt);
                        toast('已复制 Agent 接入提示词');
                      } catch (e: unknown) { toast(errMsg(e), 'err'); }
                    }}><IconCli size={16} /></button>
                    <button className="icon-btn" title="Open in local Terminal" onClick={() => void action('open', () => api(`/sandboxes/${sb.id}/open-terminal`, jsonInit('POST', {})), '已在本机终端打开')}>
                      <IconTerminal size={17} />
                    </button>
                  </div>

                  <div className="ws-section">Snapshots</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Save current state</span>
                      <button className="btn small" onClick={() => void snapshotNow()} disabled={!running || busy === 'snap'}>
                        {busy === 'snap' ? 'Saving…' : 'Save snapshot'}
                      </button>
                    </div>
                  </div>
                  <Snapshots sandbox={sb} toast={toast} onChanged={onChanged} />
                </div>
              )}

              {tab === 'integrations' && (
                <div className="ws-page">
                  <div className="ws-section">Agent 接入提示词（{sb.name}）</div>
                  <div className="banner">把下面的提示词复制给本地 Agent，它即可通过命令行或 HTTP API 直接操作这个沙箱。</div>
                  <div className="card">
                    <div className="cell">
                      <span className="cell-label"><IconCli size={16} /><span className="cell-title"><span>Copy Agent prompt</span><span className="sub">包含沙箱信息、exec / ssh / sync 命令、HTTP API 与端口</span></span></span>
                      <button className="btn small primary" onClick={async () => {
                        try {
                          const r = await api<{ prompt: string }>(`/sandboxes/${sb.id}/agent-prompt`);
                          await navigator.clipboard.writeText(r.prompt);
                          setCopied(true);
                          toast('已复制 ' + sb.name + ' 的 Agent 接入提示词');
                          setTimeout(() => setCopied(false), 1500);
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                      }}>{copied ? <IconCheck size={13} /> : <IconCopy size={13} />}{copied ? '已复制' : '复制提示词'}</button>
                    </div>
                    <div className="cell">
                      <span className="cell-label"><IconTerminal size={16} /><span className="cell-title"><span>Open in local Terminal</span><span className="sub">在本机终端直接进入这个沙箱</span></span></span>
                      <button className="btn small" onClick={() => void action('open', () => api(`/sandboxes/${sb.id}/open-terminal`, jsonInit('POST', {})), '已在本机终端打开')}>打开</button>
                    </div>
                  </div>

                  <div className="ws-section">Sync local directory</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">本地目录</span>
                      <input className="cell-input" style={{ width: 240 }} value={syncLocal} onChange={(e) => setSyncLocal(e.target.value)} placeholder="/Users/me/project" />
                    </div>
                    <div className="cell"><span className="cell-label">沙箱目录</span>
                      <input className="cell-input" style={{ width: 240 }} value={syncRemote} onChange={(e) => setSyncRemote(e.target.value)} />
                    </div>
                    <div className="cell">
                      <div className="row">
                        <button className={`btn small ${syncMode === 'push' ? 'primary' : ''}`} onClick={() => setSyncMode('push')}>Push 本地→沙箱</button>
                        <button className={`btn small ${syncMode === 'pull' ? 'primary' : ''}`} onClick={() => setSyncMode('pull')}>Pull 沙箱→本地</button>
                      </div>
                      <button className="btn small" disabled={busy === 'sync' || !syncLocal.trim()} onClick={async () => {
                        setBusy('sync');
                        try {
                          const r = await api<{ files?: number; bytes?: number }>(`/sandboxes/${sb.id}/sync/${syncMode}`, jsonInit('POST', { localDir: syncLocal.trim(), remoteDir: syncRemote.trim() || '/workspace' }));
                          toast(`${syncMode === 'push' ? '已推送' : '已拉取'} ${r.files ?? 0} 个文件 (${((r.bytes ?? 0) / 1024).toFixed(1)} KB)`);
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                        finally { setBusy(''); }
                      }}>{busy === 'sync' ? '传输中…' : '开始同步'}</button>
                    </div>
                  </div>

                  <div className="ws-section">Persistent volumes</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Volume ID</span>
                      <select className="cell-select" value={volId} onChange={(e) => setVolId(e.target.value)}>
                        <option value="">（选择已有卷）</option>
                        {volumes.map((v) => <option key={v.volumeId} value={v.volumeId}>{v.name ? `${v.name} · ` : ''}{v.volumeId}</option>)}
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">Mount path</span>
                      <input className="cell-input" style={{ width: 180 }} value={volPath} onChange={(e) => setVolPath(e.target.value)} placeholder="/data" />
                    </div>
                    <div className="cell">
                      <label className="check-row"><input type="checkbox" checked={volReadOnly} onChange={(e) => setVolReadOnly(e.target.checked)} /> Read-only</label>
                      <span className="spacer" />
                      <button className="btn small primary" disabled={!volId.trim() || !volPath.startsWith('/') || busy === 'vol'} onClick={() => void action('vol', () => api(`/sandboxes/${sb.id}/volumes/attach`, jsonInit('POST', { volumeId: volId, path: volPath, readOnly: volReadOnly })), '已挂载持久卷')}>
                        {busy === 'vol' ? '挂载中…' : '挂载到沙箱'}
                      </button>
                    </div>
                  </div>

                  <div className="ws-section">Connected ADE</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="shell" /><span className="cell-title"><span>Terminal</span><span className="sub">bash · claude · codex</span></span></span>
                      <button className="btn small" onClick={() => setTermCollapsed(false)}>Focus</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="claude" /><span className="cell-title"><span>Claude Code</span><span className="sub">Anthropic · runs in sandbox</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast('在左侧终端选择 Claude Code 后运行 claude login'); }}>Sign in</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="codex" /><span className="cell-title"><span>Codex</span><span className="sub">OpenAI · runs in sandbox</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast('在左侧终端选择 Codex 后运行 codex login'); }}>Sign in</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="github" /><span className="cell-title"><span>GitHub</span><span className="sub">For git clone and push</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast('在左侧终端运行 gh auth login'); }}>Sign in</button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'settings' && (
                <div className="ws-page">
                  <div className="ws-section">Desktop & handoff</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Desktop port</span>
                      <input className="cell-input" value={desktopPort} onChange={(e) => { portTouched.current = true; setDesktopPort(e.target.value); }}
                        onBlur={() => desktopPort !== String(sb.desktopPort || 6080) && void patchSandbox({ desktopPort: Number(desktopPort) }, `桌面端口已设为 ${desktopPort}`)} />
                    </div>
                    <div className="cell"><span className="cell-label">Takeover idle (s)</span>
                      <input className="cell-input" value={idleSec} onChange={(e) => setIdleSec(e.target.value)}
                        onBlur={() => idleSec !== String(sb.takeoverIdleSeconds || 60) && void patchSandbox({ takeoverIdleSeconds: Number(idleSec) }, '已保存自动交还时间')} />
                    </div>
                    <div className="cell"><span className="cell-label">Agent match</span>
                      <input className="cell-input" style={{ width: 210 }} value={patterns} onChange={(e) => setPatterns(e.target.value)}
                        onBlur={() => patterns !== (sb.agentPatterns || 'claude|codex|opencode|playwright') && void patchSandbox({ agentPatterns: patterns }, '已保存 Agent 匹配规则')} />
                    </div>
                  </div>
                  <div className="ws-section">Network & server timeout</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Public URL access</span>
                      <select className="cell-select" value={netPublic ? 'public' : 'private'} onChange={async (e) => {
                        const v = e.target.value === 'public';
                        setNetPublic(v);
                        await action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowPublicTraffic: v })), v ? '已开放免令牌访问' : '已启用 traffic token 保护');
                      }}>
                        <option value="public">Public（免令牌）</option>
                        <option value="private">Private（需 traffic token）</option>
                      </select>
                    </div>
                    {sb.trafficAccessToken && (
                      <div className="cell" style={{ flexWrap: 'wrap' }}>
                        <span className="cell-label">Traffic token</span>
                        <span className="cell-value">
                          <code className="gv-code">{sb.trafficAccessToken}</code>
                          <button className="icon-btn" title="Copy token" onClick={async () => {
                            await navigator.clipboard.writeText(sb.trafficAccessToken!);
                            toast('已复制 traffic token');
                          }}><IconCopy size={14} /></button>
                        </span>
                      </div>
                    )}
                    <div className="cell"><span className="cell-label">Outbound internet</span>
                      <select className="cell-select" value={netInternet ? 'on' : 'off'} onChange={async (e) => {
                        const v = e.target.value === 'on';
                        setNetInternet(v);
                        await action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowInternetAccess: v })), v ? '已允许公网出站' : '已禁止公网出站');
                      }}>
                        <option value="on">允许</option>
                        <option value="off">仅白名单</option>
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">allowOut</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 200 }} value={netAllowOut} onChange={(e) => setNetAllowOut(e.target.value)} placeholder="IP / CIDR / 域名" />
                        <button className="btn small" onClick={() => void action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowOut: netAllowOut.split(',').map((s) => s.trim()).filter(Boolean) })), '已更新出站白名单')}>应用</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">denyOut</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 200 }} value={netDenyOut} onChange={(e) => setNetDenyOut(e.target.value)} placeholder="0.0.0.0/0" />
                        <button className="btn small" onClick={() => void action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { denyOut: netDenyOut.split(',').map((s) => s.trim()).filter(Boolean) })), '已更新出站黑名单')}>应用</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">Server idle timeout (s)</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 100 }} value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} placeholder="-1 永不超时" />
                        <button className="btn small" disabled={!timeoutSec.trim()} onClick={() => void action('timeout', () => api(`/sandboxes/${sb.id}/timeout`, jsonInit('POST', { seconds: Number(timeoutSec) })), '已设置服务端超时')}>设置</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">CubeShim events</span>
                      <button className="btn small" onClick={() => void loadLogs({ tail: true })}>查看日志</button>
                    </div>
                    <div className="cell"><span className="cell-label">Exposed port endpoint</span>
                      <button className="btn small" onClick={async () => {
                        const p = prompt('查询模板声明端口的节点直连端点（需集群开启 CUBE_API_ALLOW_GET_HOST_PORT）', '49983');
                        if (!p) return;
                        try {
                          const r = await api<{ endpoint: string }>(`/sandboxes/${sb.id}/exposed-port?port=${Number(p)}`);
                          toast('端点：' + r.endpoint);
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                      }}>查询</button>
                    </div>
                  </div>
                  <div className="ws-section">Connection</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">Open in browser</span>
                      <a className="btn small" href={`/?sandbox=${sb.id}`} target="_blank" rel="noreferrer"><IconExternal size={13} /> Open</a>
                    </div>
                    <div className="cell"><span className="cell-label">Template</span><span className="cell-value mono">{sb.template || 'default'}</span></div>
                  </div>
                  <div className="delete-row">
                    <button className="delete-link" disabled={busy === 'kill'} onClick={() => {
                      if (!confirm(`Delete sandbox “${sb.name}”? Everything inside will be lost.`)) return;
                      void action('kill', () => api(`/sandboxes/${sb.id}`, { method: 'DELETE' }), '沙箱已删除').then(() => props.onBack());
                    }}>{busy === 'kill' ? 'Deleting…' : 'Delete sandbox'}</button>
                  </div>
                </div>
              )}

              {tab === 'metrics' && <div className="ws-page"><Metrics sandbox={sb} toast={toast} /></div>}
              {tab === 'ports' && <div className="ws-page"><Ports sandbox={sb} toast={toast} onChanged={onChanged} /></div>}
              {tab === 'filesystem' && <div className="ws-page"><Files sandbox={sb} toast={toast} /></div>}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
