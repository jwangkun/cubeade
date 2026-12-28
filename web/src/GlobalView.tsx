import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, ago, type Sandbox, type SnapshotItem, type TemplateDetail, type TemplateItem, type VolumeItem } from './api';
import type { ToastFn } from './App';
import { IconRefresh, IconCopy, IconCheck, IconTrash, IconPlay, IconTerminal } from './ui';

type View = 'snapshots' | 'templates' | 'usage' | 'volumes';

export default function GlobalView(props: {
  view: View;
  sandboxes: Sandbox[];
  templates: TemplateItem[];
  onOpenSandbox: (id: string) => void;
  onRefresh: () => void;
  toast: ToastFn;
}) {
  const { view, sandboxes, onOpenSandbox, onRefresh, toast } = props;
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [volumes, setVolumes] = useState<VolumeItem[]>([]);
  const [templateDetails, setTemplateDetails] = useState<Record<string, TemplateDetail>>({});
  const [busy, setBusy] = useState('');
  const [metrics, setMetrics] = useState<Record<string, any>>({});
  const [newVolumeName, setNewVolumeName] = useState('');
  const [aliasDraft, setAliasDraft] = useState<Record<string, string>>({});
  const [buildImage, setBuildImage] = useState('');
  const [buildName, setBuildName] = useState('');
  const [snapMode, setSnapMode] = useState<'full' | 'fs-only'>('full');
  const [snapTtl, setSnapTtl] = useState('');

  const loadSnapshots = useCallback(async () => {
    try {
      setSnapshots(await api<SnapshotItem[]>('/snapshots'));
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  }, [toast]);

  const loadVolumes = useCallback(async () => {
    try {
      setVolumes(await api<VolumeItem[]>('/volumes'));
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  }, [toast]);

  const loadTemplateDetails = useCallback(async () => {
    const out: Record<string, TemplateDetail> = {};
    await Promise.all(
      props.templates.map(async (t) => {
        try {
          out[t.id] = await api<TemplateDetail>(`/templates/${encodeURIComponent(t.id)}`);
        } catch {
          /* ignore */
        }
      }),
    );
    setTemplateDetails(out);
    setAliasDraft(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.alias || ''])));
  }, [props.templates]);

  useEffect(() => {
    if (view === 'snapshots') void loadSnapshots();
    if (view === 'volumes') void loadVolumes();
    if (view === 'templates') void loadTemplateDetails();
  }, [view, loadSnapshots, loadVolumes, loadTemplateDetails]);

  useEffect(() => {
    if (view !== 'usage') return;
    const load = async () => {
      const running = sandboxes.filter((s) => s.state === 'running');
      const out: Record<string, any> = {};
      await Promise.all(
        running.map(async (s) => {
          try {
            out[s.id] = await api(`/sandboxes/${s.id}/metrics`);
          } catch {
            /* ignore */
          }
        }),
      );
      setMetrics(out);
    };
    void load();
    const t = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(t);
  }, [view, sandboxes]);





  const rollback = async (snap: SnapshotItem) => {
    if (!sandboxes.length) return toast('没有可回滚的沙箱', 'err');
    const target = sandboxes[0];
    if (!confirm(`将沙箱「${target.name}」回滚到快照 ${snap.name || snap.snapshotId}？`)) return;
    setBusy('rollback:' + snap.snapshotId);
    try {
      await api(`/sandboxes/${target.id}/rollback`, jsonInit('POST', { snapshotId: snap.snapshotId }));
      toast('已回滚');
      onRefresh();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy('');
    }
  };

  const removeSnap = async (snap: SnapshotItem) => {
    if (!confirm(`删除快照 ${snap.name || snap.snapshotId}？`)) return;
    setBusy('rm:' + snap.snapshotId);
    try {
      await api(`/snapshots/${encodeURIComponent(snap.snapshotId)}`, { method: 'DELETE' });
      toast('快照已删除');
      await loadSnapshots();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy('');
    }
  };



  const title = { snapshots: 'Snapshots', templates: 'Templates', usage: 'Usage', volumes: 'Volumes' }[view];
  const subtitle = {
    snapshots: '所有沙箱的磁盘快照，可回滚、按 TTL 过期或删除。',
    templates: '集群中的模板、别名与镜像构建。',
    usage: '正在运行的沙箱实时资源用量。',
    volumes: '持久化卷独立于沙箱生命周期，可挂载到沙箱保存数据。',
  }[view];

  return (
    <div className="gv-page">
      <div className="gv-head">
        <div>
          <h1>{title}</h1>
          <p className="muted">{subtitle}</p>
        </div>
        {(view === 'snapshots' || view === 'volumes' || view === 'templates') && (
          <button className="btn small" onClick={() => void (view === 'snapshots' ? loadSnapshots() : view === 'volumes' ? loadVolumes() : loadTemplateDetails())}>
            <IconRefresh size={13} /> Refresh
          </button>
        )}
      </div>

      {view === 'snapshots' && (
        <div className="card">
          {snapshots.length === 0 ? (
            <div className="empty-line">暂无快照。进入沙箱详情页点 “Save snapshot” 创建。</div>
          ) : (
            snapshots.map((s) => (
              <div className="cell" key={s.snapshotId}>
                <span className="cell-label">
                  <span className="mono">{s.name || s.snapshotId}</span>
                  <span className="muted" style={{ fontSize: 12 }}>{s.createdAt ? ago(s.createdAt) : ''}</span>
                  {s.mode && <span className="proc-chip">{s.mode}</span>}
                  {s.expiresAt && <span className="muted" style={{ fontSize: 12 }}>过期 {new Date(s.expiresAt).toLocaleString('zh-CN')}</span>}
                </span>
                <span className="cell-value">
                  <button className="btn small" disabled={!!busy || !sandboxes.length} onClick={() => void rollback(s)}>Rollback</button>
                  <button className="icon-btn danger" title="Delete snapshot" disabled={!!busy} onClick={() => void removeSnap(s)}><IconTrash size={14} /></button>
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {view === 'snapshots' && sandboxes.length > 0 && (
        <div className="card">
          <div className="cell" style={{ flexWrap: 'wrap' }}>
            <span className="cell-label"><span className="cell-title"><span>新建快照</span><span className="sub">TTL 秒数可选；fs-only 仅保存文件系统（无挂载卷时可用）</span></span></span>
            <span className="cell-value">
              <select className="cell-select" value={snapMode} onChange={(e) => setSnapMode(e.target.value as any)}>
                <option value="full">full</option>
                <option value="fs-only">fs-only</option>
              </select>
              <input className="input small" style={{ width: 96 }} value={snapTtl} onChange={(e) => setSnapTtl(e.target.value)} placeholder="TTL 秒" />
              <button className="btn small primary" disabled={!!busy} onClick={async () => {
                const target = sandboxes.find((s) => s.state === 'running');
                if (!target) return toast('需要至少一个运行中的沙箱', 'err');
                setBusy('snap');
                try {
                  const r = await api(`/sandboxes/${target.id}/snapshots`, jsonInit('POST', {
                    name: `${target.name}-${new Date().toISOString().slice(5, 16).replace(/[:T]/g, '')}`,
                    mode: snapMode,
                    ttlSeconds: snapTtl.trim() ? Number(snapTtl) : undefined,
                  }));
                  toast('快照已创建：' + r.snapshotId);
                  setSnapTtl('');
                  await loadSnapshots();
                } catch (e: any) { toast(e?.message ?? String(e), 'err'); }
                finally { setBusy(''); }
              }}>创建快照</button>
            </span>
          </div>
        </div>
      )}

      {view === 'templates' && (
        <>
          <div className="card">
            <div className="cell" style={{ flexWrap: 'wrap' }}>
              <span className="cell-label"><span className="cell-title"><span>从镜像构建模板</span><span className="sub">POST /templates；构建后可在 Templates 列表设置别名</span></span></span>
              <span className="cell-value">
                <input className="input small" style={{ width: 210 }} value={buildImage} onChange={(e) => setBuildImage(e.target.value)} placeholder="镜像名，如 nginx:latest" />
                <input className="input small" style={{ width: 120 }} value={buildName} onChange={(e) => setBuildName(e.target.value)} placeholder="别名（可选）" />
                <button className="btn small primary" disabled={!buildImage.trim() || busy === 'build'} onClick={async () => {
                  setBusy('build');
                  try {
                    const r = await api('/templates/build', jsonInit('POST', { image: buildImage.trim(), name: buildName.trim() || undefined }));
                    toast(`构建已提交：${r.templateId}`);
                    setBuildImage(''); setBuildName('');
                    onRefresh();
                  } catch (e: any) { toast(e?.message ?? String(e), 'err'); }
                  finally { setBusy(''); }
                }}>构建</button>
              </span>
            </div>
          </div>
          <div className="card">
            {props.templates.length === 0 ? (
              <div className="empty-line">未获取到模板（检查 CubeAPI 连接）</div>
            ) : (
              props.templates.map((t) => {
                const d = templateDetails[t.id];
                return (
                  <div className="cell" key={t.id} style={{ flexWrap: 'wrap' }}>
                    <span className="cell-label" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
                      <span className="mono">{t.id}</span>
                      <span className="muted" style={{ fontSize: 12 }}>{d?.imageInfo ? String(d.imageInfo).slice(0, 88) : t.status || 'READY'}</span>
                    </span>
                    <span className="cell-value">
                      <input className="input small" style={{ width: 130 }} value={aliasDraft[t.id] ?? t.alias ?? ''} onChange={(e) => setAliasDraft((p) => ({ ...p, [t.id]: e.target.value }))} placeholder="设置别名" />
                      <button className="btn small" disabled={busy === 'alias'} onClick={async () => {
                        setBusy('alias');
                        try {
                          const a = (aliasDraft[t.id] ?? '').trim();
                          await api(`/templates/${encodeURIComponent(t.id)}/alias`, jsonInit('PUT', { alias: a || null }));
                          toast(a ? `别名已设为 ${a}` : '别名已清除');
                          await loadTemplateDetails();
                          onRefresh();
                        } catch (e: any) { toast(e?.message ?? String(e), 'err'); }
                        finally { setBusy(''); }
                      }}>保存别名</button>
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}

      {view === 'volumes' && (
        <>
          <div className="card">
            <div className="cell">
              <span className="cell-label"><span className="cell-title"><span>创建持久卷</span><span className="sub">POST /volumes；创建后在沙箱 Intelligence 页挂载</span></span></span>
              <span className="cell-value">
                <input className="input small" style={{ width: 180 }} value={newVolumeName} onChange={(e) => setNewVolumeName(e.target.value)} placeholder="卷名称（可选）" />
                <button className="btn small primary" disabled={busy === 'vol'} onClick={async () => {
                  setBusy('vol');
                  try {
                    const r = await api('/volumes', jsonInit('POST', { name: newVolumeName.trim() || undefined }));
                    toast('已创建卷 ' + r.volumeId);
                    setNewVolumeName('');
                    await loadVolumes();
                  } catch (e: any) { toast(e?.message ?? String(e), 'err'); }
                  finally { setBusy(''); }
                }}>创建</button>
              </span>
            </div>
          </div>
          <div className="card">
            {volumes.length === 0 ? (
              <div className="empty-line">暂无持久卷。持久卷可跨沙箱销毁保留数据。</div>
            ) : (
              volumes.map((v) => (
                <div className="cell" key={v.volumeId}>
                  <span className="cell-label"><span className="mono">{v.volumeId}</span><span className="muted">{v.name}</span></span>
                  <button className="icon-btn danger" title="Delete volume" onClick={async () => {
                    if (!confirm(`删除持久卷 ${v.volumeId}？请先销毁所有挂载它的沙箱。`)) return;
                    try { await api(`/volumes/${encodeURIComponent(v.volumeId)}`, { method: 'DELETE' }); toast('已删除'); await loadVolumes(); }
                    catch (e: any) { toast(e?.message ?? String(e), 'err'); }
                  }}><IconTrash size={14} /></button>
                </div>
              ))
            )}
          </div>
        </>
      )}

      {view === 'usage' && (
        <div className="gv-grid">
          {sandboxes.map((sb) => {
            const m = metrics[sb.id];
            return (
              <div className="stat-card" key={sb.id} onClick={() => onOpenSandbox(sb.id)} style={{ cursor: 'pointer' }}>
                <div className="stat-label"><span className={`dot ${sb.state}`} /> {sb.name}</div>
                <div className="stat-value" style={{ fontSize: 20 }}>{m ? `${m.vcpus ?? sb.vcpus ?? 2} vCPU` : sb.state}</div>
                <div className="stat-foot">
                  {m ? `CPU ${m.cpuPercent ?? '—'}% · 内存 ${m.memUsedMiB ?? '—'} / ${m.memTotalMiB ?? '—'} MiB` : `模板 ${sb.template || '—'}`}
                </div>
                {m?.memTotalMiB && (
                  <div className="meter"><div className="meter-fill" style={{ width: `${Math.min(100, (m.memUsedMiB / m.memTotalMiB) * 100)}%` }} /></div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {view === 'snapshots' && (
        <div className="ws-section" style={{ marginTop: 22 }}>Quick exec</div>
      )}
      {view === 'snapshots' && sandboxes.length > 0 && (
        <QuickExec sandboxes={sandboxes} toast={toast} />
      )}
    </div>
  );
}

function QuickExec({ sandboxes, toast }: { sandboxes: Sandbox[]; toast: ToastFn }) {
  const [target, setTarget] = useState(sandboxes[0]?.name || '');
  const [cmd, setCmd] = useState('uname -a');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!cmd.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ stdout: string; stderr: string; exitCode: number }>(
        `/sandboxes/${encodeURIComponent(target)}/exec`,
        jsonInit('POST', { cmd, cwd: '/workspace', timeoutMs: 30000 }),
      );
      setOut([r.stdout, r.stderr].filter(Boolean).join('\n') || `(exit ${r.exitCode})`);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <div className="cell">
        <span className="cell-label"><IconTerminal size={15} /> 在沙箱内执行命令</span>
        <span className="cell-value">
          <select className="cell-select" value={target} onChange={(e) => setTarget(e.target.value)}>
            {sandboxes.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
          </select>
        </span>
      </div>
      <div className="cell" style={{ flexWrap: 'wrap' }}>
        <input className="input mono" style={{ flex: 1 }} value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void run()} placeholder="uname -a" />
        <button className="btn small primary" disabled={busy} onClick={() => void run()}>{busy ? 'Running…' : 'Run'}</button>
      </div>
      {out && <pre className="setup-output" style={{ margin: '0 14px 14px' }}>{out}</pre>}
    </div>
  );
}
