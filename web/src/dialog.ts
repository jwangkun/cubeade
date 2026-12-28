// In-app confirm / prompt dialogs.
// Tauri's WKWebView does not implement window.confirm()/prompt(), so calling them
// from the desktop app silently fails (delete buttons looked dead). These helpers
// render a DOM modal that works identically in the web console and the desktop app.

function uiLang(): 'zh' | 'en' {
  try {
    const p = JSON.parse(localStorage.getItem('cubeade.prefs') || '{}');
    return p.lang === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

let current: HTMLElement | null = null;

function openDialog(
  message: string,
  opts: { input?: { value?: string; placeholder?: string }; danger?: boolean } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    if (current) current.remove();
    const L = uiLang();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.style.zIndex = '1000';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.style.width = 'min(420px, 100%)';

    const body = document.createElement('div');
    body.className = 'modal-body';
    body.style.paddingTop = '20px';
    const p = document.createElement('p');
    p.className = 'dlg-msg';
    p.textContent = message;
    body.appendChild(p);

    let input: HTMLInputElement | null = null;
    if (opts.input) {
      input = document.createElement('input');
      input.className = 'input';
      input.value = opts.input.value ?? '';
      input.placeholder = opts.input.placeholder ?? '';
      body.appendChild(input);
    }

    const foot = document.createElement('div');
    foot.className = 'modal-foot';
    foot.style.borderTop = 'none';
    foot.style.paddingTop = '4px';
    const cancel = document.createElement('button');
    cancel.className = 'btn small';
    cancel.textContent = L === 'zh' ? '取消' : 'Cancel';
    const ok = document.createElement('button');
    ok.className = 'btn small ' + (opts.danger ? 'danger-solid' : 'primary');
    ok.textContent = L === 'zh' ? '确定' : 'OK';
    foot.append(cancel, ok);

    modal.append(body, foot);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    current = backdrop;

    let onKey: (e: KeyboardEvent) => void = () => {};
    const done = (val: string | null) => {
      window.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      if (current === backdrop) current = null;
      resolve(val);
    };
    onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(null);
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        done(input ? input.value : 'ok');
      }
    };
    window.addEventListener('keydown', onKey, true);
    cancel.onclick = () => done(null);
    ok.onclick = () => done(input ? input.value : 'ok');
    backdrop.onmousedown = (e) => {
      if (e.target === backdrop) done(null);
    };
    setTimeout(() => (input || ok).focus(), 0);
  });
}

/** Replacement for window.confirm(): shows an in-app modal, resolves true on OK. */
export async function uiConfirm(message: string, opts: { danger?: boolean } = {}): Promise<boolean> {
  return (await openDialog(message, { danger: opts.danger !== false })) !== null;
}

/** Replacement for window.prompt(): shows an in-app modal with an input, resolves null on cancel. */
export async function uiPrompt(message: string, value = '', placeholder = ''): Promise<string | null> {
  return await openDialog(message, { input: { value, placeholder } });
}
