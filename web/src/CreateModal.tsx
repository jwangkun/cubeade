import { useMemo, useState } from 'react';
import { api, jsonInit, type Config, type Sandbox, type TemplateItem } from './api';
import { useI18n } from './i18n';

function suggestName(): string {
  const a = ['swift', 'calm', 'bright', 'lunar', 'amber', 'quiet', 'rapid', 'noble', 'vivid', 'polar', 'cobalt', 'misty'];
  const n = ['falcon', 'otter', 'maple', 'harbor', 'comet', 'willow', 'cedar', 'ridge', 'ember', 'delta', 'orbit', 'pine'];
  return `${a[Math.floor(Math.random() * a.length)]}-${n[Math.floor(Math.random() * n.length)]}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export default function CreateModal(props: {
  config: Config;
  templates: TemplateItem[];
  onClose: () => void;
  onCreated: (rec: Sandbox) => void;
}) {
  const { config, templates, onClose, onCreated } = props;
  const { t } = useI18n();
  const [name, setName] = useState(useMemo(suggestName, []));
  const [template, setTemplate] = useState(config.templateId || templates[0]?.alias || templates[0]?.id || '');
  const [vcpus, setVcpus] = useState(4);
  const [memGiB, setMemGiB] = useState(8);
  const [rootfs, setRootfs] = useState('');
  const [autoSuspend, setAutoSuspend] = useState(config.defaultAutoSuspendMinutes);
  const [maxRun, setMaxRun] = useState(config.defaultMaxRunMinutes);
  const [allowInternet, setAllowInternet] = useState(true);
  const [allowPublic, setAllowPublic] = useState(true);
  const [allowOut, setAllowOut] = useState('');
  const [denyOut, setDenyOut] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const rec = await api<Sandbox>('/sandboxes', jsonInit('POST', {
        name: name.trim(),
        template: template || undefined,
        vcpus,
        memMiB: memGiB * 1024,
        rootfsSize: rootfs.trim() || undefined,
        autoSuspendMinutes: autoSuspend,
        maxRunMinutes: maxRun,
        allowInternetAccess: allowInternet,
        allowPublicTraffic: allowPublic,
        allowOut: allowOut.trim() ? allowOut.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        denyOut: denyOut.trim() ? denyOut.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      }));
      onCreated(rec);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal">
        <div className="modal-head">
          <h2>{t('新建沙箱', 'New sandbox')}</h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>
            ✕
          </button>
        </div>
        <div className="modal-body">
          {config.mock && <div className="banner info">{t('当前是离线演示模式（mock），沙箱运行在本机文件夹中，仅用于体验界面与流程。', 'Offline demo mode (mock): sandboxes run in local folders, just for trying out the UI and workflow.')}</div>}
          <div className="field">
            <label>{t('名称', 'Name')}</label>
            <div className="row">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('例如 work', 'e.g. work')} />
              <button className="btn small" onClick={() => setName(suggestName())}>
                {t('随机', 'Random')}
              </button>
            </div>
          </div>
          <div className="field">
            <label>{t('模板（启动镜像）', 'Template (boot image)')}</label>
            {templates.length > 0 ? (
              <select className="input" value={template} onChange={(e) => setTemplate(e.target.value)}>
                {!template && <option value="">{t('（使用默认配置）', '(use default config)')}</option>}
                {templates.map((t) => (
                  <option key={t.id} value={t.alias || t.id}>
                    {t.alias ? `${t.alias}` : t.id}
                    {t.alias ? ` · ${t.id.slice(0, 16)}` : ''}
                    {t.status ? ` · ${t.status}` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input className="input" value={template} onChange={(e) => setTemplate(e.target.value)} placeholder={t('模板 ID，如 tpl-xxxx 或 alias', 'Template ID, e.g. tpl-xxxx or an alias')} />
            )}
            <div className="hint">{t('模板决定沙箱里预装了什么（如 code / desktop / agent-browser）。', 'The template determines what is preinstalled in the sandbox (e.g. code / desktop / agent-browser).')}</div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>vCPU</label>
              <select className="input" value={vcpus} onChange={(e) => setVcpus(Number(e.target.value))}>
                {[2, 4, 8, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} vCPU
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>{t('内存', 'Memory')}</label>
              <select className="input" value={memGiB} onChange={(e) => setMemGiB(Number(e.target.value))}>
                {[2, 4, 8, 16, 32].map((n) => (
                  <option key={n} value={n}>
                    {n} GB
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>{t('根盘大小（可选）', 'Rootfs size (optional)')}</label>
              <input className="input" value={rootfs} onChange={(e) => setRootfs(e.target.value)} placeholder={t('如 20Gi', 'e.g. 20Gi')} />
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label>{t('空闲自动暂停', 'Idle auto-suspend')}</label>
              <select className="input" value={autoSuspend} onChange={(e) => setAutoSuspend(Number(e.target.value))}>
                <option value={0}>{t('关闭', 'Off')}</option>
                <option value={10}>{t('10 分钟', '10 minutes')}</option>
                <option value={30}>{t('30 分钟', '30 minutes')}</option>
                <option value={60}>{t('1 小时', '1 hour')}</option>
                <option value={120}>{t('2 小时', '2 hours')}</option>
              </select>
            </div>
            <div className="field">
              <label>{t('最长运行时间', 'Max runtime')}</label>
              <select className="input" value={maxRun} onChange={(e) => setMaxRun(Number(e.target.value))}>
                <option value={-1}>{t('不限', 'Unlimited')}</option>
                <option value={60}>{t('1 小时', '1 hour')}</option>
                <option value={120}>{t('2 小时', '2 hours')}</option>
                <option value={240}>{t('4 小时', '4 hours')}</option>
                <option value={480}>{t('8 小时', '8 hours')}</option>
              </select>
            </div>
          </div>
          <div className="ws-section" style={{ marginTop: 14 }}>{t('网络与安全', 'Network & security')}</div>
          <div className="field-row">
            <label className="check-row"><input type="checkbox" checked={allowInternet} onChange={(e) => setAllowInternet(e.target.checked)} /> {t('允许出站公网', 'Allow outbound internet')}</label>
            <label className="check-row"><input type="checkbox" checked={allowPublic} onChange={(e) => setAllowPublic(e.target.checked)} /> {t('允许免令牌公开访问', 'Allow public token-free access')}</label>
          </div>
          <div className="hint" style={{ marginBottom: 10 }}>
            {t('关闭「免令牌公开访问」会生成每沙箱 traffic token，代理会自动带令牌访问（也可用 ', 'Disabling token-free public access generates a per-sandbox traffic token; the proxy attaches it automatically (you can also send the ')}<code>e2b-traffic-access-token</code>{t(' 头）。', ' header).')}
            {!allowInternet && t(' 关闭公网出站后，仅 allowOut 中列出的目标可达；域名白名单需同时设置 denyOut 0.0.0.0/0。', ' With outbound internet disabled, only targets in allowOut are reachable; a domain allowlist also requires denyOut 0.0.0.0/0.')}
          </div>
          <div className="field-row">
            <div className="field"><label>{t('allowOut（出站白名单，逗号分隔）', 'allowOut (outbound allowlist, comma-separated)')}</label><input className="input" value={allowOut} onChange={(e) => setAllowOut(e.target.value)} placeholder="10.213.151.2, *.example.com" /></div>
            <div className="field"><label>{t('denyOut（出站黑名单）', 'denyOut (outbound denylist)')}</label><input className="input" value={denyOut} onChange={(e) => setDenyOut(e.target.value)} placeholder="0.0.0.0/0" /></div>
          </div>
          {error && <div className="banner err">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('取消', 'Cancel')}
          </button>
          <button className="btn primary" onClick={submit} disabled={busy || !name.trim()}>
            {busy ? t('创建中…', 'Creating…') : t('创建沙箱', 'Create sandbox')}
          </button>
        </div>
      </div>
    </div>
  );
}
