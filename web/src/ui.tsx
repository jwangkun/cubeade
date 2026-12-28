import type { ReactNode } from 'react';

type P = { size?: number };
const svg = (size: number, children: ReactNode, extra?: Record<string, unknown>) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    {...extra}
  >
    {children}
  </svg>
);

export const IconChevronLeft = ({ size = 22 }: P) => svg(size, <path d="M15 5l-7 7 7 7" />, { strokeWidth: 2.2 });
export const IconChevronRight = ({ size = 16 }: P) => svg(size, <path d="M9 5l7 7-7 7" />, { strokeWidth: 2 });
export const IconPause = ({ size = 18 }: P) => svg(size, <><rect x="7" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" /><rect x="13.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" stroke="none" /></>);
export const IconPlay = ({ size = 18 }: P) => svg(size, <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />);
export const IconEllipsis = ({ size = 20 }: P) => svg(size, <><circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" /></>);
export const IconGear = ({ size = 20 }: P) => svg(size, <><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 00.34 1.87l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1 1.55V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.55 1.7 1.7 0 00-1.87.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.7 1.7 0 00.34-1.87 1.7 1.7 0 00-1.55-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.55-1.1 1.7 1.7 0 00-.34-1.87l-.06-.06a2 2 0 112.83-2.83l.06.06a1.7 1.7 0 001.87.34h.08a1.7 1.7 0 001-1.55V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.55 1.7 1.7 0 001.87-.34l.06-.06a2 2 0 112.83 2.83l-.06.06a1.7 1.7 0 00-.34 1.87v.08a1.7 1.7 0 001.55 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.55 1z" /></>);
export const IconTerminal = ({ size = 16 }: P) => svg(size, <><path d="M5 7l5 5-5 5" /><path d="M13 17h6" /></>);
export const IconDesktop = ({ size = 16 }: P) => svg(size, <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>);
export const IconFolder = ({ size = 16 }: P) => svg(size, <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />);
export const IconActivity = ({ size = 16 }: P) => svg(size, <path d="M3 12h4l3-8 4 16 3-8h4" />);
export const IconCamera = ({ size = 16 }: P) => svg(size, <><path d="M4 8h3l2-2h6l2 2h3a1 1 0 011 1v9a1 1 0 01-1 1H4a1 1 0 01-1-1V9a1 1 0 011-1z" /><circle cx="12" cy="13" r="3.2" /></>);
export const IconNetwork = ({ size = 16 }: P) => svg(size, <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></>);
export const IconCopy = ({ size = 16 }: P) => svg(size, <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" /></>);
export const IconCheck = ({ size = 16 }: P) => svg(size, <path d="M5 12l5 5 9-10" />);
export const IconX = ({ size = 18 }: P) => svg(size, <><path d="M6 6l12 12M18 6L6 18" /></>);
export const IconExternal = ({ size = 15 }: P) => svg(size, <><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" /></>);
export const IconRefresh = ({ size = 15 }: P) => svg(size, <><path d="M20 11a8 8 0 10-2.3 5.7" /><path d="M20 4v7h-7" /></>);
export const IconUpload = ({ size = 15 }: P) => svg(size, <><path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M4 20h16" /></>);
export const IconDownload = ({ size = 15 }: P) => svg(size, <><path d="M12 4v12" /><path d="M7 11l5 5 5-5" /><path d="M4 20h16" /></>);
export const IconTrash = ({ size = 15 }: P) => svg(size, <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></>);
export const IconPlus = ({ size = 16 }: P) => svg(size, <><path d="M12 5v14M5 12h14" /></>);
export const IconCursor = ({ size = 22 }: P) => svg(size, <><path d="M5 4l6.5 15 2.2-6.3L20 10.5z" fill="currentColor" stroke="none" /></>);
export const IconCli = ({ size = 18 }: P) => svg(size, <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M7 9l3 3-3 3" /><path d="M12.5 15H17" /></>);
export const IconTrash2 = ({ size = 15 }: P) => svg(size, <><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /><path d="M10 11v6M14 11v6" /></>);
export const IconCanvas = ({ size = 20 }: P) => svg(size, <><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="8.2" strokeDasharray="2.4 2.8" /><path d="M12 1.8v1.6M12 20.6v1.6M1.8 12h1.6M20.6 12h1.6" /></>);
export const IconGrid = ({ size = 16 }: P) => svg(size, <><rect x="3.5" y="3.5" width="7" height="7" rx="1.6" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.6" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.6" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.6" /></>);

/** Simple brand-ish glyphs for the agent rows. */
export const AgentGlyph = ({ kind }: { kind: 'claude' | 'codex' | 'github' | 'shell' }) => {
  if (kind === 'claude')
    return (
      <span className="ade-icon claude" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2.5c.5 3.1 1.3 5 2.5 6.5 1.2 1.5 3.3 2.6 7 3.5-3.7.9-5.8 2-7 3.5-1.2 1.5-2 3.4-2.5 6.5-.5-3.1-1.3-5-2.5-6.5-1.2-1.5-3.3-2.6-7-3.5 3.7-.9 5.8-2 7-3.5 1.2-1.5 2-3.4 2.5-6.5z" />
        </svg>
      </span>
    );
  if (kind === 'codex')
    return (
      <span className="ade-icon codex" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 7l5 5-5 5M13 17h5" />
        </svg>
      </span>
    );
  if (kind === 'github')
    return (
      <span className="ade-icon gh" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2a10 10 0 00-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.56 9.56 0 015 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85V21c0 .27.18.58.69.48A10 10 0 0012 2z" />
        </svg>
      </span>
    );
  return (
    <span className="ade-icon" aria-hidden>
      <IconTerminal size={15} />
    </span>
  );
};
