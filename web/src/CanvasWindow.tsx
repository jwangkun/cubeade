import { useCallback, useEffect, useRef, useState } from 'react';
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
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
}

interface DesktopStatus {
  controller: 'agent' | 'human';
  desktopPort: number;
  host: string;
  url: string;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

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

  if (running && url && !down) {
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
  sandbox?: Sandbox;
  agents: AgentItem[];
  toast: ToastFn;
  onClose: () => void;
  onFocus: () => void;
  onMove: (x: number, y: number) => void;
  onResize: (w: number, h: number) => void;
  onTab: (tab: 'term' | 'vnc') => void;
  onResumed: () => void;
}) {
  const { win, sandbox, agents, toast } = props;
  const { t } = useI18n();
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const sizeRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const resume = async () => {
    try {
      await api(`/sandboxes/${win.sbId}/resume`, { method: 'POST' });
      props.onResumed();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const headDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    props.onFocus();
    dragRef.current = { dx: e.clientX - win.x, dy: e.clientY - win.y };
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const headMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const x = clamp(e.clientX - d.dx, -win.w + 120, window.innerWidth - 120);
    const y = clamp(e.clientY - d.dy, 0, window.innerHeight - 44);
    props.onMove(Math.round(x), Math.round(y));
  };
  const headUp = () => {
    dragRef.current = null;
    setDragging(false);
  };

  const resDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    props.onFocus();
    sizeRef.current = { x: e.clientX, y: e.clientY, w: win.w, h: win.h };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const resMove = (e: React.PointerEvent) => {
    const s = sizeRef.current;
    if (!s) return;
    const w = clamp(s.w + (e.clientX - s.x), 340, window.innerWidth - 24);
    const h = clamp(s.h + (e.clientY - s.y), 240, window.innerHeight - 24);
    props.onResize(Math.round(w), Math.round(h));
  };
  const resUp = () => {
    sizeRef.current = null;
  };

  const state = sandbox?.state ?? 'stopped';
  const color = stateColor(state);

  return (
    <div
      className={`cv-win ${dragging ? 'dragging' : ''}`}
      style={{ left: win.x, top: win.y, width: win.w, height: win.h, zIndex: 50 + win.z }}
      onPointerDown={props.onFocus}
    >
      <div className="cv-win-head" onPointerDown={headDown} onPointerMove={headMove} onPointerUp={headUp} onPointerCancel={headUp}>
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
      <div className="cv-win-resize" onPointerDown={resDown} onPointerMove={resMove} onPointerUp={resUp} onPointerCancel={resUp} title={t('拖动调整大小', 'Drag to resize')} />
    </div>
  );
}
