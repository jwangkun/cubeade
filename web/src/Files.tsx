import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtBytes, type FileItem, type Sandbox } from './api';
import type { ToastFn } from './App';
import { useI18n } from './i18n';
import { uiConfirm, uiPrompt } from './dialog';
import { IconUpload, IconDownload, IconTrash, IconRefresh } from './ui';

export default function Files({ sandbox, toast }: { sandbox: Sandbox; toast: ToastFn }) {
  const { t } = useI18n();
  const [path, setPath] = useState('/workspace');
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ path: string; content: string | null; size: number; editing: boolean; draft: string; saving: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const running = sandbox.state === 'running';

  const load = useCallback(
    async (p: string) => {
      setLoading(true);
      setError('');
      try {
        const list = await api<FileItem[]>(`/sandboxes/${sandbox.id}/files?path=${encodeURIComponent(p)}`);
        setItems(list);
        setPath(p);
      } catch (e: any) {
        setError(e?.message ?? String(e));
        setItems([]);
      } finally {
        setLoading(false);
      }
    },
    [sandbox.id],
  );

  useEffect(() => {
    if (running) void load('/workspace');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sandbox.id, sandbox.state]);

  const crumbs = useMemo(() => {
    const parts = path.split('/').filter(Boolean);
    const out: { name: string; path: string }[] = [{ name: '/', path: '/' }];
    let acc = '';
    for (const p of parts) {
      acc += '/' + p;
      out.push({ name: p, path: acc });
    }
    return out;
  }, [path]);

  const openFile = async (item: FileItem) => {
    try {
      const res = await fetch(`/api/sandboxes/${sandbox.id}/files/content?path=${encodeURIComponent(item.path)}`);
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const head = await blob.slice(0, 1024).arrayBuffer();
      const isBinary = new Uint8Array(head).includes(0);
      if (blob.size > 512 * 1024 || isBinary) {
        setPreview({ path: item.path, content: null, size: blob.size, editing: false, draft: '', saving: false });
      } else {
        const text = await blob.text();
        setPreview({ path: item.path, content: text, size: blob.size, editing: false, draft: text, saving: false });
      }
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const download = async (item: FileItem) => {
    try {
      const res = await fetch(`/api/sandboxes/${sandbox.id}/files/content?path=${encodeURIComponent(item.path)}`);
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = item.name;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const upload = async (file: File) => {
    try {
      const res = await fetch(`/api/sandboxes/${sandbox.id}/files/content?path=${encodeURIComponent(path.replace(/\/$/, '') + '/' + file.name)}`, {
        method: 'PUT',
        body: file,
      });
      if (!res.ok) throw new Error(await res.text());
      toast(t(`已上传 ${file.name}`, `Uploaded ${file.name}`));
      void load(path);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const mkdir = async () => {
    const name = await uiPrompt(t('新文件夹名称', 'New folder name'));
    if (!name) return;
    try {
      await api(`/sandboxes/${sandbox.id}/files/mkdir`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: path.replace(/\/$/, '') + '/' + name }),
      });
      void load(path);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const remove = async (item: FileItem) => {
    if (!await uiConfirm(t(`删除 ${item.path}？`, `Delete ${item.path}?`))) return;
    try {
      await api(`/sandboxes/${sandbox.id}/files?path=${encodeURIComponent(item.path)}`, { method: 'DELETE' });
      if (preview?.path === item.path) setPreview(null);
      void load(path);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const saveDraft = async () => {
    if (!preview) return;
    setPreview({ ...preview, saving: true });
    try {
      const res = await fetch(`/api/sandboxes/${sandbox.id}/files/content?path=${encodeURIComponent(preview.path)}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: preview.draft,
      });
      if (!res.ok) throw new Error(await res.text());
      setPreview({ ...preview, content: preview.draft, editing: false, saving: false, size: new Blob([preview.draft]).size });
      toast(t('已保存', 'Saved'));
      void load(path);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
      setPreview({ ...preview, saving: false });
    }
  };

  if (!running) {
    return <div className="empty-line">{t('沙箱当前未运行，恢复到运行状态后即可浏览文件。', 'The sandbox is not running. Resume it to browse files.')}</div>;
  }

  return (
    <>
      <div className="toolbar">
        <div className="crumbs">
          {crumbs.map((c, i) => (
            <span key={c.path}>
              {i > 0 && <span className="crumb-sep">/</span>}
              <button className="crumb" onClick={() => void load(c.path)}>
                {c.name}
              </button>
            </span>
          ))}
        </div>
        <input
          ref={fileInput}
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = '';
          }}
        />
        <button className="btn small" onClick={() => fileInput.current?.click()}>
          <IconUpload /> {t('上传', 'Upload')}
        </button>
        <button className="btn small" onClick={mkdir}>
          {t('新建文件夹', 'New folder')}
        </button>
        <button className="btn small" onClick={() => void load(path)} title={t('刷新', 'Refresh')}>
          <IconRefresh />
        </button>
      </div>

      {error && <div className="banner err">{error}</div>}

      <div className="file-list">
        {path !== '/' && (
          <div className="file-row" onClick={() => void load(path.split('/').slice(0, -1).join('/') || '/')}>
            <span className="file-icon">↩</span>
            <span className="file-name muted">..</span>
          </div>
        )}
        {loading && <div className="empty-line">{t('加载中…', 'Loading…')}</div>}
        {!loading && items.length === 0 && <div className="empty-line">{t('空目录', 'Empty directory')}</div>}
        {items.map((it) => (
          <div key={it.path} className="file-row" onClick={() => (it.isDir ? void load(it.path) : void openFile(it))}>
            <span className="file-icon">{it.isDir ? '▸' : '·'}</span>
            <span className="file-name">{it.name}{it.isDir ? '/' : ''}</span>
            <span className="file-size">{it.isDir ? '' : fmtBytes(it.size)}</span>
            <span className="file-actions" onClick={(e) => e.stopPropagation()}>
              {!it.isDir && (
                <button className="icon-btn" title={t('下载', 'Download')} onClick={() => void download(it)}>
                  <IconDownload />
                </button>
              )}
              <button className="icon-btn danger" title={t('删除', 'Delete')} onClick={() => void remove(it)}>
                <IconTrash />
              </button>
            </span>
          </div>
        ))}
      </div>

      {preview && (
        <div className="card">
          <div className="preview-head">
            <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{preview.path}</span>
            <span className="muted">{fmtBytes(preview.size)}</span>
            {preview.content !== null && !preview.editing && (
              <button className="btn small" onClick={() => setPreview({ ...preview, editing: true, draft: preview.content ?? '' })}>
                {t('编辑', 'Edit')}
              </button>
            )}
            {preview.editing && (
              <>
                <button className="btn small primary" onClick={() => void saveDraft()} disabled={preview.saving}>
                  {preview.saving ? t('保存中…', 'Saving…') : t('保存', 'Save')}
                </button>
                <button className="btn small" onClick={() => setPreview({ ...preview, editing: false, draft: preview.content ?? '' })} disabled={preview.saving}>
                  {t('取消', 'Cancel')}
                </button>
              </>
            )}
            <button className="icon-btn" onClick={() => setPreview(null)} title={t('关闭', 'Close')}>
              ✕
            </button>
          </div>
          {preview.content === null ? (
            <div className="preview-body">{t('二进制或过大的文件，请下载后查看。', 'Binary or too-large file — download it to view.')}</div>
          ) : preview.editing ? (
            <textarea className="preview-edit" value={preview.draft} onChange={(e) => setPreview({ ...preview, draft: e.target.value })} spellCheck={false} />
          ) : (
            <pre className="preview-body">{preview.content}</pre>
          )}
        </div>
      )}
    </>
  );
}
