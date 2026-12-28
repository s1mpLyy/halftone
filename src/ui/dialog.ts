import { el } from '../core/util';
import { ICONS } from './icons';

export interface DialogHandle { el: HTMLElement; body: HTMLElement; close: () => void; }

/** Open dialogs, the newest last. Only that one listens to the keyboard. */
const open: symbol[] = [];
export const dialogOpen = () => open.length > 0;
let nextTitleId = 0;

function focusableControls(container: HTMLElement) {
  const selector = 'button,input,select,textarea,a[href],[tabindex],[contenteditable="true"]';
  return [...container.querySelectorAll<HTMLElement>(selector)].filter(control =>
    control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length > 0 &&
    getComputedStyle(control).visibility === 'visible');
}

export function dialog(title: string, body: HTMLElement | HTMLElement[], opts: {
  ok?: string; cancel?: string | false; onOk?: () => boolean | void | Promise<boolean | void>; onCancel?: () => void; wide?: boolean; /** Beside the picture, without dimming it. */ side?: boolean; extraButtons?: HTMLElement[];
} = {}): DialogHandle {
  const bodyEl = el('div', { class: 'dlg-body' }, ...(Array.isArray(body) ? body : [body]));
  let closed = false;
  const me = Symbol(title);
  const opener = document.activeElement;
  const close = () => {
    if (closed) return;
    closed = true;
    const wasTop = open.at(-1) === me;
    open.splice(open.indexOf(me), 1);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocus, true);
    overlay.remove();
    if (wasTop && opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
  const cancel = () => { if (busy || closed) return; opts.onCancel?.(); close(); };
  let busy = false;
  const ok = async () => {
    if (busy || closed) return; // Enter auto-repeat or a double click must not apply twice
    busy = true; okBtn.disabled = true;
    try { const r = await opts.onOk?.(); if (r !== false) close(); } finally { busy = false; okBtn.disabled = false; }
  };
  const okBtn = el('button', { class: 'btn primary', onclick: ok }, opts.ok || 'OK') as HTMLButtonElement;
  const footer = el('div', { class: 'dlg-foot' }, ...(opts.extraButtons || []), el('div', { style: { flex: '1' } }),
    opts.cancel === false ? null : el('button', { class: 'btn', onclick: cancel }, opts.cancel || 'Cancel'), okBtn);
  const titleId = `dlg-title-${++nextTitleId}`;
  const box = el('div', {
    class: 'dlg' + (opts.wide ? ' wide' : ''),
    role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1',
  },
    el('div', { class: 'dlg-head' }, el('span', { id: titleId }, title), el('button', { class: 'icon-btn', html: ICONS.close, title: 'Close', onclick: cancel })),
    bodyEl, footer);
  const overlay = el('div', { class: 'dlg-overlay' + (opts.side ? ' side-dlg' : '') }, box);
  const focusInitial = () => {
    const firstField = focusableControls(bodyEl).find(control => control.matches('input,select,textarea'));
    (firstField ?? focusableControls(box)[0] ?? box).focus();
  };
  const onFocus = (e: FocusEvent) => {
    if (open.at(-1) === me && e.target instanceof Node && !box.contains(e.target)) focusInitial();
  };
  const onKey = (e: KeyboardEvent) => {
    if (open.at(-1) !== me) return;
    if (e.key === 'Tab') {
      const controls = focusableControls(box);
      const active = document.activeElement as HTMLElement | null;
      const destination = e.shiftKey ? controls.at(-1) : controls[0];
      const boundary = e.shiftKey ? controls[0] : controls.at(-1);
      if (!active || !controls.includes(active) || active === boundary) {
        e.preventDefault();
        (destination ?? box).focus();
      }
      e.stopPropagation();
    }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    // Let buttons and links inside this dialog handle Enter natively.
    else if (e.key === 'Enter' && !(e.target instanceof HTMLElement && box.contains(e.target) && e.target.matches('button,a[href]')) &&
      !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLSelectElement) &&
      !(e.target as HTMLElement).closest?.('[data-own-enter]')) { e.preventDefault(); e.stopPropagation(); ok(); }
    else e.stopPropagation();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocus, true);
  document.body.append(overlay);
  open.push(me);
  focusInitial();
  // draggable by header
  const head = box.querySelector('.dlg-head') as HTMLElement;
  head.addEventListener('pointerdown', e => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = box.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    box.style.position = 'fixed';
    const mv = (ev: PointerEvent) => { box.style.left = ev.clientX - sx + 'px'; box.style.top = ev.clientY - sy + 'px'; box.style.margin = '0'; };
    const upf = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', upf); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', upf);
  });
  return { el: box, body: bodyEl, close };
}

export function alertDialog(title: string, text: string | HTMLElement) {
  dialog(title, typeof text === 'string' ? el('p', {}, text) : text, { cancel: false });
}

export function confirmDialog(title: string, text: string, ok = 'OK'): Promise<boolean> {
  return new Promise(res => dialog(title, el('p', {}, text), { ok, onOk: () => res(true), onCancel: () => res(false) }));
}

export function promptNumbers(title: string, fields: { key: string; label: string; min: number; max: number; step?: number; value: number }[]): Promise<Record<string, number> | null> {
  return new Promise(res => {
    const vals: Record<string, number> = {};
    const rows = fields.map(f => {
      vals[f.key] = f.value;
      const i = el('input', { type: 'number', min: f.min, max: f.max, step: f.step || 1, value: f.value, class: 'num wide' }) as HTMLInputElement;
      i.addEventListener('input', () => (vals[f.key] = Math.min(f.max, Math.max(f.min, +i.value))));
      return el('label', { class: 'row' }, el('span', {}, f.label), i);
    });
    dialog(title, rows, { onOk: () => res(vals), onCancel: () => res(null) });
  });
}
