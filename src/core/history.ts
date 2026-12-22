import type { Doc, DocState, Layer } from './doc';
import { bump, hasStyles } from './doc';
import { ctx2d, type Rect } from './util';

export interface Command {
  label: string; undo(): void; redo(): void;
  /** Doc-space area the command changes, if it is known to change nothing else. */
  docRect?(): Rect | null;
}

const MAX = 80;

const SKIP = new Set(['version']);
function sameValue(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof HTMLCanvasElement || b instanceof HTMLCanvasElement) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
/** True when two snapshots describe the same document (text/shape caches are derived from their data). */
function sameState(a: DocState, b: DocState): boolean {
  if (a.w !== b.w || a.h !== b.h || a.selection !== b.selection || a.activeId !== b.activeId) return false;
  if (a.guidesH.join() !== b.guidesH.join() || a.guidesV.join() !== b.guidesV.join()) return false;
  const nodes = (x: DocState['roots'], y: DocState['roots']): boolean => x.length === y.length && x.every((n, i) => {
    const m = y[i]; if (n.layer !== m.layer) return false;
    const vector = n.state.kind === 'text' || n.state.kind === 'shape';
    for (const k of new Set([...Object.keys(n.state), ...Object.keys(m.state)])) {
      if (SKIP.has(k) || (vector && k === 'canvas' && m.state.kind === n.state.kind)) continue;
      if (!sameValue((n.state as any)[k], (m.state as any)[k])) return false;
    }
    return nodes(n.children, m.children);
  });
  return nodes(a.roots, b.roots);
}

export class History {
  stack: Command[] = [];
  index = 0; // number of applied commands
  private trimmed = false;
  get hasTrimmedHistory() { return this.trimmed; }
  constructor(private doc: Doc) {}

  push(cmd: Command) {
    this.stack.length = this.index;
    this.stack.push(cmd);
    if (this.stack.length > MAX) {
      this.stack.shift();
      this.trimmed = true;
    }
    this.index = this.stack.length;
    this.doc.dirty = true;
    this.doc.events.emit('history');
  }
  pushSnapshot(label: string, before: DocState, after: DocState) {
    if (sameState(before, after)) return false; // e.g. a field re-committed with its old value
    const doc = this.doc;
    this.push({ label, undo: () => doc.restore(before), redo: () => doc.restore(after) });
  }
  get canUndo() { return this.index > 0; }
  get canRedo() { return this.index < this.stack.length; }
  undo() { if (!this.canUndo) return; const c = this.stack[--this.index]; c.undo(); this.after(c.docRect?.()); }
  redo() { if (!this.canRedo) return; const c = this.stack[this.index++]; c.redo(); this.after(c.docRect?.()); }
  jumpTo(n: number) {
    while (this.index > n) this.stack[--this.index].undo();
    while (this.index < n) this.stack[this.index++].redo();
    this.after();
  }
  private after(rect?: Rect | null) {
    const e = this.doc.events;
    e.emit('history'); e.emit('layers'); e.emit('change', rect || undefined); e.emit('selection');
  }
}

/** In-place pixel change on a layer's canvas or mask, stored as before/after patches. */
export class PixelCommand implements Command {
  constructor(public label: string, private layer: Layer, private target: 'pixels' | 'mask', private rect: Rect,
    private before: ImageData, private after: ImageData) {}
  private put(d: ImageData) {
    const c = this.target === 'mask' ? this.layer.mask : this.layer.canvas;
    if (!c) return;
    ctx2d(c).putImageData(d, this.rect.x, this.rect.y);
    bump(this.layer);
  }
  undo() { this.put(this.before); }
  redo() { this.put(this.after); }
  docRect(): Rect | null {
    const r = this.rect;
    if (this.target === 'mask') return r;
    if (hasStyles(this.layer)) return null;
    return { x: r.x + this.layer.x, y: r.y + this.layer.y, w: r.w, h: r.h };
  }
}

/** Runs several commands as one step. */
export class CompoundCommand implements Command {
  constructor(public label: string, private cmds: Command[]) {}
  undo() { for (let i = this.cmds.length - 1; i >= 0; i--) this.cmds[i].undo(); }
  redo() { for (const c of this.cmds) c.redo(); }
}
