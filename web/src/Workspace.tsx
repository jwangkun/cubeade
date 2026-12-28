import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, jsonInit, getStoredKey, type AgentItem, type Sandbox, type SandboxLogsResult, type VolumeItem } from './api';
import type { ToastFn } from './App';
import { useI18n } from './i18n';
import { uiConfirm, uiPrompt } from './dialog';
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

const TABS: { id: TabId; zh: string; en: string }[] = [
  { id: 'computer', zh: '电脑', en: 'Computer' },
  { id: 'details', zh: '详情', en: 'Details' },
  { id: 'metrics', zh: '监控', en: 'Metrics' },
  { id: 'ports', zh: '端口', en: 'Ports' },
  { id: 'filesystem', zh: '文件', en: 'Filesystem' },
  { id: 'integrations', zh: '智能', en: 'Intelligence' },
  { id: 'settings', zh: '设置', en: 'Settings' },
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
  const { t, agoText } = useI18n();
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
    const tm = window.setInterval(() => void loadDesktop(), 3000);
    return () => window.clearInterval(tm);
  }, [loadDesktop]);

  useEffect(() => {
    if (desktop?.controller !== 'human') return;
    const tm = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tm);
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
    const tm = window.setInterval(() => setFrameKey((k) => k + 1), 8000);
    return () => window.clearInterval(tm);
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
      t('快照已创建', 'Snapshot created'),
    );

  const pauseOrResume = () =>
    running
      ? action('power', () => api(`/sandboxes/${sb.id}/pause`, { method: 'POST' }), t('已暂停', 'Paused'))
      : action('power', () => api(`/sandboxes/${sb.id}/resume`, { method: 'POST' }), t('已恢复运行', 'Resumed'));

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
    const tm = Date.now();
    lastInputRef.current = tm;
    if (tm - lastSentRef.current < 2000) return;
    lastSentRef.current = tm;
    void fetch(`/api/sandboxes/${sb.id}/desktop/activity`, { method: 'POST' }).catch(() => {});
  }, [sb.id, desktop?.controller]);

  const setupDesktop = async () => {
    setBusy('setup');
    setSetupOut(t('正在沙箱内安装 / 启动 x11vnc + noVNC（可能需要 1~3 分钟）…', 'Installing / starting x11vnc + noVNC inside the sandbox (may take 1–3 minutes)…'));
    setLogOpen(true);
    try {
      const r = await api<{ stdout: string; stderr: string; exitCode: number }>(
        `/sandboxes/${sb.id}/desktop/setup`,
        jsonInit('POST', { port: Number(desktopPort) || undefined }),
      );
      const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || t('（无输出）', '(no output)');
      setSetupOut(`${out}\n\n${t('退出码', 'exit code')}: ${r.exitCode}`);
      toast(r.exitCode === 0 ? t('桌面环境已就绪', 'Desktop environment is ready') : t(`准备桌面失败（exit ${r.exitCode}）`, `Desktop setup failed (exit ${r.exitCode})`), r.exitCode === 0 ? 'ok' : 'err');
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
      toast(t('复制失败', 'Copy failed'), 'err');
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

  const openSheetTab = (tid: TabId) => {
    setTab(tid);
    if (tid === 'computer') setTermCollapsed(false);
  };

  const stateLabel = sb.state === 'running' ? t('运行中', 'Running') : sb.state === 'paused' ? t('已暂停', 'Paused') : sb.state === 'creating' ? t('创建中…', 'Creating…') : sb.state === 'stopped' ? t('已停止', 'Stopped') : sb.state === 'error' ? t('异常', 'Error') : sb.state;

  return (
    <div className="workspace">
      <div className="ws-rail">
        <button className="ws-rail-btn" title={t('全部沙箱', 'All sandboxes')} onClick={props.onBack}>
          <IconGrid size={16} />
        </button>
        <div className="ws-rail-sep" />
        <button className={`ws-rail-btn ${!termCollapsed ? 'active' : ''}`} title={t('显示 / 隐藏终端', 'Toggle terminal')} onClick={() => setTermCollapsed((v) => !v)}>
          <IconTerminal size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'computer' ? 'active' : ''}`} title={t('电脑', 'Computer')} onClick={() => openSheetTab('computer')}>
          <IconDesktop size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'filesystem' ? 'active' : ''}`} title={t('文件', 'Filesystem')} onClick={() => openSheetTab('filesystem')}>
          <IconFolder size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'metrics' ? 'active' : ''}`} title={t('监控', 'Metrics')} onClick={() => openSheetTab('metrics')}>
          <IconActivity size={16} />
        </button>
        <button className={`ws-rail-btn ${tab === 'ports' ? 'active' : ''}`} title={t('端口', 'Ports')} onClick={() => openSheetTab('ports')}>
          <IconNetwork size={16} />
        </button>
        <div className="ws-rail-sep" />
        <button className={`ws-rail-btn ${tab === 'settings' ? 'active' : ''}`} title={t('沙箱连接设置', 'Sandbox connection settings')} onClick={() => openSheetTab('settings')}>
          <IconGear size={16} />
        </button>
      </div>

      <div className="ws-main">
        <header className="ws-topbar drag-region">
          <div className="ws-title">
            <span>{sb.name}</span>
            <span className={`dot ${sb.state}`} />
            <span className="ws-state">{stateLabel}</span>
          </div>
          <div className="ws-top-actions">
            <button className="ws-save-btn" onClick={() => void snapshotNow()} disabled={!running || busy === 'snap'}>
              {busy === 'snap' ? t('保存中…', 'Saving…') : t('保存快照', 'Save snapshot')}
            </button>
            <button className="ws-close-btn" onClick={props.onBack} title={t('返回沙箱列表', 'Back to sandboxes')}>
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
                    {t('终端', 'TERMINAL')}
                  </span>
                  <span className="ws-pane-actions">
                    <button className="ws-mini-icon" title={t('重连终端', 'Reconnect terminal')} onClick={() => setReconnectSignal((n) => n + 1)} disabled={!running}>
                      <IconRefresh size={13} />
                    </button>
                    <button className="ws-mini-icon" title={t('收起终端', 'Collapse terminal')} onClick={() => setTermCollapsed(true)}>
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
              <div className="ws-divider" onPointerDown={startResize} title={t('拖动调整宽度', 'Drag to resize')} />
            </>
          )}

          <section className="ws-right">
            <nav className="ws-tabs">
              {TABS.map((tb) => (
                <button key={tb.id} className={`ws-tab ${tab === tb.id ? 'active' : ''}`} onClick={() => openSheetTab(tb.id)}>
                  {t(tb.zh, tb.en)}
                </button>
              ))}
              <span className="spacer" />
              {termCollapsed && (
                <button className="ws-mini-icon" title={t('显示终端', 'Show terminal')} onClick={() => setTermCollapsed(false)}>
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
                      {isHuman ? t(`接管中 · ${remaining}s`, `In control · ${remaining}s`) : running ? t('空闲', 'Idle') : t('已停止', 'Stopped')}
                    </span>
                    <span className="spacer" />
                    {isHuman ? (
                      <button className="computer-cta secondary" onClick={() => void handoff('agent')} disabled={busy === 'agent'}>
                        {t('交还给 Agent', 'Hand back to Agent')}
                      </button>
                    ) : (
                      <button className="computer-cta" onClick={() => void handoff('human')} disabled={!running || busy === 'human'}>
                        {t('接管桌面', 'Take control')}
                      </button>
                    )}
                    <button className="ws-mini-icon" title={t('全屏桌面', 'Fullscreen desktop')} onClick={fullscreen}>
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
                          title={t('沙箱桌面', 'Sandbox desktop')}
                        />
                        {!isHuman && (
                          <div className="computer-takeover-layer" onClick={() => void handoff('human')} title={t('点击桌面接管控制', 'Click the desktop to take control')}>
                            <span className="computer-takeover-badge">{t('点击桌面接管控制', 'Click the desktop to take control')}</span>
                          </div>
                        )}
                        {frameErr && (
                          <div className="term-overlay">
                            <div className="term-overlay-card">
                              <div className="term-overlay-title err">{t('桌面暂时连不上', 'Desktop is temporarily unreachable')}</div>
                              <p>{t('桌面进程仍在沙箱内运行，可重连或重新准备桌面环境。', 'The desktop process is still running in the sandbox — reconnect or prepare the desktop environment again.')}</p>
                              <div className="row" style={{ justifyContent: 'center' }}>
                                <button className="btn small" onClick={() => setFrameKey((k) => k + 1)}>{t('重新连接', 'Reconnect')}</button>
                                <button className="btn small primary" onClick={() => void setupDesktop()} disabled={!!busy}>
                                  {busy === 'setup' ? t('准备中…', 'Preparing…') : t('准备桌面环境', 'Set up desktop')}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="term-overlay" style={{ position: 'static' }}>
                        <div className="term-overlay-card">
                          <div className="term-overlay-title">{t('桌面未运行', 'Desktop not running')}</div>
                          <p>{running ? t('点下方「准备桌面环境」在沙箱内启动 Xvfb + noVNC。', 'Click "Set up desktop" below to start Xvfb + noVNC inside the sandbox.') : t('恢复沙箱后即可查看桌面。', 'Resume the sandbox to view its desktop.')}</p>
                          {running && (
                            <button className="btn small primary" onClick={() => void setupDesktop()} disabled={!!busy}>
                              {busy === 'setup' ? t('准备中…', 'Preparing…') : t('准备桌面环境', 'Set up desktop')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="computer-osbar">
                    <span>{isHuman ? t('人工', 'user') : t('Agent', 'agent')} · {desktop?.host || `port-${desktopPort}`}</span>
                    <span className="spacer" />
                    <span className="mono">:{desktop?.desktopPort || desktopPort}</span>
                  </div>

                  <div className="computer-activity">
                    <button className="computer-log-toggle" onClick={() => setLogOpen((v) => !v)}>
                      {procs.length === 0 ? t('暂无 Agent 活动', 'No agent activity yet') : t(`${procs.length} 个 Agent 进程`, `${procs.length} agent process${procs.length > 1 ? 'es' : ''}`)}
                    </button>
                    <span className="spacer" />
                    <button className="computer-log-toggle" onClick={() => setLogOpen((v) => !v)}>{t('日志', 'Log')}</button>
                    <button className="computer-log-toggle" onClick={() => void loadLogs({ tail: true })}>{t('事件', 'Events')}</button>
                  </div>
                  {logOpen && (
                    <div className="computer-log">
                      {procs.length === 0 && !setupOut ? t('暂无 Agent 活动。', 'No agent activity yet.') : (
                        <>
                          {procs.map((p) => <div key={p.pid} className="mono">[{p.pid}] {p.command}</div>)}
                          {setupOut && <pre className="setup-output">{setupOut}</pre>}
                        </>
                      )}
                      <div className="row" style={{ marginTop: 8 }}>
                        <button className="btn small" onClick={() => void setupDesktop()} disabled={!!busy || !running}>
                          {busy === 'setup' ? t('准备中…', 'Preparing…') : t('准备桌面环境', 'Set up desktop')}
                        </button>
                      </div>
                    </div>
                  )}
                  {logsOpen && logs && (
                    <div className="computer-log">
                      <div className="row" style={{ marginBottom: 6 }}>
                        <span className="cell-title">{t('CubeShim 事件', 'CubeShim Events')}</span>
                        <span className="spacer" />
                        <button className="btn small" onClick={() => void loadLogs({ tail: true })}>{t('刷新', 'Refresh')}</button>
                        <button className="btn small" onClick={() => setLogsOpen(false)}>✕</button>
                      </div>
                      {logs.logs.length === 0 ? t('暂无事件（沙箱暂停时无 shim 事件）。', 'No events yet (no shim events while the sandbox is paused).') : (
                        <pre className="gv-log">{logs.logs.map((e, i) => `${e.timestamp || ''} [${e.level || 'info'}] ${e.message ?? e.line ?? ''}`).join('\n')}</pre>
                      )}
                    </div>
                  )}
                  <div className="computer-hint">
                    {t(
                      `点击桌面即可接管；空闲 ${idleSeconds === 60 ? '一分钟' : `${idleSeconds} 秒`}后自动交还给 Agent。`,
                      `Click the desktop to take control; it returns to the agent after ${idleSeconds === 60 ? 'a minute' : `${idleSeconds} seconds`} idle.`,
                    )}
                  </div>
                </div>
              )}

              {tab === 'details' && (
                <div className="ws-page">
                  <div className="ws-section">{t('电源', 'Power')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('状态', 'Status')}</span><span className="cell-value"><span className={`dot ${sb.state}`} />{stateLabel}</span></div>
                    <div className="cell"><span className="cell-label">{t('规格', 'Size')}</span><span className="cell-value">{sb.vcpus || 2} vCPU / {sb.memMiB ? `${(sb.memMiB / 1024).toFixed(sb.memMiB % 1024 === 0 ? 0 : 1)} GB` : '2 GB'}</span></div>
                    <div className="cell"><span className="cell-label">{t('创建时间', 'Created')}</span><span className="cell-value">{agoText(sb.createdAt)}</span></div>
                    <div className="cell"><span className="cell-label">{t('空闲自动休眠', 'Auto sleep')}</span>
                      <select className="cell-select" value={autoSleep} onChange={(e) => {
                        const m = Number(e.target.value);
                        setAutoSleep(m);
                        void patchSandbox({ autoSuspendMinutes: m }, m === 0 ? t('已关闭自动休眠', 'Auto sleep disabled') : t(`已设置空闲 ${m < 60 ? `${m} 分钟` : `${m / 60} 小时`}后休眠`, `Auto sleep set: after ${m < 60 ? `${m} min` : `${m / 60} h`}`));
                      }}>
                        {AUTO_SLEEP_OPTIONS.map((m) => <option key={m} value={m}>{m === 0 ? t('永不', 'Never') : m < 60 ? t(`${m} 分钟后`, `After ${m} min`) : t(`${m / 60} 小时后`, `After ${m / 60} h`)}</option>)}
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">{t('电源', 'Power')}</span>
                      <button className="btn small" onClick={pauseOrResume} disabled={busy === 'power'}>
                        {running ? <><IconPause size={13} /> {t('暂停', 'Pause')}</> : <><IconPlay size={13} /> {t('恢复', 'Resume')}</>}
                      </button>
                    </div>
                  </div>

                  <div className="ws-section">CLI</div>
                  <div className="cli-box">
                    <span>{cliCmd}</span>
                    <button className="icon-btn" onClick={() => void copyCli()} title={t('复制命令', 'Copy command')}>{copied ? <IconCheck /> : <IconCopy />}</button>
                    <button className="icon-btn" title={t('复制 Agent 接入提示词', 'Copy Agent prompt')} onClick={async () => {
                      try {
                        const r = await api<{ prompt: string }>(`/sandboxes/${sb.id}/agent-prompt`);
                        await navigator.clipboard.writeText(r.prompt);
                        toast(t('已复制 Agent 接入提示词', 'Agent prompt copied'));
                      } catch (e: unknown) { toast(errMsg(e), 'err'); }
                    }}><IconCli size={16} /></button>
                    <button className="icon-btn" title={t('在本机终端打开', 'Open in local Terminal')} onClick={() => void action('open', () => api(`/sandboxes/${sb.id}/open-terminal`, jsonInit('POST', {})), t('已在本机终端打开', 'Opened in local terminal'))}>
                      <IconTerminal size={17} />
                    </button>
                  </div>

                  <div className="ws-section">{t('快照', 'Snapshots')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('保存当前状态', 'Save current state')}</span>
                      <button className="btn small" onClick={() => void snapshotNow()} disabled={!running || busy === 'snap'}>
                        {busy === 'snap' ? t('保存中…', 'Saving…') : t('保存快照', 'Save snapshot')}
                      </button>
                    </div>
                  </div>
                  <Snapshots sandbox={sb} toast={toast} onChanged={onChanged} />
                </div>
              )}

              {tab === 'integrations' && (
                <div className="ws-page">
                  <div className="ws-section">{t(`Agent 接入提示词（${sb.name}）`, `Agent prompt (${sb.name})`)}</div>
                  <div className="banner">{t('把下面的提示词复制给本地 Agent，它即可通过命令行或 HTTP API 直接操作这个沙箱。', 'Copy the prompt below to your local agent — it can then operate this sandbox via the CLI or HTTP API.')}</div>
                  <div className="card">
                    <div className="cell">
                      <span className="cell-label"><IconCli size={16} /><span className="cell-title"><span>{t('复制 Agent 接入提示词', 'Copy Agent prompt')}</span><span className="sub">{t('包含沙箱信息、exec / ssh / sync 命令、HTTP API 与端口', 'Includes sandbox info, exec / ssh / sync commands, HTTP API and ports')}</span></span></span>
                      <button className="btn small primary" onClick={async () => {
                        try {
                          const r = await api<{ prompt: string }>(`/sandboxes/${sb.id}/agent-prompt`);
                          await navigator.clipboard.writeText(r.prompt);
                          setCopied(true);
                          toast(t('已复制 ' + sb.name + ' 的 Agent 接入提示词', `Copied the Agent prompt for ${sb.name}`));
                          setTimeout(() => setCopied(false), 1500);
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                      }}>{copied ? <IconCheck size={13} /> : <IconCopy size={13} />}{copied ? t('已复制', 'Copied') : t('复制提示词', 'Copy prompt')}</button>
                    </div>
                    <div className="cell">
                      <span className="cell-label"><IconTerminal size={16} /><span className="cell-title"><span>{t('在本机终端打开', 'Open in local Terminal')}</span><span className="sub">{t('在本机终端直接进入这个沙箱', 'Enter this sandbox directly from your local terminal')}</span></span></span>
                      <button className="btn small" onClick={() => void action('open', () => api(`/sandboxes/${sb.id}/open-terminal`, jsonInit('POST', {})), t('已在本机终端打开', 'Opened in local terminal'))}>{t('打开', 'Open')}</button>
                    </div>
                  </div>

                  <div className="ws-section">{t('同步本地目录', 'Sync local directory')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('本地目录', 'Local directory')}</span>
                      <input className="cell-input" style={{ width: 240 }} value={syncLocal} onChange={(e) => setSyncLocal(e.target.value)} placeholder="/Users/me/project" />
                    </div>
                    <div className="cell"><span className="cell-label">{t('沙箱目录', 'Sandbox directory')}</span>
                      <input className="cell-input" style={{ width: 240 }} value={syncRemote} onChange={(e) => setSyncRemote(e.target.value)} />
                    </div>
                    <div className="cell">
                      <div className="row">
                        <button className={`btn small ${syncMode === 'push' ? 'primary' : ''}`} onClick={() => setSyncMode('push')}>{t('推送 本地→沙箱', 'Push local → sandbox')}</button>
                        <button className={`btn small ${syncMode === 'pull' ? 'primary' : ''}`} onClick={() => setSyncMode('pull')}>{t('拉取 沙箱→本地', 'Pull sandbox → local')}</button>
                      </div>
                      <button className="btn small" disabled={busy === 'sync' || !syncLocal.trim()} onClick={async () => {
                        setBusy('sync');
                        try {
                          const r = await api<{ files?: number; bytes?: number }>(`/sandboxes/${sb.id}/sync/${syncMode}`, jsonInit('POST', { localDir: syncLocal.trim(), remoteDir: syncRemote.trim() || '/workspace' }));
                          toast(t(`${syncMode === 'push' ? '已推送' : '已拉取'} ${r.files ?? 0} 个文件 (${((r.bytes ?? 0) / 1024).toFixed(1)} KB)`, `${syncMode === 'push' ? 'Pushed' : 'Pulled'} ${r.files ?? 0} files (${((r.bytes ?? 0) / 1024).toFixed(1)} KB)`));
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                        finally { setBusy(''); }
                      }}>{busy === 'sync' ? t('传输中…', 'Transferring…') : t('开始同步', 'Start sync')}</button>
                    </div>
                  </div>

                  <div className="ws-section">{t('持久卷', 'Persistent volumes')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('卷 ID', 'Volume ID')}</span>
                      <select className="cell-select" value={volId} onChange={(e) => setVolId(e.target.value)}>
                        <option value="">{t('（选择已有卷）', '(select a volume)')}</option>
                        {volumes.map((v) => <option key={v.volumeId} value={v.volumeId}>{v.name ? `${v.name} · ` : ''}{v.volumeId}</option>)}
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">{t('挂载路径', 'Mount path')}</span>
                      <input className="cell-input" style={{ width: 180 }} value={volPath} onChange={(e) => setVolPath(e.target.value)} placeholder="/data" />
                    </div>
                    <div className="cell">
                      <label className="check-row"><input type="checkbox" checked={volReadOnly} onChange={(e) => setVolReadOnly(e.target.checked)} /> {t('只读', 'Read-only')}</label>
                      <span className="spacer" />
                      <button className="btn small primary" disabled={!volId.trim() || !volPath.startsWith('/') || busy === 'vol'} onClick={() => void action('vol', () => api(`/sandboxes/${sb.id}/volumes/attach`, jsonInit('POST', { volumeId: volId, path: volPath, readOnly: volReadOnly })), t('已挂载持久卷', 'Volume attached'))}>
                        {busy === 'vol' ? t('挂载中…', 'Attaching…') : t('挂载到沙箱', 'Attach to sandbox')}
                      </button>
                    </div>
                  </div>

                  <div className="ws-section">{t('已连接的 ADE', 'Connected ADE')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="shell" /><span className="cell-title"><span>{t('终端', 'Terminal')}</span><span className="sub">bash · claude · codex</span></span></span>
                      <button className="btn small" onClick={() => setTermCollapsed(false)}>{t('聚焦', 'Focus')}</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="claude" /><span className="cell-title"><span>Claude Code</span><span className="sub">{t('Anthropic · 运行在沙箱内', 'Anthropic · runs in the sandbox')}</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast(t('在左侧终端选择 Claude Code 后运行 claude login', 'Pick Claude Code in the terminal on the left, then run claude login')); }}>{t('登录', 'Sign in')}</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="codex" /><span className="cell-title"><span>Codex</span><span className="sub">{t('OpenAI · 运行在沙箱内', 'OpenAI · runs in the sandbox')}</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast(t('在左侧终端选择 Codex 后运行 codex login', 'Pick Codex in the terminal on the left, then run codex login')); }}>{t('登录', 'Sign in')}</button>
                    </div>
                    <div className="cell"><span className="cell-label"><AgentGlyph kind="github" /><span className="cell-title"><span>GitHub</span><span className="sub">{t('用于 git clone 和 push', 'For git clone and push')}</span></span></span>
                      <button className="btn small" onClick={() => { setTab('computer'); setTermCollapsed(false); toast(t('在左侧终端运行 gh auth login', 'Run gh auth login in the terminal on the left')); }}>{t('登录', 'Sign in')}</button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'settings' && (
                <div className="ws-page">
                  <div className="ws-section">{t('桌面与接管', 'Desktop & handoff')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('桌面端口', 'Desktop port')}</span>
                      <input className="cell-input" value={desktopPort} onChange={(e) => { portTouched.current = true; setDesktopPort(e.target.value); }}
                        onBlur={() => desktopPort !== String(sb.desktopPort || 6080) && void patchSandbox({ desktopPort: Number(desktopPort) }, t(`桌面端口已设为 ${desktopPort}`, `Desktop port set to ${desktopPort}`))} />
                    </div>
                    <div className="cell"><span className="cell-label">{t('接管空闲时长（秒）', 'Takeover idle (s)')}</span>
                      <input className="cell-input" value={idleSec} onChange={(e) => setIdleSec(e.target.value)}
                        onBlur={() => idleSec !== String(sb.takeoverIdleSeconds || 60) && void patchSandbox({ takeoverIdleSeconds: Number(idleSec) }, t('已保存自动交还时间', 'Idle handback time saved'))} />
                    </div>
                    <div className="cell"><span className="cell-label">{t('Agent 进程匹配', 'Agent match')}</span>
                      <input className="cell-input" style={{ width: 210 }} value={patterns} onChange={(e) => setPatterns(e.target.value)}
                        onBlur={() => patterns !== (sb.agentPatterns || 'claude|codex|opencode|playwright') && void patchSandbox({ agentPatterns: patterns }, t('已保存 Agent 匹配规则', 'Agent match pattern saved'))} />
                    </div>
                  </div>
                  <div className="ws-section">{t('网络与服务端超时', 'Network & server timeout')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('公共 URL 访问', 'Public URL access')}</span>
                      <select className="cell-select" value={netPublic ? 'public' : 'private'} onChange={async (e) => {
                        const v = e.target.value === 'public';
                        setNetPublic(v);
                        await action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowPublicTraffic: v })), v ? t('已开放免令牌访问', 'Public (token-free) access enabled') : t('已启用 traffic token 保护', 'Traffic token protection enabled'));
                      }}>
                        <option value="public">{t('Public（免令牌）', 'Public (no token)')}</option>
                        <option value="private">{t('Private（需 traffic token）', 'Private (requires traffic token)')}</option>
                      </select>
                    </div>
                    {sb.trafficAccessToken && (
                      <div className="cell" style={{ flexWrap: 'wrap' }}>
                        <span className="cell-label">Traffic token</span>
                        <span className="cell-value">
                          <code className="gv-code">{sb.trafficAccessToken}</code>
                          <button className="icon-btn" title={t('复制 token', 'Copy token')} onClick={async () => {
                            await navigator.clipboard.writeText(sb.trafficAccessToken!);
                            toast(t('已复制 traffic token', 'Traffic token copied'));
                          }}><IconCopy size={14} /></button>
                        </span>
                      </div>
                    )}
                    <div className="cell"><span className="cell-label">{t('公网出站', 'Outbound internet')}</span>
                      <select className="cell-select" value={netInternet ? 'on' : 'off'} onChange={async (e) => {
                        const v = e.target.value === 'on';
                        setNetInternet(v);
                        await action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowInternetAccess: v })), v ? t('已允许公网出站', 'Outbound internet allowed') : t('已禁止公网出站', 'Outbound internet blocked'));
                      }}>
                        <option value="on">{t('允许', 'Allow')}</option>
                        <option value="off">{t('仅白名单', 'Allowlist only')}</option>
                      </select>
                    </div>
                    <div className="cell"><span className="cell-label">allowOut</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 200 }} value={netAllowOut} onChange={(e) => setNetAllowOut(e.target.value)} placeholder={t('IP / CIDR / 域名', 'IP / CIDR / domain')} />
                        <button className="btn small" onClick={() => void action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { allowOut: netAllowOut.split(',').map((s) => s.trim()).filter(Boolean) })), t('已更新出站白名单', 'Outbound allowlist updated'))}>{t('应用', 'Apply')}</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">denyOut</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 200 }} value={netDenyOut} onChange={(e) => setNetDenyOut(e.target.value)} placeholder="0.0.0.0/0" />
                        <button className="btn small" onClick={() => void action('net', () => api(`/sandboxes/${sb.id}/network`, jsonInit('PUT', { denyOut: netDenyOut.split(',').map((s) => s.trim()).filter(Boolean) })), t('已更新出站黑名单', 'Outbound denylist updated'))}>{t('应用', 'Apply')}</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">{t('服务端空闲超时（秒）', 'Server idle timeout (s)')}</span>
                      <span className="cell-value">
                        <input className="cell-input" style={{ width: 100 }} value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} placeholder={t('-1 永不超时', '-1 = never')} />
                        <button className="btn small" disabled={!timeoutSec.trim()} onClick={() => void action('timeout', () => api(`/sandboxes/${sb.id}/timeout`, jsonInit('POST', { seconds: Number(timeoutSec) })), t('已设置服务端超时', 'Server timeout set'))}>{t('设置', 'Set')}</button>
                      </span>
                    </div>
                    <div className="cell"><span className="cell-label">{t('CubeShim 事件', 'CubeShim events')}</span>
                      <button className="btn small" onClick={() => void loadLogs({ tail: true })}>{t('查看日志', 'View logs')}</button>
                    </div>
                    <div className="cell"><span className="cell-label">{t('端点端口查询', 'Exposed port endpoint')}</span>
                      <button className="btn small" onClick={async () => {
                        const p = await uiPrompt(t('查询模板声明端口的节点直连端点（需集群开启 CUBE_API_ALLOW_GET_HOST_PORT）', 'Query the direct node endpoint for a template-declared port (requires CUBE_API_ALLOW_GET_HOST_PORT on the cluster)'), '49983');
                        if (!p) return;
                        try {
                          const r = await api<{ endpoint: string }>(`/sandboxes/${sb.id}/exposed-port?port=${Number(p)}`);
                          toast(t('端点：', 'Endpoint: ') + r.endpoint);
                        } catch (e: unknown) { toast(errMsg(e), 'err'); }
                      }}>{t('查询', 'Query')}</button>
                    </div>
                  </div>
                  <div className="ws-section">{t('连接', 'Connection')}</div>
                  <div className="card">
                    <div className="cell"><span className="cell-label">{t('在浏览器中打开', 'Open in browser')}</span>
                      <a className="btn small" href={`/?sandbox=${sb.id}`} target="_blank" rel="noreferrer"><IconExternal size={13} /> {t('打开', 'Open')}</a>
                    </div>
                    <div className="cell"><span className="cell-label">{t('模板', 'Template')}</span><span className="cell-value mono">{sb.template || 'default'}</span></div>
                  </div>
                  <div className="delete-row">
                    <button className="delete-link" disabled={busy === 'kill'} onClick={async () => {
                      if (!await uiConfirm(t(`删除沙箱「${sb.name}」？沙箱内的所有内容都会丢失。`, `Delete sandbox "${sb.name}"? Everything inside will be lost.`))) return;
                      void action('kill', () => api(`/sandboxes/${sb.id}`, { method: 'DELETE' }), t('沙箱已删除', 'Sandbox deleted')).then(() => props.onBack());
                    }}>{busy === 'kill' ? t('删除中…', 'Deleting…') : t('删除沙箱', 'Delete sandbox')}</button>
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
