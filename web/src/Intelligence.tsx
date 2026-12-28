import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, getStoredKey, setStoredKey } from './api';
import type { ToastFn } from './App';
import { IconCopy, IconCheck, IconTrash } from './ui';

interface KeyItem {
  id: string;
  name: string;
  prefix: string;
  key?: string;
  createdAt: string;
  lastUsedAt?: string;
  revoked?: boolean;
}

export default function Intelligence(props: { toast: ToastFn }) {
  const { toast } = props;
  const [globalPrompt, setGlobalPrompt] = useState('');
  const [copied, setCopied] = useState('');
  const [keys, setKeys] = useState<KeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState('Claude Code');
  const [createdKey, setCreatedKey] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const [g, k] = await Promise.all([
        api<{ prompt: string }>('/agent-prompt'),
        api<KeyItem[]>('/keys'),
      ]);
      setGlobalPrompt(g.prompt);
      setKeys(k);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      toast('已复制到剪贴板');
      setTimeout(() => setCopied(''), 1600);
    } catch {
      toast('复制失败', 'err');
    }
  };

  const createKey = async () => {
    setBusy('create');
    try {
      const r = await api<KeyItem>('/keys', jsonInit('POST', { name: newKeyName.trim() || 'Agent' }));
      setCreatedKey(r.key || '');
      setStoredKey(r.key || '');
      toast('已创建 API Key，当前浏览器已自动授权');
      await load();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally { setBusy(''); }
  };

  const revoke = async (id: string) => {
    if (!confirm('撤销这个 API Key？使用该 Key 的 Agent 会立即失去访问权限。')) return;
    try {
      await api(`/keys/${id}`, { method: 'DELETE' });
      if (getStoredKey()) setStoredKey('');
      toast('已撤销');
      await load();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  return (
    <div className="gv-page">
      <div className="gv-head">
        <div>
          <h1>智能</h1>
          <p className="muted">让本地 Agent（Claude Code / Codex / 任意 Agent）安全接入并管理 CubeADE 沙箱。</p>
        </div>
      </div>

      <div className="banner">
        创建访问 Key 后，把下面的提示词粘给你的本地 Agent；提示词里会带上当前访问令牌与完整 CLI / HTTP API，Agent 只能凭 Key 操作沙箱，避免本地服务被无权限访问。
      </div>

      <div className="gv-section-title">1. 全局集群管理提示词</div>
      <div className="card">
        <div className="cell">
          <span className="cell-label">
            <span className="cell-title"><span>管理整个沙箱集群</span><span className="sub">列出、创建、暂停、执行、文件同步、快照、桌面接管等全部能力</span></span>
          </span>
          <span className="cell-value">
            <button className="btn small primary" onClick={() => void copy('global', globalPrompt)} disabled={!globalPrompt}>
              {copied === 'global' ? <IconCheck size={13} /> : <IconCopy size={13} />}
              {copied === 'global' ? '已复制' : '复制提示词'}
            </button>
          </span>
        </div>
      </div>

      <div className="gv-section-title">2. API Key（授权）</div>
      <div className="card">
        <div className="cell">
          <span className="cell-label"><span className="cell-title"><span>创建新 Key</span><span className="sub">生成后仅展示一次，请立即保存并配置到 Agent 环境 CUBEADE_KEY</span></span></span>
          <span className="cell-value">
            <input className="input small" style={{ width: 150 }} value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)} placeholder="Agent 名称" />
            <button className="btn small primary" disabled={busy === 'create'} onClick={() => void createKey()}>
              {busy === 'create' ? '创建中…' : '创建 Key'}
            </button>
          </span>
        </div>
        {createdKey && (
          <div className="cell" style={{ background: '#f0f7ff' }}>
            <span className="cell-label mono"><code>{createdKey}</code></span>
            <button className="btn small" onClick={() => void copy('created', `export CUBEADE_KEY=${createdKey}`)}>
              {copied === 'created' ? <IconCheck size={13} /> : <IconCopy size={13} />} 复制环境变量
            </button>
          </div>
        )}
        {keys.length === 0 ? (
          <div className="empty-line">尚未创建 Key，当前本机处于开放模式。建议创建 Key 后再把提示词交给 Agent。</div>
        ) : (
          keys.map((k) => (
            <div className="cell" key={k.id}>
              <span className="cell-label">
                <span>{k.name}</span>
                <span className="mono muted" style={{ fontSize: 12 }}>{k.prefix}…</span>
                {k.revoked && <span className="state-pill stopped">revoked</span>}
                {getStoredKey() && getStoredKey().startsWith(k.prefix) && !k.revoked && <span className="state-pill running">当前浏览器</span>}
              </span>
              <span className="cell-value">
                <span className="muted" style={{ fontSize: 12 }}>{k.lastUsedAt ? `最近使用 ${new Date(k.lastUsedAt).toLocaleString('zh-CN')}` : '未使用'}</span>
                {!k.revoked && <button className="icon-btn danger" title="Revoke" onClick={() => void revoke(k.id)}><IconTrash size={14} /></button>}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="hint">
        提示：本地 Agent 拿到 Key 后设置 <code>export CUBEADE_KEY=cba_…</code> 即可使用全部 <code>cubeade</code> CLI 命令和 daemon HTTP API；没有有效 Key 的请求会被拒绝（401）。
      </div>
    </div>
  );
}
