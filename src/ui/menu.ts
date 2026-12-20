import { el } from '../core/util';

export interface MenuItem {
  label?: string; shortcut?: string; action?: () => void;
  enabled?: boolean | (() => boolean); checked?: () => boolean;
  submenu?: MenuItem[] | (() => MenuItem[]); sep?: boolean;
}

let openMenu: HTMLElement | null = null;

/** Phones: submenus open in place of their parent (with a Back row) instead of beside it. */
const narrow = () => matchMedia('(max-width: 720px), (max-height: 500px) and (pointer: coarse)').matches;
let closeHandler: ((e: Event) => void) | null = null;

export function closeMenus() {
  document.querySelectorAll('.menu-pop').forEach(m => m.remove());
  document.querySelectorAll('.menubar .mb-item.open').forEach(m => m.classList.remove('open'));
  openMenu = null;
  if (closeHandler) { document.removeEventListener('pointerdown', closeHandler, true); closeHandler = null; }
}

function buildList(items: MenuItem[], level: number): HTMLElement {
  const box = el('div', { class: 'menu-pop' });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { box.append(el('div', { class: 'menu-sep' })); continue; }
    const en = typeof it.enabled === 'function' ? it.enabled() : it.enabled !== false;
    const row = el('div', { class: 'menu-row' + (en ? '' : ' disabled') + (it.submenu ? ' has-sub' : '') },
      el('span', { class: 'mcheck' }, it.checked?.() ? '✓' : ''),
      el('span', { class: 'mlabel' }, it.label || ''),
      el('span', { class: 'mshort' }, it.submenu ? '▸' : it.shortcut || ''));
    if (it.submenu && narrow()) {
      row.addEventListener('click', e => {
        e.stopPropagation(); if (!en) return;
        const sub = buildList(typeof it.submenu === 'function' ? it.submenu() : it.submenu!, level + 1);
        const back = el('div', { class: 'menu-row menu-back' }, el('span', { class: 'mcheck' }, '‹'), el('span', { class: 'mlabel' }, it.label || 'Back'));
        const host = row.parentElement as HTMLElement, saved = [...host.childNodes];
        back.addEventListener('click', ev => { ev.stopPropagation(); host.replaceChildren(...saved); host.scrollTop = 0; keepOnScreen(host); });
        host.replaceChildren(back, el('div', { class: 'menu-sep' }), ...sub.childNodes);
        host.scrollTop = 0; keepOnScreen(host);
      });
    } else if (it.submenu) {
      row.addEventListener('pointerenter', () => {
        box.querySelectorAll(':scope > .menu-pop').forEach(m => m.remove());
        if (!en) return;
        const sub = buildList(typeof it.submenu === 'function' ? it.submenu() : it.submenu!, level + 1);
        box.append(sub);
        // fixed, so a scrolling parent menu (short windows) doesn't clip it
        const r = row.getBoundingClientRect();
        sub.style.position = 'fixed'; sub.style.left = r.right - 2 + 'px'; sub.style.top = r.top - 4 + 'px';
        requestAnimationFrame(() => {
          const sr = sub.getBoundingClientRect();
          if (sr.right > innerWidth) sub.style.left = Math.max(0, r.left - sr.width + 2) + 'px';
          if (sr.bottom > innerHeight) sub.style.top = Math.max(4, innerHeight - sr.height - 4) + 'px';
        });
      });
    } else {
      row.addEventListener('pointerenter', () => box.querySelectorAll(':scope > .menu-pop').forEach(m => m.remove()));
      row.addEventListener('click', e => { e.stopPropagation(); if (!en) return; closeMenus(); it.action?.(); });
    }
    box.append(row);
  }
  return box;
}

/** Move a fixed menu back inside the window after it opened or changed size. */
function keepOnScreen(m: HTMLElement) {
  requestAnimationFrame(() => {
    const r = m.getBoundingClientRect();
    if (r.right > innerWidth) m.style.left = Math.max(4, innerWidth - r.width - 4) + 'px';
    if (r.bottom > innerHeight) m.style.top = Math.max(4, innerHeight - r.height - 4) + 'px';
  });
}

/** Open a menu at (x, y); with `above`, y is the menu's bottom edge (for bars at the bottom of the screen). */
export function popupMenu(x: number, y: number, items: MenuItem[], opts: { above?: boolean } = {}) {
  closeMenus();
  const m = buildList(items, 0);
  m.style.position = 'fixed'; m.style.left = x + 'px'; m.style.top = Math.max(4, y) + 'px';
  document.body.append(m); openMenu = m;
  if (opts.above) { m.style.top = Math.max(4, y - m.getBoundingClientRect().height) + 'px'; }
  keepOnScreen(m);
  closeHandler = (e: Event) => { if (!(e.target as HTMLElement).closest('.menu-pop')) closeMenus(); };
  setTimeout(() => document.addEventListener('pointerdown', closeHandler!, true), 0);
}

export function menubar(menus: { label: string; items: () => MenuItem[] }[]): HTMLElement {
  const bar = el('div', { class: 'menubar' });
  for (const m of menus) {
    const b = el('div', { class: 'mb-item' }, m.label);
    const open = () => {
      closeMenus();
      b.classList.add('open');
      const pop = buildList(m.items(), 0);
      const r = b.getBoundingClientRect();
      pop.style.position = 'fixed'; pop.style.left = r.left + 'px'; pop.style.top = r.bottom + 'px';
      pop.style.maxHeight = `calc(100vh - ${Math.ceil(r.bottom) + 4}px)`;
      document.body.append(pop); openMenu = pop;
      closeHandler = (e: Event) => { const t = e.target as HTMLElement; if (!t.closest('.menu-pop') && !t.closest('.menubar')) closeMenus(); };
      document.addEventListener('pointerdown', closeHandler, true);
    };
    b.addEventListener('pointerdown', e => { e.preventDefault(); if (b.classList.contains('open')) closeMenus(); else open(); });
    b.addEventListener('pointerenter', () => { if (openMenu && !b.classList.contains('open') && bar.querySelector('.open')) open(); });
    bar.append(b);
  }
  return bar;
}
