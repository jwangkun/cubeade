import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtBytes, type Sandbox } from './api';
import type { ToastFn } from './App';
import { useI18n } from './i18n';
import { IconRefresh } from './ui';

interface AgentProcess {
  pid: number;
  command: string;
}

interface Sample {
  load1: number[];
  cpuCount: number;
  cpuPercent: number | null;
  memTotalMiB: number;
  memUsedMiB: number;
  diskTotalMiB: number;
  diskUsedMiB: number;
  uptimeSeconds: number;
  processes: AgentProcess[];
}

const MAX_SAMPLES = 30;

function pct(used: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

function fmtUptime(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function Sparkline({ values, color, label }: { values: (number | null)[]; color: string; label: string }) {
  const W = 100;
  const H = 32;
  const pts: { x: number; y: number }[] = [];
  const n = Math.max(values.length, 1);
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) return;
    const x = n === 1 ? W / 2 : (i / (n - 1)) * W;
    const y = H - 2 - (Math.max(0, Math.min(100, v)) / 100) * (H - 4);
    pts.push({ x, y });
  });
  const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = pts.length ? `${pts[0].x.toFixed(1)},${H} ${line} ${pts[pts.length - 1].x.toFixed(1)},${H}` : '';
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      {area && <polygon points={area} fill={color} opacity="0.16" />}
      {pts.length > 1 && <polyline points={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      {pts.length === 1 && <circle cx={pts[0].x} cy={pts[0].y} r="1.8" fill={color} />}
    </svg>
  );
}

export default function Metrics({ sandbox, toast }: { sandbox: Sandbox; toast: ToastFn }) {
  const { t } = useI18n();
  const [sample, setSample] = useState<Sample | null>(null);
  const [history, setHistory] = useState<Sample[]>([]);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const running = sandbox.state === 'running';
  const errOnce = useRef(false);

  const load = useCallback(async () => {
    try {
      const s = await api<Sample>(`/sandboxes/${sandbox.id}/metrics`);
      setSample(s);
      setUpdatedAt(Date.now());
      setError('');
      errOnce.current = false;
      setHistory((h) => [...h, s].slice(-MAX_SAMPLES));
    } catch (e: any) {
      setError(e?.message ?? String(e));
      if (!errOnce.current) {
        errOnce.current = true;
        toast(e?.message ?? String(e), 'err');
      }
    }
  }, [sandbox.id, toast]);

  useEffect(() => {
    if (!running) {
      setSample(null);
      return;
    }
    void load();
    const t = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(t);
  }, [running, load]);

  useEffect(() => {
    setHistory([]);
    setSample(null);
  }, [sandbox.id]);

  if (!running) {
    return <div className="empty-line">{t('沙箱当前未运行，恢复到运行状态后即可查看资源监控。', 'The sandbox is not running. Resume it to view resource metrics.')}</div>;
  }

  const cpuHist = history.map((h) => h.cpuPercent);
  const memHist = history.map((h) => (h.memTotalMiB > 0 ? pct(h.memUsedMiB, h.memTotalMiB) : null));
  const cpu = sample?.cpuPercent ?? null;
  const load1 = sample?.load1 ?? [];
  const cpuCount = sample?.cpuCount ?? 0;
  const memP = sample ? pct(sample.memUsedMiB, sample.memTotalMiB) : 0;
  const diskP = sample ? pct(sample.diskUsedMiB, sample.diskTotalMiB) : 0;
  const loadP = cpuCount > 0 && load1.length ? Math.min(100, (load1[0] / cpuCount) * 100) : 0;

  return (
    <>
      <div className="toolbar">
        <span className="hint">
          {t(`每 3 秒采样 · ${updatedAt ? new Date(updatedAt).toLocaleTimeString() : '—'} · 运行时长 ${fmtUptime(sample?.uptimeSeconds ?? 0)}`, `Sampled every 3s · ${updatedAt ? new Date(updatedAt).toLocaleTimeString() : '—'} · Uptime ${fmtUptime(sample?.uptimeSeconds ?? 0)}`)}
        </span>
        <span className="spacer" />
        <button className="btn small" onClick={() => void load()} title={t('刷新', 'Refresh')}>
          <IconRefresh />
        </button>
      </div>

      {error && <div className="banner err">{error}</div>}
      {!sample && !error && <div className="empty-line">{t('正在采样…', 'Sampling…')}</div>}

      {sample && (
        <>
          <div className="stat-grid">
            <div className="stat-card">
              <div className="stat-label">{t('CPU 使用率', 'CPU usage')}</div>
              <div className="stat-value">
                {cpu === null ? <span className="muted">—</span> : `${cpu.toFixed(1)}%`}
                <span className="stat-unit">{cpuCount ? `${cpuCount} vCPU` : ''}</span>
              </div>
              <Sparkline values={cpuHist} color="#0a84ff" label={t('CPU 使用率走势', 'CPU usage trend')} />
              <div className="stat-foot">{t(`最近 ${history.length} 次采样`, `Last ${history.length} samples`)}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">{t('负载 (1 / 5 / 15m)', 'Load (1 / 5 / 15m)')}</div>
              <div className="stat-value">
                {load1.length ? load1[0].toFixed(2) : <span className="muted">—</span>}
                <span className="stat-unit">/ {cpuCount || '?'} {t('核', 'cores')}</span>
              </div>
              <div className="meter" role="progressbar" aria-valuenow={Math.round(loadP)} aria-valuemin={0} aria-valuemax={100} aria-label={t('CPU 负载占比', 'CPU load share')}>
                <div className="meter-fill" style={{ width: `${loadP}%` }} />
              </div>
              <div className="stat-foot mono">{load1.length ? load1.map((n) => n.toFixed(2)).join('  ') : t('负载不可用', 'loadavg unavailable')}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">{t('内存', 'Memory')}</div>
              <div className="stat-value">
                {fmtBytes(sample.memUsedMiB * 1024 * 1024)}
                <span className="stat-unit">/ {fmtBytes(sample.memTotalMiB * 1024 * 1024)}</span>
              </div>
              <Sparkline values={memHist} color="#30d158" label={t('内存使用率走势', 'Memory usage trend')} />
              <div className="meter" role="progressbar" aria-valuenow={Math.round(memP)} aria-valuemin={0} aria-valuemax={100} aria-label={t('内存使用率', 'Memory usage')}>
                <div className="meter-fill green" style={{ width: `${memP}%` }} />
              </div>
              <div className="stat-foot">{t(`${memP.toFixed(1)}% 已用`, `${memP.toFixed(1)}% used`)}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">{t('磁盘 (/)', 'Disk (/)')}</div>
              <div className="stat-value">
                {fmtBytes(sample.diskUsedMiB * 1024 * 1024)}
                <span className="stat-unit">/ {fmtBytes(sample.diskTotalMiB * 1024 * 1024)}</span>
              </div>
              <div className="meter" role="progressbar" aria-valuenow={Math.round(diskP)} aria-valuemin={0} aria-valuemax={100} aria-label={t('磁盘使用率', 'Disk usage')}>
                <div className={`meter-fill ${diskP > 90 ? 'red' : diskP > 75 ? 'yellow' : 'green'}`} style={{ width: `${diskP}%` }} />
              </div>
              <div className="stat-foot">{t(`${diskP.toFixed(1)}% 已用 · 剩余 ${fmtBytes((sample.diskTotalMiB - sample.diskUsedMiB) * 1024 * 1024)}`, `${diskP.toFixed(1)}% used · ${fmtBytes((sample.diskTotalMiB - sample.diskUsedMiB) * 1024 * 1024)} free`)}</div>
            </div>
          </div>

          <div className="section-label" style={{ marginTop: 6 }}>
            {t('相关进程（匹配 ', 'Agent processes (matching ')}{sandbox.agentPatterns || 'claude|codex|opencode|playwright'}{t('）', ')')}
          </div>
          <div className="card">
            {sample.processes.length === 0 ? (
              <div className="empty-line">{t('当前未发现 Agent 进程。', 'No agent processes found.')}</div>
            ) : (
              <div className="proc-list">
                {sample.processes.map((p) => (
                  <div key={p.pid} className="proc-row">
                    <span className="pid">{p.pid}</span>
                    <span className="cmd">{p.command}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
