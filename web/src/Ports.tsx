import { useCallback, useEffect, useState } from 'react';
import { api, jsonInit, type Sandbox } from './api';
import type { ToastFn } from './App';
import { IconExternal, IconTrash } from './ui';

interface PortUrl {
  port: number;
  host: string;
  url: string;
}

export default function Ports({ sandbox, toast, onChanged }: { sandbox: Sandbox; toast: ToastFn; onChanged: () => void }) {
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
    if (!Number.isInteger(n) || n <= 0 || n > 65535) return toast('请输入合法端口号', 'err');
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
          placeholder="沙箱内端口，如 8080"
          value={port}
          onChange={(e) => setPort(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void add()}
        />
        <button className="btn primary" onClick={() => void add()}>
          添加端口
        </button>
      </div>
      <div className="hint">
        把沙箱内运行的服务端口暴露出来，通过 CubeProxy 虚拟域名访问（<code>&lt;端口&gt;-&lt;沙箱ID&gt;.&lt;域名&gt;</code>）。
      </div>
      <div className="file-list">
        {urls.length === 0 && <div className="empty-line">还没有暴露端口。</div>}
        {urls.map((u) => (
          <div key={u.port} className="file-row" style={{ cursor: 'default' }}>
            <span className="mono" style={{ width: 56 }}>{u.port}</span>
            <span className="file-name mono muted">{u.host}</span>
            <a className="btn small" href={u.url} target="_blank" rel="noreferrer">
              <IconExternal /> 打开
            </a>
            <button className="icon-btn danger" title="移除" onClick={() => void remove(u.port)}>
              <IconTrash />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
