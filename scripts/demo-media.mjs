// Records the README demo GIFs and screenshots by driving the built app in headless Chrome.
//
//   npm run build && npx vite preview --port 4173 &
//   DEMO_SRC=/path/to/photos node scripts/demo-media.mjs [scene ...]
//
// DEMO_SRC must hold coffee.jpg, astronaut.jpg and rocket.jpg (RB_PHOTO picks the background-removal photo). The ones used for docs/media are
// the CC0 / public domain sample photos that ship with scikit-image (skimage/data), upscaled
// with Lanczos. Needs ffmpeg on PATH. Output goes to docs/media/ (override with DEMO_OUT).
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const URL_ = process.env.URL || 'http://localhost:4173/';
const SRC = process.env.DEMO_SRC || 'demo-src';
const OUT = process.env.DEMO_OUT || 'docs/media';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const VW = 1280, VH = 800;          // recorded viewport
const GIF_W = +(process.env.GIF_W || 880), FPS = +(process.env.FPS || 12);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'halftone-demo-'));
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

// A visible cursor (headless video has none) with a ring on click, and an optional "file being dragged" chip.
const CURSOR = () => {
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = 'demo-cursor';
    c.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2 L2 22 L7.5 17 L11.5 26 L15 24.5 L11 15.5 L18.5 15.5 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg><div class="ring"></div><div class="chip"></div>';
    const st = document.createElement('style');
    st.textContent = `#demo-cursor{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px)}
      #demo-cursor svg{position:absolute;left:-2px;top:-2px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
      #demo-cursor .ring{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:3px solid #ff9a3c;opacity:0;transform:scale(.4);transition:opacity .25s,transform .25s}
      #demo-cursor.down .ring{opacity:1;transform:scale(1)}
      #demo-cursor .chip{position:absolute;left:18px;top:20px;display:none;padding:8px 12px 8px 10px;border-radius:8px;background:#2b2f36;color:#eee;font:600 13px system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.45);white-space:nowrap}
      #demo-cursor .chip.on{display:block}`;
    document.head.append(st); document.body.append(c);
    addEventListener('pointermove', e => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
    addEventListener('pointerdown', () => c.classList.add('down'), true);
    addEventListener('pointerup', () => setTimeout(() => c.classList.remove('down'), 120), true);
    window.__demoChip = (t) => { const ch = c.querySelector('.chip'); ch.textContent = t || ''; ch.classList.toggle('on', !!t); };
  });
};

async function scene(name, setup, act) {
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH } });
  await ctx.addInitScript(CURSOR);
  const p = await ctx.newPage();
  await p.goto(URL_); await p.waitForSelector('.menubar'); await p.waitForTimeout(400);
  const h = helpers(p);
  await setup(h);
  await p.mouse.move(VW * 0.62, VH * 0.55);
  await p.waitForTimeout(400);
  // Record with the DevTools screencast: a frame on every repaint, each with its timestamp.
  const dir = fs.mkdtempSync(path.join(TMP, name + '-'));
  const frames = [];
  const cdp = await ctx.newCDPSession(p);
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const f = path.join(dir, String(frames.length).padStart(5, '0') + '.jpg');
    fs.writeFileSync(f, Buffer.from(data, 'base64')); frames.push({ f, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: VW, maxHeight: VH, everyNthFrame: 1 });
  await p.waitForTimeout(300);
  await act(h);
  const tEnd = Date.now() / 1000;
  await cdp.send('Page.stopScreencast');
  await ctx.close();
  // Concat list with each frame shown until the next one.
  const list = frames.map((fr, i) => `file '${fr.f}'\nduration ${Math.max(0.001, (i + 1 < frames.length ? frames[i + 1].t : tEnd) - fr.t).toFixed(3)}`).join('\n') + `\nfile '${frames[frames.length - 1].f}'\n`;
  fs.writeFileSync(path.join(dir, 'list.txt'), list);
  const gifPath = path.join(OUT, name + '.gif');
  const vf = `fps=${FPS},scale=${GIF_W}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', vf, '-loop', '0', gifPath]);
  console.log(name + '.gif', (fs.statSync(gifPath).size / 1024).toFixed(0) + ' KB', (tEnd - frames[0].t).toFixed(1) + ' s,', frames.length, 'frames');
}

function helpers(p) {
  let cur = { x: VW * 0.62, y: VH * 0.55 };
  const H = 'window.__halftone';
  const ease = t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const h = {
    p, H,
    wait: ms => p.waitForTimeout(ms),
    async glide(x, y, ms = 450, step = 16) {
      const n = Math.max(2, Math.round(ms / step)), a = { ...cur };
      for (let i = 1; i <= n; i++) { const t = ease(i / n); await p.mouse.move(a.x + (x - a.x) * t, a.y + (y - a.y) * t); await p.waitForTimeout(8); }
      cur = { x, y };
    },
    async center(sel) { const b = await p.locator(sel).first().boundingBox(); if (!b) throw new Error('not found: ' + sel); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b }; },
    async click(sel, { ms = 450, dx = 0, hold = 260 } = {}) { const c = await h.center(sel); await h.glide(c.x + dx, c.y, ms); await p.waitForTimeout(120); await p.mouse.down(); await p.waitForTimeout(90); await p.mouse.up(); await p.waitForTimeout(hold); },
    async menu(top, ...items) { await h.click(`.mb-item:text-is("${top}")`); for (const it of items) await h.click(`.menu-pop .menu-row:has(.mlabel:text-is("${it}"))`, { dx: -40 }); },
    // Drag a range input's thumb to a value.
    async slide(sel, value, ms = 1100) {
      const r = p.locator(sel).first(); const b = await r.boundingBox();
      const [min, max, v0] = await r.evaluate(e => [+e.min, +e.max, +e.value]);
      const X = v => b.x + 8 + (b.width - 16) * (v - min) / (max - min), y = b.y + b.height / 2;
      await h.glide(X(v0), y, 400); await p.mouse.down(); await p.waitForTimeout(80);
      const t0 = Date.now(); await h.glide(X(value), y, ms, 70); await p.waitForTimeout(80);
      if (process.env.DEBUG) console.log('  slide took', Date.now() - t0, 'ms'); await p.mouse.up(); await p.waitForTimeout(200);
    },
    async open(file, name = path.basename(file)) {
      const data = fs.readFileSync(file).toString('base64');
      await p.evaluate(async ([d, n]) => { const b = await (await fetch('data:image/jpeg;base64,' + d)).blob(); await window.__halftone.IO.openFiles([new File([b], n, { type: 'image/jpeg' })]); }, [data, name]);
      await p.waitForTimeout(300);
    },
    
  };
  return h;
}

const want = process.argv.slice(2);
const run = n => !want.length || want.includes(n);
const src = f => path.join(SRC, f);
const RB_PHOTO = process.env.RB_PHOTO || 'astronaut.jpg';

// 1. Remove background with the on-device model.
if (run('remove-background')) await scene('remove-background',
  async h => {
    // Use the high-detail model when it was built (npm run build fetches it, AI_MODEL=fast forces the small one),
    // and warm it up off camera on a throwaway copy so the recording shows the real speed.
    await h.open(src(RB_PHOTO), 'warmup.jpg');
    await h.p.evaluate(`(async()=>{ const X=${h.H}; const ok=await fetch('models/isnet/manifest.json').then(r=>r.ok,()=>false);
      if (ok && '${process.env.AI_MODEL || ''}' !== 'fast') X.AI.setAiModel('quality'); await X.A.selectSubject(); const d=X.app.doc; d.dirty=false; X.app.closeDoc(d); })()`);
    await h.open(src(RB_PHOTO), RB_PHOTO);
    await h.p.waitForTimeout(800);
  },
  async h => {
    await h.wait(500);
    await h.menu('Layer', 'Remove background');
    await h.p.waitForFunction(`!!${h.H}.app.doc.layers[0].mask`, null, { timeout: 30000 });
    await h.wait(900);
    await h.glide(VW * 0.45, VH * 0.6, 600);
    await h.wait(1600);
  });

// 2. Adjustment layers: live, non-destructive, toggle to compare.
if (run('adjustments')) await scene('adjustments',
  h => h.open(src('coffee.jpg'), 'coffee.jpg'),
  async h => {
    await h.wait(400);
    await h.click('[title="New adjustment layer"]', { hold: 400 });
    await h.click('.menu-pop .menu-row:has-text("Hue/Saturation")', { hold: 500 });
    await h.slide('.props .ctl:has(.lbl:text-is("Hue")) input[type=range]', 165, 1000);
    await h.wait(600);
    const eye = '.layer-row:has-text("Hue/Saturation") .eye';
    await h.click(eye, { hold: 1000 });
    await h.click(eye, { hold: 1400 });
  });

// 3. Layers: type a text layer, give it a style, fade it.
if (run('layers')) await scene('layers',
  async h => {
    await h.open(src('coffee.jpg'), 'coffee.jpg');
    await h.p.evaluate(`${h.H}.app.setColors('#ffffff', '#000000')`);
    await h.p.evaluate(`${h.H}.setTool('text')`); await h.wait(200);
    const opt = l => h.p.locator(`.optionsbar .ctl:has(.lbl:text-is("${l}")) input`).first();
    await opt('Font').fill('Georgia'); await opt('Font').press('Enter');
    await opt('Size').fill('120'); await opt('Size').press('Enter');
    await h.p.locator('.optionsbar label.check:has-text("Bold") input').first().check();
    await h.p.evaluate(`${h.H}.setTool('brush')`); await h.wait(200);
  },
  async h => {
    await h.wait(300);
    await h.click('.tool-btn[title^="Text"]', { hold: 300 });
    const box = await h.p.locator('.view-canvas').boundingBox();
    await h.glide(box.x + box.width * 0.08, box.y + box.height * 0.16, 600);
    await h.p.mouse.down(); await h.p.mouse.up(); await h.wait(300);
    await h.p.keyboard.type('Espresso', { delay: 110 });
    await h.wait(400);
    await h.click('.tool-btn[title^="Move"]', { hold: 500 });
    await h.click('[title="Layer style"]', { hold: 600 });
    await h.click('.dlg fieldset.fx legend:has-text("Drop shadow") input, .dlg fieldset.fx legend:has-text("Drop Shadow") input', { hold: 700 });
    await h.click('.dlg fieldset.fx legend:has-text("Stroke") input', { hold: 700 });
    await h.click('.dlg .btn.primary', { hold: 700 });
    await h.slide('.layers-head input[type=range]', 55, 900);
    await h.wait(400);
    await h.click('.layer-row:has-text(\"Background\") .eye', { hold: 900 });
    await h.click('.layer-row:has-text(\"Background\") .eye', { hold: 1200 });
  });

// 4. Open a layered PSD by dropping it on the window.
if (run('open-psd')) await scene('open-psd',
  async h => {
    // Build a layered document in the page, save it as PSD, close it: the drop below opens that file.
    await h.open(src('rocket.jpg'), 'rocket.jpg');
    await h.p.evaluate(`(async()=>{ const X=${h.H}, d=X.app.doc;
      d.layers[0].name='Photo';
      const t=X.newLayer('text',d.w,d.h,'Title');
      t.text={text:'DSCOVR',font:'Georgia',size:120,color:'#ffffff',bold:true,italic:false,align:'left',x:40,y:30,lineHeight:1.2,letterSpacing:4};
      t.styles={dropShadow:{enabled:true,color:'#000000',opacity:0.6,angle:120,distance:6,size:14}};
      X.refreshVector(t,d.w,d.h);
      const t2=X.newLayer('text',d.w,d.h,'Caption');
      t2.styles={dropShadow:{enabled:true,color:'#000000',opacity:0.7,angle:120,distance:3,size:8}};
      t2.text={text:'Falcon 9 · February 11, 2015',font:'Arial',size:40,color:'#ffffff',bold:true,italic:false,align:'left',x:48,y:180,lineHeight:1.2,letterSpacing:1};
      X.refreshVector(t2,d.w,d.h);
      d.layers.push(t,t2);
      window.__psd = await X.IO.exportDoc(d,'psd');
      d.dirty=false; X.app.closeDoc(d); })()`);
    await h.wait(300);
  },
  async h => {
    await h.glide(VW - 120, VH - 80, 300); await h.wait(300);
    await h.p.evaluate(`window.__demoChip('🗂  poster.psd')`);
    await h.wait(300);
    await h.glide(VW * 0.45, VH * 0.5, 1100);
    await h.p.evaluate(`(()=>{ const t=document.querySelector('.view-canvas')||document.body; const dt=new DataTransfer(); dt.items.add(new File([window.__psd],'poster.psd'));
      t.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true})); t.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true})); window.__demoChip(''); })()`);
    await h.p.waitForFunction(`${h.H}.app.doc && ${h.H}.app.doc.all().length >= 3`, null, { timeout: 15000 });
    await h.wait(1000);
    await h.click('.layer-row:has-text("Title")', { hold: 900 });
    await h.click('.layer-row:has-text(\"Caption\") .eye', { hold: 800 });
    await h.click('.layer-row:has-text(\"Caption\") .eye', { hold: 1200 });
  });

// 5. Still screenshots (2x for sharp text).
if (run('screenshots')) {
  const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 2 });
  const p = await ctx.newPage(); await p.goto(URL_); await p.waitForSelector('.menubar'); await p.waitForTimeout(400);
  const h = helpers(p);
  await h.open(src('coffee.jpg'), 'coffee.jpg');
  await p.evaluate(`(async()=>{ const X=${h.H}, d=X.app.doc;
    const t=X.newLayer('text',d.w,d.h,'Espresso');
    t.text={text:'Espresso',font:'Georgia',size:110,color:'#ffffff',bold:true,italic:false,align:'left',x:60,y:40,lineHeight:1.2,letterSpacing:2};
    t.styles={dropShadow:{enabled:true,color:'#000000',opacity:0.55,angle:120,distance:8,size:18}};
    X.refreshVector(t,d.w,d.h); d.addLayer(t);
    X.D.newAdjustmentLayer('vibrance'); X.D.newAdjustmentLayer('curves');
    })()`);
  await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(TMP, 'editor.png') });
  await ctx.close();
  for (const n of ['editor']) {
    const out = path.join(OUT, n + '.jpg');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(TMP, n + '.png'), '-q:v', '3', out]);
    console.log(n + '.jpg', (fs.statSync(out).size / 1024).toFixed(0) + ' KB');
  }
}

await browser.close();
fs.rmSync(TMP, { recursive: true, force: true });
