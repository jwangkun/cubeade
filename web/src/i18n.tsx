import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'zh' | 'en';

export interface Prefs {
  lang: Lang;
  /** 侧边栏显示文字标签 / show text labels in the nav sidebar */
  navLabels: boolean;
  /** 时间显示完整日期而非“x 分钟前” / show absolute timestamps instead of relative time */
  absoluteTime: boolean;
}

const DEFAULTS: Prefs = { lang: 'zh', navLabels: false, absoluteTime: false };
const STORAGE_KEY = 'cubeade.prefs';

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        lang: p.lang === 'en' ? 'en' : 'zh',
        navLabels: !!p.navLabels,
        absoluteTime: !!p.absoluteTime,
      };
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULTS };
}

interface I18nCtx {
  prefs: Prefs;
  lang: Lang;
  setPrefs: (patch: Partial<Prefs>) => void;
  /** t('中文', 'English') */
  t: (zh: string, en: string) => string;
  agoText: (iso?: string) => string;
}

const Ctx = createContext<I18nCtx>({
  prefs: DEFAULTS,
  lang: 'zh',
  setPrefs: () => {},
  t: (zh) => zh,
  agoText: () => '—',
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  useEffect(() => {
    document.documentElement.lang = prefs.lang === 'zh' ? 'zh-CN' : 'en';
  }, [prefs.lang]);
  const value = useMemo<I18nCtx>(() => {
    const lang = prefs.lang;
    const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);
    const agoText = (iso?: string) => {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '—';
      if (prefs.absoluteTime) {
        return d.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
      }
      const diff = Date.now() - d.getTime();
      if (diff < 60_000) return t('刚刚', 'just now');
      if (diff < 3_600_000) {
        const n = Math.floor(diff / 60_000);
        return t(`${n} 分钟前`, `${n} min ago`);
      }
      if (diff < 86_400_000) {
        const n = Math.floor(diff / 3_600_000);
        return t(`${n} 小时前`, `${n} h ago`);
      }
      const n = Math.floor(diff / 86_400_000);
      return t(`${n} 天前`, `${n} d ago`);
    };
    return { prefs, lang, setPrefs, t, agoText };
  }, [prefs, setPrefs]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18nCtx {
  return useContext(Ctx);
}
