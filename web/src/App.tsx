import { useCallback, useEffect, useRef, useState } from 'react';
import { api, jsonInit, getStoredKey, setStoredKey, type AgentItem, type Config, type Sandbox, type TemplateItem } from './api';
import { useI18n } from './i18n';
import { uiConfirm, uiPrompt } from './dialog';
import Workspace from './Workspace';
import GlobalView from './GlobalView';
import Intelligence from './Intelligence';
import CreateModal from './CreateModal';
import SettingsModal from './SettingsModal';
import CanvasView from './CanvasView';
import { IconGear, IconPause, IconPlay, IconEllipsis, IconChevronLeft, IconTerminal, IconChevronRight, IconCheck, IconExternal, IconCopy, IconGrid, IconFolder, IconActivity, IconCamera, IconNetwork, IconCli, IconTrash2, IconPlay as IconFork, IconCanvas } from './ui';

export type ToastFn = (msg: string, kind?: 'ok' | 'err') => void;
type WorkspaceTab = 'computer' | 'details' | 'metrics' | 'ports' | 'filesystem' | 'integrations' | 'settings';

const TAB_ALIASES: Record<string, WorkspaceTab> = {
  desktop: 'computer',
  terminal: 'computer',
  details: 'details',
  snapshots: 'details',
  metrics: 'metrics',
  ports: 'ports',
  files: 'filesystem',
  filesystem: 'filesystem',
  integrations: 'integrations',
  settings: 'settings',
};

const STATE_TEXT: Record<string, [string, string]> = {
  running: ['运行中', 'Running'],
  paused: ['已暂停', 'Paused'],
  creating: ['创建中…', 'Creating…'],
  stopped: ['已停止', 'Stopped'],
  error: ['异常', 'Error'],
};

const ADES = [
  { id: 'none', label: 'No ADE', badge: '▸_', agent: 'shell' },
  { id: 'claude', label: 'Claude Code', badge: 'CC', agent: 'claude' },
  { id: 'codex', label: 'Codex', badge: 'CX', agent: 'codex' },
  { id: 'shell', label: 'Terminal', badge: '>_', agent: 'shell' },
];

const SLEEP_OPTIONS: { minutes: number; zh: string; en: string }[] = [
  { minutes: 10, zh: '10 分钟后', en: 'After 10 min' },
  { minutes: 30, zh: '30 分钟后', en: 'After 30 min' },
  { minutes: 60, zh: '1 小时后', en: 'After 1 hour' },
  { minutes: 120, zh: '2 小时后', en: 'After 2 hours' },
  { minutes: 0, zh: '永不', en: 'Never' },
];

function sleepLabel(min: number, lang: string): string {
  if (min === 0) return lang === 'zh' ? '永不' : 'Never';
  if (min < 60) return lang === 'zh' ? `${min} 分钟后` : `After ${min} min`;
  return lang === 'zh' ? `${min / 60} 小时后` : `After ${min / 60} hour${min === 60 ? '' : 's'}`;
}

export default function App() {
  const { t, prefs, agoText } = useI18n();
  const [sandboxes, setSandboxes] = useState<Sandbox[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [initialTab, setInitialTab] = useState<WorkspaceTab>('computer');
  const [initialAgent, setInitialAgent] = useState<string>('shell');
  const [health, setHealth] = useState<any>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [globalView, setGlobalView] = useState<'sandboxes' | 'canvas' | 'snapshots' | 'intelligence' | 'templates' | 'usage' | 'volumes'>('sandboxes');
  const [unlocked, setUnlocked] = useState(false);
  const [unlockKey, setUnlockKey] = useState('');
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'running' | 'paused'>('all');
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err'; id: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ade, setAde] = useState<string>(() => {
    try {
      return localStorage.getItem('cubeade.ade') || 'none';
    } catch {
      return 'none';
    }
  });
  const [adeMenu, setAdeMenu] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [submenu, setSubmenu] = useState<'resize' | 'sleep' | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [agentPromptId, setAgentPromptId] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const inited = useRef(false);

  const adeDef = ADES.find((a) => a.id === ade) || ADES[0];

  useEffect(() => {
    const onUnauthorized = () => setUnlocked(true);
    window.addEventListener('cubeade:unauthorized', onUnauthorized);
    return () => window.removeEventListener('cubeade:unauthorized', onUnauthorized);
  }, []);

  const showToast: ToastFn = useCallback((msg, kind = 'ok') => {
    setToast({ msg, kind, id: Date.now() });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await api<Sandbox[]>('/sandboxes');
      setSandboxes(list);
      setLoadError(null);
      setSelectedId((cur) => {
        if (!cur) return cur;
        if (list.some((s) => s.id === cur)) return cur;
        return list.some((s) => s.name === cur) ? list.find((s) => s.name === cur)!.id : cur;
      });
    } catch (e: any) {
      setLoadError(e?.message ?? String(e));
    }
  }, []);

  const refreshMeta = useCallback(async () => {
    try {
      const [h, cfg, tpl, ag] = await Promise.all([
        api('/health'),
        api<Config>('/config'),
        api<TemplateItem[]>('/templates').catch(() => []),
        api<AgentItem[]>('/agents').catch(() => []),
      ]);
      setHealth(h);
      setConfig(cfg);
      setTemplates(tpl);
      if (ag.length) setAgents(ag);
    } catch (e: any) {
      setLoadError(e?.message ?? String(e));
    }
  }, []);

  useEffect(() => {
    if (!inited.current) {
      inited.current = true;
      const params = new URLSearchParams(location.search);
      const sb = params.get('sandbox');
      const tab = params.get('tab');
      const ag = params.get('agent');
      if (sb) setSelectedId(sb);
      if (tab && TAB_ALIASES[tab]) {
        setInitialTab(TAB_ALIASES[tab]);
        if (ag) setInitialAgent(ag);
      }
    }
    void refresh();
    void refreshMeta();
    const tm = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(tm);
  }, [refresh, refreshMeta]);

  const selected = sandboxes.find((s) => s.id === selectedId) || null;

  useEffect(() => {
    if (selectedId && sandboxes.length && !sandboxes.some((s) => s.id === selectedId)) {
      const byName = sandboxes.find((s) => s.name === selectedId);
      if (byName) setSelectedId(byName.id);
      else {
        setSelectedId(null);
      }
    }
  }, [sandboxes, selectedId]);

  const pickAde = (id: string) => {
    setAde(id);
    setAdeMenu(false);
    try {
      localStorage.setItem('cubeade.ade', id);
    } catch {
      /* ignore */
    }
  };

  const patch = async (s: Sandbox, body: Record<string, unknown>, okMsg?: string) => {
    try {
      await api(`/sandboxes/${s.id}`, jsonInit('PATCH', body));
      if (okMsg) showToast(okMsg);
      void refresh();
    } catch (e: any) {
      showToast(e?.message ?? String(e), 'err');
    }
  };

  const quickAction = async (s: Sandbox) => {
    try {
      if (s.state === 'running') {
        await api(`/sandboxes/${s.id}/pause`, { method: 'POST' });
        showToast(t(`已暂停 ${s.name}`, `Paused ${s.name}`));
      } else {
        await api(`/sandboxes/${s.id}/resume`, { method: 'POST' });
        showToast(t(`已恢复 ${s.name}`, `Resumed ${s.name}`));
      }
      void refresh();
    } catch (err: any) {
      showToast(err?.message ?? String(err), 'err');
    }
  };

  const openTerminal = async (s: Sandbox) => {
    setMenuId(null);
    try {
      await api(`/sandboxes/${s.id}/open-terminal`, jsonInit('POST', { agent: adeDef.agent }));
      showToast(t('已在本机终端打开 ', 'Opened in local terminal: ') + s.name);
    } catch (e: any) {
      // non-macOS or terminal launch failed — fall back to the in-app web terminal
      showToast(e?.message ?? t('无法打开本机终端，已切换到网页终端', 'Could not open local terminal; using the web terminal instead'), 'err');
      setSelectedId(s.id);
      setInitialTab('computer');
      setInitialAgent(adeDef.agent);
    }
  };

  const copyCli = async (s: Sandbox) => {
    try {
      const cmd = `cubeade ssh ${s.name}`;
      await navigator.clipboard.writeText(cmd);
      setCopiedId(s.id);
      showToast(t('已复制命令：', 'Copied command: ') + cmd + t('  （粘贴到你本机终端即可进入沙箱）', '  (paste it in your local terminal to enter the sandbox)'));
      setTimeout(() => setCopiedId(null), 1500);
      setMenuId(null);
    } catch {
      showToast(t('复制失败', 'Copy failed'), 'err');
    }
  };

  const copyAgentPrompt = async (s: Sandbox) => {
    try {
      const r = await api<{ prompt: string }>(`/sandboxes/${s.id}/agent-prompt`);
      await navigator.clipboard.writeText(r.prompt);
      setAgentPromptId(s.id);
      showToast(t('已复制 Agent 接入提示词，粘贴给你的 Agent 即可使用这个沙箱', 'Agent prompt copied — paste it to your agent to use this sandbox'));
      setTimeout(() => setAgentPromptId(null), 1500);
      setMenuId(null);
    } catch (e: any) {
      showToast(e?.message ?? t('复制失败', 'Copy failed'), 'err');
    }
  };

  const forkSandbox = async (s: Sandbox) => {
    setMenuId(null);
    const raw = await uiPrompt(t(`从「${s.name}」当前状态复制几个新沙箱？（1~100）`, `How many copies of "${s.name}" to create from its current state? (1–100)`), '1');
    if (raw === null) return;
    const count = Number(raw);
    if (!Number.isInteger(count) || count < 1 || count > 100) return showToast(t('数量必须是 1~100 的整数', 'Count must be an integer between 1 and 100'), 'err');
    try {
      const r = await api<{ sandboxId: string; error?: string }[]>(`/sandboxes/${s.id}/fork`, jsonInit('POST', { count }));
      const ok = r.filter((x) => x.sandboxId).length;
      showToast(ok ? t(`已复制 ${ok}/${r.length} 个沙箱`, `Cloned ${ok}/${r.length} sandboxes`) : t('复制失败：', 'Fork failed: ') + (r[0]?.error || t('未知错误', 'unknown error')), ok ? 'ok' : 'err');
      void refresh();
    } catch (e: any) {
      showToast(e?.message ?? String(e), 'err');
    }
  };

  const deleteSandbox = async (s: Sandbox) => {
    setMenuId(null);
    if (!await uiConfirm(t(`删除沙箱「${s.name}」？沙箱内的所有内容都会丢失。`, `Delete sandbox "${s.name}"? Everything inside will be lost.`))) return;
    try {
      await api(`/sandboxes/${s.id}`, { method: 'DELETE' });
      showToast(t(`已删除 ${s.name}`, `Deleted ${s.name}`));
      void refresh();
    } catch (e: any) {
      showToast(e?.message ?? String(e), 'err');
    }
  };

  const connected = health?.cube?.ok === true;
  const isMock = health?.provider === 'mock';
  const wide = prefs.navLabels;
  const navLabel = (zh: string, en: string) => (wide ? <span className="nav-label">{t(zh, en)}</span> : null);

  return (
    <div className="app">
      {selected ? (
        <Workspace
          key={selected.id}
          sandbox={selected}
          agents={agents}
          initialTab={initialTab}
          initialAgent={initialAgent}
          onBack={() => setSelectedId(null)}
          onChanged={refresh}
          toast={showToast}
        />
      ) : globalView === 'canvas' ? (
        <CanvasView agents={agents} toast={showToast} onBack={() => setGlobalView('sandboxes')} />
      ) : (
        <div className="shell-layout">
          <aside className={`side-menu drag-region ${wide ? 'wide' : ''}`} aria-label={t('导航', 'Navigation')}>
            <div className="nav-logo" title="CubeADE">
              <img src="/logo.png" alt="CubeADE" width="28" height="28" />
            </div>
            <button className={`nav-btn ${globalView === 'sandboxes' ? 'active' : ''}`} title={t('沙箱', 'Sandboxes')} onClick={() => setGlobalView('sandboxes')}>
              <IconGrid size={19} />
              {navLabel('沙箱', 'Sandboxes')}
            </button>
            <button className={`nav-btn ${globalView === 'canvas' ? 'active' : ''}`} title={t('画布（实时可视化）', 'Canvas (live visualization)')} onClick={() => setGlobalView('canvas')}>
              <IconCanvas size={19} />
              {navLabel('画布', 'Canvas')}
            </button>
            <button className={`nav-btn ${globalView === 'snapshots' ? 'active' : ''}`} title={t('快照', 'Snapshots')} onClick={() => setGlobalView('snapshots')}>
              <IconCamera size={19} />
              {navLabel('快照', 'Snapshots')}
            </button>
            <button className={`nav-btn ${globalView === 'templates' ? 'active' : ''}`} title={t('模板', 'Templates')} onClick={() => setGlobalView('templates')}>
              <IconFolder size={19} />
              {navLabel('模板', 'Templates')}
            </button>
            <button className={`nav-btn ${globalView === 'volumes' ? 'active' : ''}`} title={t('持久卷', 'Volumes')} onClick={() => setGlobalView('volumes')}>
              <IconNetwork size={19} />
              {navLabel('持久卷', 'Volumes')}
            </button>
            <button className={`nav-btn ${globalView === 'usage' ? 'active' : ''}`} title={t('用量', 'Usage')} onClick={() => setGlobalView('usage')}>
              <IconActivity size={19} />
              {navLabel('用量', 'Usage')}
            </button>
            <button className="nav-btn" title={t('端口', 'Ports')} onClick={() => { setInitialTab('ports'); setSelectedId(sandboxes[0]?.id || null); }} disabled={!sandboxes.length}>
              <IconGrid size={19} />
              {navLabel('端口', 'Ports')}
            </button>
            <div className="spacer" />
            <button className={`nav-btn ${globalView === 'intelligence' ? 'active' : ''}`} title={t('智能（Agent 接入与提示词）', 'Intelligence (Agent access & prompts)')} onClick={() => setGlobalView('intelligence')}>
              <IconCli size={19} />
              {navLabel('智能', 'Intelligence')}
            </button>
            <button className="nav-btn" title={t('设置', 'Settings')} onClick={() => setShowSettings(true)}>
              <IconGear size={19} />
              {navLabel('设置', 'Settings')}
            </button>
            <div className="side-foot">v0.2.6</div>
          </aside>
          <div className="column">
          <div className="topbar-row drag-region">
            <div className="console-brand">
              <span className="brand-mark">✦</span> CubeSandbox <span className="brand-sep">/</span> <span className="brand-sub">{t('控制台', 'Console')}</span>
            </div>
          </div>

          {globalView === 'intelligence' ? (
            <Intelligence toast={showToast} />
          ) : globalView !== 'sandboxes' ? (
            <GlobalView
              view={globalView}
              sandboxes={sandboxes.filter((s) => !search || s.name.toLowerCase().includes(search.toLowerCase()) || s.id.includes(search))}
              templates={templates}
              onOpenSandbox={(id) => { setInitialTab('computer'); setSelectedId(id); }}
              onRefresh={refresh}
              toast={showToast}
            />
          ) : (
          <>
          <div className="home-title-row">
            <div className="home-title">
              <h1>{t('沙箱', 'Sandboxes')}</h1>
            </div>
            <button className="btn primary" onClick={() => setShowCreate(true)} disabled={!config}>
              + {t('新建沙箱', 'New sandbox')}
            </button>
          </div>
          <p className="muted" style={{ margin: '-10px 0 18px', fontSize: 13 }}>
            {t('所有运行中微虚拟机的实时视图，无需离开键盘即可管理生命周期。', 'A live view of all microVMs — manage their lifecycle without leaving the keyboard.')}
          </p>

          {loadError && (
            <div className="banner err" style={{ marginBottom: 12 }}>
              {t('无法连接本地守护进程：', 'Cannot reach the local daemon: ')}{loadError}。{t('请先运行 ', 'Run ')}<code>cubeade serve</code>{t('。', ' first.')}
            </div>
          )}

          <div className="table-toolbar">
            <div className="table-search">
              <span>⌕</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('按 ID、模板、客户端筛选...', 'Filter by ID, template, client…')} />
            </div>
            <div className="table-filters">
              <button className={stateFilter === 'all' ? 'active' : ''} onClick={() => setStateFilter('all')}>{t('全部', 'All')} <b>{sandboxes.length}</b></button>
              <button className={stateFilter === 'running' ? 'active' : ''} onClick={() => setStateFilter('running')}>{t('运行中', 'Running')} <b>{sandboxes.filter((x) => x.state === 'running').length}</b></button>
              <button className={stateFilter === 'paused' ? 'active' : ''} onClick={() => setStateFilter('paused')}>{t('已暂停', 'Paused')} <b>{sandboxes.filter((x) => x.state === 'paused' || x.state === 'stopped').length}</b></button>
            </div>
          </div>

          <div className="sb-table" onClick={() => setMenuId(null)}>
            <div className="sb-thead">
              <span>{t('状态', 'Status')}</span><span>{t('沙箱 ID', 'Sandbox ID')}</span><span>{t('模板', 'Template')}</span><span>CPU</span><span>{t('内存', 'Memory')}</span><span>{t('节点', 'Node')}</span><span>{t('启动时间', 'Age')}</span><span>{t('操作', 'Actions')}</span>
            </div>
            {sandboxes
              .filter((s) => (stateFilter === 'all' || (stateFilter === 'running' ? s.state === 'running' : s.state !== 'running')) &&
                (!search || s.name.toLowerCase().includes(search.toLowerCase()) || s.id.includes(search) || (s.template || '').includes(search)))
              .map((s) => (
                <div key={s.id} className={`sb-trow ${menuId === s.id ? 'menu-open' : ''}`} onClick={() => { if (!menuId) setSelectedId(s.id); }}>
                  <span><span className={`state-pill ${s.state}`}>{STATE_TEXT[s.state] ? t(STATE_TEXT[s.state][0], STATE_TEXT[s.state][1]) : s.state}</span></span>
                  <span className="mono" style={{ fontWeight: 600, cursor: 'pointer' }} onClick={(e) => { e.stopPropagation(); setSelectedId(s.id); }}>{s.id.slice(0, 8)}…{s.id.slice(-4)}</span>
                  <span className="mono muted" title={s.template}>{(s.template || 'default').replace(/^tpl-/, 'tpl-').slice(0, 28)}</span>
                  <span>{s.vcpus || 2}C</span>
                  <span>{s.memMiB ? `${(s.memMiB / 1024).toFixed(1)} GiB` : '2.0 GiB'}</span>
                  <span className="mono muted">{config?.proxyNodeIp || 'local'}</span>
                  <span className="muted">{agoText(s.createdAt)}</span>
                  <span className="sb-row-ops" onClick={(e) => e.stopPropagation()}>
                    <button className="icon-btn" title={s.state === 'running' ? t('暂停', 'Pause') : t('恢复', 'Resume')} onClick={() => void quickAction(s)}>
                      {s.state === 'running' ? <IconPause size={15} /> : <IconPlay size={15} />}
                    </button>
                    <div className="menu-anchor">
                      <button className="icon-btn" title={t('更多', 'More')} onClick={() => { setMenuId((cur) => (cur === s.id ? null : s.id)); setSubmenu(null); }}>
                        <IconEllipsis size={17} />
                      </button>
                      {menuId === s.id && (
                        <div className="menu card-menu" onClick={(e) => e.stopPropagation()}>
                          {submenu === null && (
                            <>
                              <button className="menu-row" onClick={() => { setMenuId(null); void quickAction(s); }}>{s.state === 'running' ? t('立即暂停', 'Pause now') : t('恢复运行', 'Resume')}</button>
                              <button className="menu-row" onClick={() => setSubmenu('sleep')}><span style={{ flex: 1 }}>{t('空闲自动休眠', 'Auto sleep')}</span><span className="menu-val">{sleepLabel(s.autoSuspendMinutes, prefs.lang)}</span><IconChevronRight size={14} /></button>
                              <div className="menu-sep" />
                              <button className="menu-row" onClick={() => void copyCli(s)}><IconTerminal size={15} /><span style={{ flex: 1 }}>{copiedId === s.id ? t('已复制', 'Copied') : t('复制 SSH 命令', 'Copy SSH command')}</span></button>
                              <button className="menu-row" onClick={() => openTerminal(s)} disabled={s.state !== 'running'}><span style={{ flex: 1 }}>{t('在本机终端打开', 'Open in Terminal')}</span></button>
                              <button className="menu-row" onClick={() => void copyAgentPrompt(s)}><IconCopy size={15} /><span style={{ flex: 1 }}>{agentPromptId === s.id ? t('已复制', 'Copied') : t('复制 Agent 接入提示词', 'Copy Agent prompt')}</span></button>
                              <button className="menu-row" onClick={() => void forkSandbox(s)} disabled={s.state !== 'running'}><IconFork size={15} /><span style={{ flex: 1 }}>{t('Fork / 克隆沙箱…', 'Fork / clone sandbox…')}</span></button>
                              <div className="menu-sep" />
                              <button className="menu-row danger" onClick={() => void deleteSandbox(s)}>{t('删除沙箱', 'Delete sandbox')}</button>
                            </>
                          )}
                          {submenu === 'sleep' && (
                            <>
                              <button className="menu-row menu-back" onClick={() => setSubmenu(null)}><IconChevronLeft size={15} /><span style={{ flex: 1 }}>{t('空闲自动休眠', 'Auto sleep')}</span></button>
                              <div className="menu-sep" />
                              {SLEEP_OPTIONS.map((o) => (
                                <button key={o.minutes} className="menu-row" onClick={() => { setSubmenu(null); setMenuId(null); void patch(s, { autoSuspendMinutes: o.minutes }, o.minutes === 0 ? t('已关闭自动休眠', 'Auto sleep disabled') : t(`已设置空闲 ${o.zh}休眠`, `Auto sleep set: ${o.en}`)); }}>
                                  <span style={{ flex: 1 }}>{t(o.zh, o.en)}</span>{s.autoSuspendMinutes === o.minutes && <IconCheck size={15} />}
                                </button>
                              ))}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    <button className="icon-btn danger" title={t('删除沙箱', 'Delete sandbox')} onClick={() => void deleteSandbox(s)}>
                      <IconTrash2 size={15} />
                    </button>
                  </span>
                </div>
              ))}
          </div>

          </>
          )}

          <div className="home-foot">
            <span className="home-foot-status">
              <span className={`dot ${isMock ? 'creating' : connected ? 'running' : 'error'}`} />
              {isMock ? t('离线演示模式（mock）', 'Offline demo (mock)') : connected ? t('已连接', 'Connected') + ` · ${(config?.apiUrl ?? '').replace(/^https?:\/\//, '')}` : t('CubeAPI 不可达', 'CubeAPI unreachable')}
            </span>
            <span className="home-foot-actions">
              <button className="icon-btn" title={t('在浏览器中打开', 'Open in browser')} onClick={() => window.open(window.location.origin, '_blank')}>
                <IconExternal size={16} />
              </button>
            </span>
          </div>
          </div>
        </div>
      )}

      {showCreate && config && (
        <CreateModal
          config={config}
          templates={templates}
          onClose={() => setShowCreate(false)}
          onCreated={(rec) => {
            setShowCreate(false);
            void refresh();
            setSelectedId(rec.id);
            showToast(t(`沙箱 ${rec.name} 已创建`, `Sandbox ${rec.name} created`));
          }}
        />
      )}
      {unlocked && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-head"><h2>{t('需要访问授权', 'Authorization required')}</h2></div>
            <div className="modal-body">
              <p className="hint">{t('当前已启用 API Key 保护，请输入有效的 CubeADE Key（在「智能」页创建）。', 'API Key protection is enabled. Enter a valid CubeADE key (create one on the Intelligence page).')}</p>
              <input className="input mono" value={unlockKey} onChange={(e) => setUnlockKey(e.target.value)} placeholder="cba_…" />
            </div>
            <div className="modal-foot">
              <button className="btn small" onClick={() => setUnlocked(false)}>{t('取消', 'Cancel')}</button>
              <button className="btn small primary" onClick={() => { setStoredKey(unlockKey.trim()); setUnlocked(false); setUnlockKey(''); void refresh(); }}>{t('解锁', 'Unlock')}</button>
            </div>
          </div>
        </div>
      )}

      {showSettings && config && (
        <SettingsModal
          config={config}
          health={health}
          onClose={() => setShowSettings(false)}
          onSaved={() => {
            void refreshMeta();
            void refresh();
          }}
          toast={showToast}
        />
      )}
      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
