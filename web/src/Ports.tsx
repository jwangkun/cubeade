import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, type Sandbox } from './api';
import type { ToastFn } from './App';
import { useI18n } from './i18n';
import { IconExternal, IconTrash } from './ui';

interface PortUrl {
  port: number;
  host: string;
  url: string;
}

export default function Ports({ sandbox, toast, onChanged }: { sandbox: Sandbox; toast: ToastFn; onChanged: () => void }) {
  const { t } = useI18n();
  const [urls, setUrls] = useState<PortUrl[]>([]);
  const [port, setPort] = useState('');

  const load = useCallback(async () => {
    try {
      setUrls(await api<PortUrl[]>(`/sandboxes/${sandbox.id}/ports`));
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  }, [sandbox.id, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    const n = Number(port);
    if (!Number.isInteger(n) || n <= 0 || n > 65535) return toast(t('请输入合法端口号', 'Enter a valid port number'), 'err');
    try {
      const next = await api<PortUrl[]>(`/sandboxes/${sandbox.id}/ports`, jsonInit('POST', { port: n }));
      setUrls(next);
      setPort('');
      onChanged();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  const remove = async (p: number) => {
    try {
      const next = sandbox.ports.filter((x) => x !== p);
      await api(`/sandboxes/${sandbox.id}`, jsonInit('PATCH', { ports: next }));
      setUrls((u) => u.filter((x) => x.port !== p));
      onChanged();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    }
  };

  return (
    <>
      <div className="toolbar">
        <input
          className="input"
          placeholder={t('沙箱内端口，如 8080', 'Port inside the sandbox, e.g. 8080')}
          value={port}
          onChange={(e) => setPort(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
        <button className="btn primary" onClick={() => void add()}>
          {t('添加端口', 'Add port')}
        </button>
      </div>
      <div className="hint">
        {t('把沙箱内运行的服务端口暴露出来，通过 CubeProxy 虚拟域名访问（', 'Expose a service port running inside the sandbox and reach it via the CubeProxy virtual host (')}<code>&lt;port&gt;-&lt;sandboxID&gt;.&lt;domain&gt;</code>{t('）。', ').')}
      </div>
      <div className="file-list">
        {urls.length === 0 && <div className="empty-line">{t('还没有暴露端口。', 'No exposed ports yet.')}</div>}
        {urls.map((u) => (
          <div key={u.port} className="file-row" style={{ cursor: 'default' }}>
            <span className="mono" style={{ width: 56 }}>{u.port}</span>
            <span className="file-name mono muted">{u.host}</span>
            <a className="btn small" href={u.url} target="_blank" rel="noreferrer">
              <IconExternal /> {t('打开', 'Open')}
            </a>
            <button className="icon-btn danger" title={t('移除', 'Remove')} onClick={() => void remove(u.port)}>
              <IconTrash />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
