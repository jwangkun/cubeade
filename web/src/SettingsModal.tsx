import { useState } from 'react';
import { api, jsonInit, type Config } from './api';
import type { ToastFn } from './App';
import { useI18n } from './i18n';

export default function SettingsModal(props: {
  config: Config;
  health: any;
  onClose: () => void;
  onSaved: () => void;
  toast: ToastFn;
}) {
  const { config, health, onClose, onSaved, toast } = props;
  const { t, prefs, setPrefs } = useI18n();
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
          throw new Error(t('agentEnv 不是合法的 JSON', 'agentEnv is not valid JSON'));
        }
      }
      const patch: any = { ...form, agentEnv };
      if (patch.apiKey === '••••••••') delete patch.apiKey;
      await api('/config', jsonInit('PUT', patch));
      toast(t('连接设置已保存', 'Connection settings saved'));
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
      if (h.provider === 'mock') setTestResult(t('✓ 当前离线演示模式（mock）', '✓ Currently in offline demo mode (mock)'));
      else if (h.cube?.ok) setTestResult(t('✓ CubeAPI 连接成功', '✓ CubeAPI connection OK'));
      else setTestResult(t('✗ 连接失败：', '✗ Connection failed: ') + String(h.cube?.detail ?? ''));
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
          <h2>{t('设置', 'Settings')}</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>
        <div className="modal-body">
          <div className="settings-sec">{t('通用', 'General')}</div>
          <div className="field-row">
            <div className="field">
              <label>{t('界面语言', 'Language')}</label>
              <div className="seg">
                <button className={`seg-btn ${prefs.lang === 'zh' ? 'active' : ''}`} onClick={() => setPrefs({ lang: 'zh' })}>
                  简体中文
                </button>
                <button className={`seg-btn ${prefs.lang === 'en' ? 'active' : ''}`} onClick={() => setPrefs({ lang: 'en' })}>
                  English
                </button>
              </div>
            </div>
            <div className="field">
              <label>{t('界面选项', 'Interface')}</label>
              <label className="checkbox-label">
                <input type="checkbox" checked={prefs.navLabels} onChange={(e) => setPrefs({ navLabels: e.target.checked })} />
                {t('侧边栏显示文字标签', 'Show text labels in the sidebar')}
              </label>
              <label className="checkbox-label">
                <input type="checkbox" checked={prefs.absoluteTime} onChange={(e) => setPrefs({ absoluteTime: e.target.checked })} />
                {t('时间显示完整日期', 'Show absolute timestamps')}
              </label>
            </div>
          </div>
          <div className="hint">{t('语言与界面偏好保存在当前浏览器，切换后立即生效。', 'Language and interface preferences are stored in this browser and apply instantly.')}</div>

          <div className="settings-sec">{t('连接', 'Connection')}</div>
          <div className="field">
            <label className="checkbox-label">
              <input type="checkbox" checked={form.mock} onChange={(e) => set('mock', e.target.checked)} />
              {t('离线演示模式（mock，不连接 CubeSandbox，沙箱用本机文件夹模拟）', 'Offline demo mode (mock: no CubeSandbox connection, sandboxes are simulated with local folders)')}
            </label>
          </div>
          <div className="field-row">
            <div className="field" style={{ flex: 2 }}>
              <label>{t('CubeAPI 地址', 'CubeAPI URL')}</label>
              <input className="input" value={form.apiUrl} onChange={(e) => set('apiUrl', e.target.value)} placeholder="http://<cubeapi-host>:3000" />
            </div>
            <div className="field">
              <label>{t('API Key（可选）', 'API Key (optional)')}</label>
              <input className="input" type="password" value={form.apiKey} onChange={(e) => set('apiKey', e.target.value)} placeholder="Bearer key" />
            </div>
          </div>
          <div className="field-row">
            <div className="field" style={{ flex: 2 }}>
              <label>{t('默认模板 ID', 'Default template ID')}</label>
              <input className="input" value={form.templateId} onChange={(e) => set('templateId', e.target.value)} placeholder={t('tpl-xxxx / 模板 alias', 'tpl-xxxx / template alias')} />
            </div>
            <div className="field">
              <label>{t('CubeProxy 节点 IP（可选）', 'CubeProxy node IP (optional)')}</label>
              <input className="input" value={form.proxyNodeIp} onChange={(e) => set('proxyNodeIp', e.target.value)} placeholder={t('远程访问时填', 'Required for remote access')} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>{t('Proxy HTTP 端口', 'Proxy HTTP port')}</label>
              <input className="input" type="number" value={form.proxyPort} onChange={(e) => set('proxyPort', Number(e.target.value))} />
            </div>
            <div className="field">
              <label>{t('数据面协议', 'Data-plane scheme')}</label>
              <select className="input" value={form.proxyScheme} onChange={(e) => set('proxyScheme', e.target.value)}>
                <option value="http">http</option>
                <option value="https">https</option>
              </select>
            </div>
            <div className="field">
              <label>{t('沙箱域名后缀', 'Sandbox domain suffix')}</label>
              <input className="input" value={form.sandboxDomain} onChange={(e) => set('sandboxDomain', e.target.value)} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>{t('默认空闲自动暂停（分钟）', 'Default idle auto-suspend (minutes)')}</label>
              <input className="input" type="number" min={0} value={form.defaultAutoSuspendMinutes} onChange={(e) => set('defaultAutoSuspendMinutes', Number(e.target.value))} />
            </div>
            <div className="field">
              <label>{t('默认最长运行时间（分钟，-1 = 不限）', 'Default max runtime (minutes, -1 = unlimited)')}</label>
              <input className="input" type="number" min={-1} value={form.defaultMaxRunMinutes} onChange={(e) => set('defaultMaxRunMinutes', Number(e.target.value))} />
            </div>
          </div>
          <div className="field">
            <label>{t('注入沙箱的环境变量（JSON，例如 agent 用的 API Key）', 'Environment variables injected into sandboxes (JSON, e.g. API keys for agents)')}</label>
            <textarea className="input mono" rows={4} value={agentEnvText} onChange={(e) => setAgentEnvText(e.target.value)} placeholder='{ "ANTHROPIC_API_KEY": "sk-ant-..." }' />
            <div className="hint">{t('仅在创建新沙箱时注入。不要在这里保存你不愿交给沙箱的凭证。', 'Only injected when creating new sandboxes. Do not store credentials here that you would not hand to a sandbox.')}</div>
          </div>
          {testResult && <div className={`banner ${testResult.startsWith('✓') ? 'ok' : 'err'}`}>{testResult}</div>}
          {health?.provider && (
            <div className="hint">
              {t('当前守护进程使用：', 'Current daemon provider: ')}
              {health.provider === 'mock' ? 'mock' : 'CubeSandbox'}
              {health.provider === 'cube' && health.cube?.ok ? t(' · CubeAPI 正常', ' · CubeAPI OK') : ''}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={test} disabled={testBusy || busy}>
            {testBusy ? t('测试中…', 'Testing…') : t('保存并测试连接', 'Save & test connection')}
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('取消', 'Cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={busy}>
            {busy ? t('保存中…', 'Saving…') : t('保存', 'Save')}
          </button>
        </div>
      </div>
    </div>
  );
}
