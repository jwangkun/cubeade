import { useState } from 'react';
import { api, jsonInit, type Config } from './api';
import type { ToastFn } from './App';

export default function SettingsModal(props: {
  config: Config;
  health: any;
  onClose: () => void;
  onSaved: () => void;
  toast: ToastFn;
}) {
  const { config, health, onClose, onSaved, toast } = props;
  const [form, setForm] = useState<Config>({ ...config });
  const [agentEnvText, setAgentEnvText] = useState(JSON.stringify(config.agentEnv ?? {}, null, 2));
  const [busy, setBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState<string>('');

  const set = (k: keyof Config, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    setBusy(true);
    try {
      let agentEnv: Record<string, string> = {};
      if (agentEnvText.trim()) {
        try {
          agentEnv = JSON.parse(agentEnvText);
        } catch {
          throw new Error('agentEnv 不是合法的 JSON');
        }
      }
      const patch: any = { ...form, agentEnv };
      if (patch.apiKey === '••••••••') delete patch.apiKey;
      await api('/config', jsonInit('PUT', patch));
      toast('连接设置已保存');
      onSaved();
      onClose();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTestBusy(true);
    setTestResult('');
    try {
      // Save first so the daemon rebuilds the provider with the new settings.
      const patch: any = { ...form };
      if (patch.apiKey === '••••••••') delete patch.apiKey;
      await api('/config', jsonInit('PUT', patch));
      const h = await api('/health');
      if (h.provider === 'mock') setTestResult('✓ 当前离线演示模式（mock）');
      else if (h.cube?.ok) setTestResult('✓ CubeAPI 连接成功');
      else setTestResult('✗ 连接失败：' + String(h.cube?.detail ?? ''));
      onSaved();
    } catch (e: any) {
      setTestResult('✗ ' + (e?.message ?? String(e)));
    } finally {
      setTestBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal wide">
        <div className="modal-head">
          <h2>连接设置</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>
        <div className="modal-body">
          <div className="field">
            <label className="checkbox-label">
              <input type="checkbox" checked={form.mock} onChange={(e) => set('mock', e.target.checked)} />
              离线演示模式（mock，不连接 CubeSandbox，沙箱用本机文件夹模拟）
            </label>
          </div>
          <div className="field-row">
            <div className="field" style={{ flex: 2 }}>
              <label>CubeAPI 地址</label>
              <input className="input" value={form.apiUrl} onChange={(e) => set('apiUrl', e.target.value)} placeholder="http://<cubeapi-host>:3000" />
            </div>
            <div className="field">
              <label>API Key（可选）</label>
              <input className="input" type="password" value={form.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder="Bearer key" />
            </div>
          </div>
          <div className="field-row">
            <div className="field" style={{ flex: 2 }}>
              <label>默认模板 ID</label>
              <input className="input" value={form.templateId} onChange={(e) => set('templateId', e.target.value)} placeholder="tpl-xxxx / 模板 alias" />
            </div>
            <div className="field">
              <label>CubeProxy 节点 IP（可选）</label>
              <input className="input" value={form.proxyNodeIp} onChange={(e) => set('proxyNodeIp', e.target.value)} placeholder="远程访问时填" />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>Proxy HTTP 端口</label>
              <input className="input" type="number" value={form.proxyPort} onChange={(e) => set('proxyPort', Number(e.target.value))} />
            </div>
            <div className="field">
              <label>数据面协议</label>
              <select className="input" value={form.proxyScheme} onChange={(e) => set('proxyScheme', e.target.value)}>
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            </div>
            <div className="field">
              <label>沙箱域名后缀</label>
              <input className="input" value={form.sandboxDomain} onChange={(e) => set('sandboxDomain', e.target.value)} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>默认空闲自动暂停（分钟）</label>
              <input className="input" type="number" min={0} value={form.defaultAutoSuspendMinutes} onChange={(e) => set('defaultAutoSuspendMinutes', Number(e.target.value))} />
            </div>
            <div className="field">
              <label>默认最长运行时间（分钟，-1 = 不限）</label>
              <input className="input" type="number" min={-1} value={form.defaultMaxRunMinutes} onChange={(e) => set('defaultMaxRunMinutes', Number(e.target.value))} />
            </div>
          </div>
          <div className="field">
            <label>注入沙箱的环境变量（JSON，例如 agent 用的 API Key）</label>
            <textarea className="input mono" rows={4} value={agentEnvText} onChange={(e) => setAgentEnvText(e.target.value)} placeholder='{ "ANTHROPIC_API_KEY": "sk-ant-..." }' />
            <div className="hint">仅在创建新沙箱时注入。不要在这里保存你不愿交给沙箱的凭证。</div>
          </div>
          {testResult && <div className={`banner ${testResult.startsWith('✓') ? 'ok' : 'err'}`}>{testResult}</div>}
          {health?.provider && (
            <div className="hint">
              当前守护进程使用：{health.provider === 'mock' ? 'mock' : 'CubeSandbox'} · {health.provider === 'cube' && health.cube?.ok ? 'CubeAPI 正常' : ''}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={test} disabled={testBusy || busy}>
            {testBusy ? '测试中…' : '保存并测试连接'}
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
