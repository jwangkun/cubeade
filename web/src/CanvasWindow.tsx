import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, getStoredKey, type AgentItem, type Sandbox } from './api';
import { useI18n } from './i18n';
import type { ToastFn } from './App';
import TerminalSheet from './TerminalSheet';
import { IconX, IconRefresh } from './ui';

export interface CanvasWinState {
  wid: number;
  sbId: string;
  name: string;
  tab: 'term' | 'vnc';
  /** auto-opened because a sandbox was created / discovered (kept capped, rotated out by newer ones) */
  auto?: boolean;
}

export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DesktopStatus {
  controller: 'agent' | 'human';
  desktopPort: number;
  host: string;
  url: string;
  desktopRunning?: boolean;
}

function stateColor(state: string): string {
  switch (state) {
    case 'running':
      return '#3ee6ff';
    case 'creating':
      return '#ffb547';
    case 'paused':
      return '#f5c451';
    case 'error':
      return '#ff5f6d';
    default:
      return '#7c8aa5';
  }
}

function VncPane({ sandbox, toast }: { sandbox: Sandbox; toast: ToastFn }) {
  const { t } = useI18n();
  const [st, setSt] = useState<DesktopStatus | null>(null);
  const [down, setDown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await api<DesktopStatus>(`/sandboxes/${sandbox.id}/desktop`);
      setSt(r);
      setDown(false);
    } catch {
      setDown(true);
    }
  }, [sandbox.id]);

  useEffect(() => {
    void load();
    const tm = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(tm);
  }, [load]);

  const running = sandbox.state === 'running';
  const base = st?.url || '';
  let url = '';
  if (base) {
    const k = getStoredKey();
    url = base.includes('/p/') && k ? base + (base.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(k) : base;
  }

  const setup = async () => {
    setBusy(true);
    try {
      const r = await api<{ exitCode: number }>(`/sandboxes/${sandbox.id}/desktop/setup`, jsonInit('POST', { port: Number(st?.desktopPort) || undefined }));
      toast(r.exitCode === 0 ? t('桌面环境已就绪', 'Desktop environment is ready') : t(`准备桌面失败（exit ${r.exitCode}）`, `Desktop setup failed (exit ${r.exitCode})`), r.exitCode === 0 ? 'ok' : 'err');
      await load();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const desktopUp = !!st?.desktopRunning;
  if (running && url && desktopUp && !down) {
    return (
      <div className="cv-vnc">
        <iframe key={`${url}-${nonce}`} src={url} className="desktop-frame" allow="clipboard-read; clipboard-write" title={t('沙箱桌面', 'Sandbox desktop')} />
        <button className="cv-vnc-reload" title={t('刷新桌面', 'Reload desktop')} onClick={() => setNonce((n) => n + 1)}>
          <IconRefresh size={12} />
        </button>
      </div>
    );
  }

  return (
    <div className="cv-vnc cv-vnc-empty">
      {!running ? (
        <>
          <div className="cv-vnc-title">{t('沙箱未运行', 'Sandbox is not running')}</div>
          <p>{t('恢复运行后即可查看桌面。', 'Resume the sandbox to view its desktop.')}</p>
        </>
      ) : down ? (
        <>
          <div className="cv-vnc-title">{t('桌面接口暂不可用', 'Desktop API unavailable')}</div>
          <p>{t('守护进程可能未连接，稍后会自动重试。', 'The daemon may be disconnected; retrying automatically.')}</p>
        </>
      ) : (
        <>
          <div className="cv-vnc-title">{t('桌面未运行', 'Desktop not running')}</div>
          <p>{t('在沙箱内安装并启动 Xvfb + x11vnc + noVNC（约 1~3 分钟）。', 'Install and start Xvfb + x11vnc + noVNC inside the sandbox (~1–3 min).')}</p>
          <button className="cv-btn cv-primary" onClick={() => void setup()} disabled={busy}>
            {busy ? t('准备中…', 'Preparing…') : t('准备桌面环境', 'Set up desktop')}
          </button>
        </>
      )}
    </div>
  );
}

export default function CanvasWindow(props: {
  win: CanvasWinState;
  rect: TileRect;
  sandbox?: Sandbox;
  agents: AgentItem[];
  toast: ToastFn;
  onClose: () => void;
  onTab: (tab: 'term' | 'vnc') => void;
  onResumed: () => void;
}) {
  const { win, sandbox, agents, toast, rect } = props;
  const { t } = useI18n();

  const resume = async () => {
    try {
      await api(`/sandboxes/${win.sbId}/resume`, { method: 'POST' });
      props.onResumed();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const state = sandbox?.state ?? 'stopped';
  const color = stateColor(state);

  return (
    <div
      className="cv-win"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <div className="cv-win-head">
        <span className="cv-win-dot" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />
        <span className="cv-win-name" title={win.name}>{win.name}</span>
        <span className="cv-win-tabs">
          <button className={`cv-win-tab ${win.tab === 'term' ? 'active' : ''}`} onClick={() => props.onTab('term')}>
            {t('终端', 'Terminal')}
          </button>
          <button className={`cv-win-tab ${win.tab === 'vnc' ? 'active' : ''}`} onClick={() => props.onTab('vnc')}>
            {t('桌面', 'Desktop')}
          </button>
        </span>
        <span className="spacer" />
        <button className="cv-win-x" title={t('关闭', 'Close')} onClick={props.onClose}>
          <IconX size={14} />
        </button>
      </div>
      <div className="cv-win-body">
        {!sandbox ? (
          <div className="cv-vnc cv-vnc-empty">
            <div className="cv-vnc-title">{t('沙箱已不存在', 'Sandbox no longer exists')}</div>
            <p>{win.name}</p>
          </div>
        ) : win.tab === 'term' ? (
          <TerminalSheet sandbox={sandbox} agents={agents} initialAgent="shell" compact onResume={() => void resume()} />
        ) : (
          <VncPane sandbox={sandbox} toast={toast} />
        )}
      </div>
    </div>
  );
}
