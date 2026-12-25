// Plain-language messages for failed opens and exports (src/io/errors.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openErrorMessage, exportErrorMessage, sniff } from '../src/io/errors.ts';

const bytes = (s: string) => new Uint8Array([...s].map(c => c.charCodeAt(0)));
const decodeErr = Object.assign(new Error('The source image could not be decoded.'), { name: 'InvalidStateError' });

test('names formats we can recognise but not open', () => {
  assert.match(openErrorMessage('IMG_0001.HEIC', decodeErr), /HEIC.*Most Compatible/);
  assert.match(openErrorMessage('photo.jpg', decodeErr, { head: bytes('\0\0\0\x18ftypheic\0\0') }), /HEIC/);
  assert.match(openErrorMessage('DSC_1.NEF', decodeErr), /Camera RAW/);
  assert.match(openErrorMessage('scan.png', decodeErr, { head: bytes('%PDF-1.7') }), /PDF/);
  assert.match(openErrorMessage('art.xcf', decodeErr), /GIMP/);
  assert.match(openErrorMessage('notes.txt', decodeErr), /\.txt files aren’t supported.*PNG, JPEG/);
});

test('empty, damaged and too-large files', () => {
  assert.match(openErrorMessage('a.png', decodeErr, { size: 0 }), /empty/);
  assert.match(openErrorMessage('a.png', decodeErr, { size: 10, head: bytes('garbage') }), /damaged, or isn’t really a PNG/);
  assert.match(openErrorMessage('big.png', new RangeError('Array buffer allocation failed')), /too large/);
  assert.match(openErrorMessage('p.halftone', new SyntaxError('Unexpected token')), /isn’t a Halftone project/);
  assert.match(openErrorMessage('x.psd', new Error('Invalid signature')), /PSD looks damaged/);
  assert.match(openErrorMessage('x.psb', new Error('Invalid PSD file version: 7')), /PSB looks damaged/);
  for (const m of [openErrorMessage('a.png', decodeErr), openErrorMessage('IMG.HEIC', decodeErr)]) assert.ok(m.startsWith('Couldn’t open '), m);
});

test('PSB files open and report size and damage like PSD', () => {
  const big = new RangeError('40000 × 40000 px is larger than the browser can hold (up to 268 megapixels)');
  assert.match(openErrorMessage('big.psb', big), /^Couldn’t open big\.psb\. 40000 × 40000 px is larger than the browser can hold/);
  assert.match(openErrorMessage('a.psb', new Error('Invalid signature')), /PSB looks damaged/);
  assert.doesNotMatch(openErrorMessage('a.psb', decodeErr), /aren’t supported/);
});

test('sniff() reads magic bytes', () => {
  assert.equal(sniff(bytes('\0\0\0\x1cftypavif')), 'avif');
  assert.equal(sniff(bytes('PK\x03\x04')), 'zip');
  assert.equal(sniff(bytes('\x89PNG\r\n\x1a\n')), null);
});

test('export failures', () => {
  assert.match(exportErrorMessage('Poster', 'png', new Error('Encoding failed')), /^Couldn’t export Poster as PNG\. .*smaller Scale/);
  assert.match(exportErrorMessage('Poster', 'tif', Object.assign(new Error('x'), { name: 'NotAllowedError' })), /didn’t allow/);
  assert.match(exportErrorMessage('Poster', 'gif', new Error('weird')), /weird\. Try another format/);
});
