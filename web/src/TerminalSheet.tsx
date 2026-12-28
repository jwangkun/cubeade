import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { getStoredKey, type AgentItem, type Sandbox } from './api';
import { useI18n } from './i18n';

export default function TerminalSheet(props: {
  sandbox: Sandbox;
  agents: AgentItem[];
  initialAgent: string;
  initialCommand?: string;
  onResume: () => void;
  compact?: boolean;
  reconnectSignal?: number;
}) {
  const { sandbox: sb, agents } = props;
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [agentId, setAgentId] = useState(props.initialAgent || 'shell');
  const [custom, setCustom] = useState(props.initialCommand || '');
  const [cwd, setCwd] = useState('/workspace');
  const [nonce, setNonce] = useState(0);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'closed' | 'error'>('idle');
  const [error, setError] = useState('');
  const running = sb.state === 'running';
  const initialCommand = props.initialCommand;

  useEffect(() => {
    if (!hostRef.current) return;
    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: '"SF Mono", "JetBrains Mono", Menlo, Monaco, Consolas, monospace',
      lineHeight: 1.3,
      scrollback: 8000,
      theme: {
        background: '#0a0a0a',
        foreground: '#e8e8e8',
        cursor: '#f5f5f5',
        selectionBackground: '#333333',
        red: '#ff6b61',
        green: '#4ade80',
        yellow: '#facc15',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    termRef.current = term;
    fitRef.current = fit;
    requestAnimationFrame(() => {
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    });
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', rows: term.rows, cols: term.cols }));
      } catch {
        /* ignore */
      }
    });
    ro.observe(hostRef.current);
    const disposable = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data }));
    });
    return () => {
      disposable.dispose();
      ro.disconnect();
      wsRef.current?.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const term = termRef.current;
    if (!term) return;
    try {
      fitRef.current?.fit();
    } catch {
      /* ignore */
    }
    setStatus('connecting');
    setError('');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const qs = new URLSearchParams({ agent: agentId, cwd, cols: String(term.cols), rows: String(term.rows) });
    const initial = initialCommand || (agentId === 'custom' ? custom : '');
    if (initial.trim()) qs.set('command', initial.trim());
    const k = getStoredKey();
    if (k) qs.set('key', k);
    const ws = new WebSocket(`${proto}://${location.host}/ws/terminal/${encodeURIComponent(sb.id)}?${qs.toString()}`);
    wsRef.current = ws;
    const decoder = new TextDecoder();
    ws.onopen = () => setStatus('connected');
    ws.onmessage = (ev) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : decoder.decode(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'output') term.write(msg.data);
      else if (msg.type === 'ready') {
        setStatus('connected');
        term.focus();
      } else if (msg.type === 'exit') {
        term.writeln(`\r\n\x1b[90m· session ended (exit ${msg.code ?? 0})\x1b[0m`);
        setStatus('closed');
      } else if (msg.type === 'error') {
        setError(msg.message);
        setStatus('error');
        term.writeln(`\r\n\x1b[31m✗ ${msg.message}\x1b[0m`);
      }
    };
    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        setStatus((s) => (s === 'connected' ? 'closed' : s));
      }
    };
    ws.onerror = () => {
      setStatus('error');
      setError(t('无法连接到本地守护进程的终端通道', 'Cannot connect to the local daemon terminal channel'));
    };
    return () => {
      if (wsRef.current === ws) wsRef.current = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, agentId, cwd, nonce, sb.id, initialCommand, props.reconnectSignal]);

  const interrupt = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'interrupt' }));
  };

  if (props.compact) {
    return (
      <>
        <div className="term-bar compact">
          <select
            className="term-agent-select"
            value={agentId}
            title="agent"
            onChange={(e) => setAgentId(e.target.value)}
            disabled={!running}
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
            <option value="custom">{t('自定义', 'Custom')}</option>
          </select>
          <input
            className="term-cwd-input mono"
            value={cwd}
            title="working directory"
            onChange={(e) => setCwd(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && setNonce((n) => n + 1)}
          />
          <span className="spacer" />
          <span className={`term-status ${status}`}>
            {status === 'connected' ? t('已连接', 'connected') : status === 'connecting' ? t('连接中…', 'connecting…') : status === 'closed' ? t('已断开', 'closed') : status === 'error' ? t('连接失败', 'error') : ''}
          </span>
          <button className="term-mini-btn" onClick={interrupt} disabled={status !== 'connected'} title="Ctrl+C">
            Ctrl+C
          </button>
        </div>
        <div className="term-box compact">
          <div className="term-host-wrap">
            <div className="term-host" ref={hostRef} />
            {!running && (
              <div className="term-overlay">
                <div className="term-overlay-card">
                  <div className="term-overlay-title">{t(`沙箱当前${sb.state === 'paused' ? '已暂停' : sb.state === 'creating' ? '创建中' : '未运行'}`, sb.state === 'paused' ? 'Sandbox is paused' : sb.state === 'creating' ? 'Sandbox is being created' : 'Sandbox is not running')}</div>
                  <p>{t('恢复运行后即可打开终端，沙箱内的进程与文件会保留。', 'Resume the sandbox to open a terminal; processes and files inside are preserved.')}</p>
                  {sb.state !== 'creating' && (
                    <button className="btn primary" onClick={props.onResume}>{t('恢复沙箱运行', 'Resume sandbox')}</button>
                  )}
                </div>
              </div>
            )}
            {running && status === 'error' && error && (
              <div className="term-overlay">
                <div className="term-overlay-card">
                  <div className="term-overlay-title err">{t('终端连接失败', 'Terminal connection failed')}</div>
                  <p>{error}</p>
                  <button className="btn" onClick={() => setNonce((n) => n + 1)}>{t('重试', 'Retry')}</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="term-bar">
        <div className="seg">
          {agents.map((a) => (
            <button key={a.id} className={`seg-btn ${agentId === a.id ? 'active' : ''}`} onClick={() => setAgentId(a.id)} disabled={!running}>
              {a.label}
            </button>
          ))}
          <button className={`seg-btn ${agentId === 'custom' ? 'active' : ''}`} onClick={() => setAgentId('custom')} disabled={!running}>
            {t('自定义', 'Custom')}
          </button>
        </div>
        {agentId === 'custom' && (
          <input
            className="input small"
            style={{ width: 170 }}
            placeholder={t('命令，如 python3 -i', 'Command, e.g. python3 -i')}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && setNonce((n) => n + 1)}
          />
        )}
        <input
          className="input small mono"
          style={{ width: 140 }}
          value={cwd}
          title="working directory"
          onChange={(e) => setCwd(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && setNonce((n) => n + 1)}
        />
        <span className="spacer" />
        <span className={`term-status ${status}`}>
          {status === 'connected' ? t('已连接', 'Connected') : status === 'connecting' ? t('连接中…', 'Connecting…') : status === 'closed' ? t('已断开', 'Disconnected') : status === 'error' ? t('连接失败', 'Failed') : ''}
        </span>
        <button className="btn small" onClick={interrupt} disabled={status !== 'connected'} title="Ctrl+C">
          Ctrl+C
        </button>
        <button className="btn small" onClick={() => setNonce((n) => n + 1)} disabled={!running}>
          {t('重连', 'Reconnect')}
        </button>
      </div>

      <div className="term-box">
        <div className="term-host-wrap">
          <div className="term-host" ref={hostRef} />
          {!running && (
            <div className="term-overlay">
              <div className="term-overlay-card">
                <div className="term-overlay-title">{t(`沙箱当前${sb.state === 'paused' ? '已暂停' : sb.state === 'creating' ? '创建中' : '未运行'}`, sb.state === 'paused' ? 'Sandbox is paused' : sb.state === 'creating' ? 'Sandbox is being created' : 'Sandbox is not running')}</div>
                <p>{t('恢复运行后即可打开终端，沙箱内的进程与文件会保留。', 'Resume the sandbox to open a terminal; processes and files inside are preserved.')}</p>
                {sb.state !== 'creating' && (
                  <button className="btn primary" onClick={props.onResume}>
                    {t('恢复沙箱运行', 'Resume sandbox')}
                  </button>
                )}
              </div>
            </div>
          )}
          {running && status === 'error' && error && (
            <div className="term-overlay">
              <div className="term-overlay-card">
                <div className="term-overlay-title err">{t('终端连接失败', 'Terminal connection failed')}</div>
                <p>{error}</p>
                <button className="btn" onClick={() => setNonce((n) => n + 1)}>
                  {t('重试', 'Retry')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
