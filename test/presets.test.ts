// Presets (src/ops/presets.ts): the looks shared with the iPhone and Android apps, their strength, and reading saved files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// the source leaves out ".ts" in imports, which Node needs
registerHooks({ resolve: (s, c, next) => next(/^\.\.?\/[\w/]+$/.test(s) ? s + '.ts' : s, c) });
const { applySteps, decodePresets, encodePresets, scaleStep } = await import('../src/ops/presets.ts');

const file = JSON.parse(readFileSync(new URL('../ios/HalftoneCore/Sources/HalftoneCore/Resources/presets.json', import.meta.url), 'utf8'));
const groups = decodePresets(file), all = groups.flatMap(g => g.presets);
const picture = () => Uint8ClampedArray.from({ length: 4096 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (Math.imul(i, 2654435761) >>> 24)));
const look = (p: (typeof all)[number], amount: number) => { const d = picture(); applySteps(p.steps.map(s => scaleStep(s, amount)), d); return d; };
const change = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;

test('every look is read, with its own id', () => {
  assert.equal(all.length, file.groups.flatMap((g: any) => g.presets).length);
  assert.equal(all.length, 33);
  assert.equal(new Set(all.map(p => p.id)).size, all.length);
});

test('0% changes nothing, 100% shows, and 200% goes further', () => {
  for (const p of all) {
    const none = change(look(p, 0), picture()), full = change(look(p, 1), picture()), twice = change(look(p, 2), picture());
    assert.ok(none < 0.75, `${p.name} at 0% changes the picture by ${none}`); // rounding only
    assert.ok(full > 1, `${p.name} at 100% changes the picture by only ${full}`);
    assert.ok(twice >= full - 0.01, `${p.name} at 200%: ${twice} < ${full}`);
  }
});

test('100% is exactly as designed', () => {
  for (const p of all) for (const s of p.steps) assert.deepEqual(scaleStep(s, 1), s);
});

test('writing and reading gives the same presets', () => {
  assert.deepEqual(decodePresets(JSON.parse(JSON.stringify(encodePresets(groups)))), groups);
});

test('damaged and newer files', () => {
  assert.throws(() => decodePresets({ layers: [] }), /damaged/);
  assert.throws(() => decodePresets(null), /damaged/);
  const read = (steps: any) => decodePresets({ format: 'halftone-presets', groups: [{ name: 'x', presets: [{ id: 'a', name: 'A', steps }] }] })[0].presets;
  assert.deepEqual(read([{ type: 'fromTheFuture' }]), []);
  assert.deepEqual(read([{ type: 'vibrance' }, null]), []);
  assert.deepEqual(read([]), []);
  const [p] = read([{ type: 'vibrance', params: { vibrance: 9999, saturation: 'x' }, opacity: 7 }, { type: 'curves', params: { rgb: 'x', r: [[0, -5], [255, 300]] } }]);
  assert.deepEqual(p.steps[0], { type: 'vibrance', params: { vibrance: 100, saturation: 0 }, opacity: 1 });
  assert.deepEqual(p.steps[1].params.rgb, [[0, 0], [255, 255]]);
  assert.deepEqual(p.steps[1].params.r, [[0, 0], [255, 255]]);
});
