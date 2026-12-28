import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, type Sandbox, type SnapshotItem } from './api';
import type { ToastFn } from './App';
import { IconRefresh, IconTrash } from './ui';

export default function Snapshots({ sandbox, toast, onChanged }: { sandbox: Sandbox; toast: ToastFn; onChanged: () => void }) {
  const [list, setList] = useState<SnapshotItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setList(await api<SnapshotItem[]>('/snapshots'));
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy('create');
    try {
      const snapName = name.trim() || `${sandbox.name}-${new Date().toISOString().slice(5, 16).replace(/[:T]/g, '')}`;
      const r = await api(`/sandboxes/${sandbox.id}/snapshots`, jsonInit('POST', { name: snapName }));
      toast(`快照已创建：${r.snapshotId}`);
      setName('');
      await load();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy('');
    }
  };

  const rollback = async (s: SnapshotItem) => {
    if (!confirm(`将沙箱「${sandbox.name}」回滚到快照 ${s.name || s.snapshotId}？当前未保存的状态会丢失。`)) return;
    setBusy('rollback:' + s.snapshotId);
    try {
      await api(`/sandboxes/${sandbox.id}/rollback`, jsonInit('POST', { snapshotId: s.snapshotId }));
      toast('已回滚');
      onChanged();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy('');
    }
  };

  const remove = async (s: SnapshotItem) => {
    if (!confirm(`删除快照 ${s.name || s.snapshotId}？`)) return;
    setBusy('rm:' + s.snapshotId);
    try {
      await api(`/snapshots/${encodeURIComponent(s.snapshotId)}`, { method: 'DELETE' });
      toast('快照已删除');
      await load();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <div className="toolbar">
        <input className="input" placeholder="快照名称（可选）" value={name} onChange={(e) => setName(e.target.value)} disabled={sandbox.state !== 'running'} />
        <button className="btn primary" onClick={create} disabled={busy !== '' || sandbox.state !== 'running'}>
          {busy === 'create' ? '创建中…' : '创建快照'}
        </button>
        <button className="btn small" onClick={() => void load()} title="刷新">
          <IconRefresh />
        </button>
      </div>
      {sandbox.state !== 'running' && <div className="hint">沙箱运行中才能创建快照。</div>}
      <div className="file-list">
        {loading && <div className="empty-line">加载中…</div>}
        {!loading && list.length === 0 && <div className="empty-line">还没有快照。快照保存沙箱磁盘状态，可随时回滚。</div>}
        {!loading &&
          list.map((s) => {
            const mine = s.sandboxId === sandbox.id;
            return (
              <div key={s.snapshotId} className="file-row" style={{ cursor: 'default' }}>
                <span className="file-icon">◉</span>
                <span className="file-name">
                  {s.name || <span className="muted">未命名</span>}
                  {mine && <span className="muted"> · 当前沙箱</span>}
                  <span className="mono muted" style={{ marginLeft: 8 }}>{s.snapshotId.slice(0, 16)}</span>
                </span>
                <span className="file-size">{s.createdAt ? new Date(s.createdAt).toLocaleString() : '—'}</span>
                {mine && (
                  <button className="btn small" disabled={busy !== ''} onClick={() => void rollback(s)}>
                    回滚
                  </button>
                )}
                <button className="icon-btn danger" title="删除快照" disabled={busy !== ''} onClick={() => void remove(s)}>
                  <IconTrash />
                </button>
              </div>
            );
          })}
      </div>
    </>
  );
}
