// Runs the browser tests against the production build (`npm run build` first).
// Starts `vite preview` on :4173 unless URL points at a running server.
import { spawn, spawnSync } from 'node:child_process';
const URL_ = process.env.URL || 'http://localhost:4173/';
const up = () => fetch(URL_).then(r => r.ok, () => false);
let server = null;
if (!process.env.URL && !(await up())) {
  server = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !(await up()); i++) await new Promise(r => setTimeout(r, 200));
}
let failed = false;
for (const script of ['e2e/full.mjs', 'e2e/firstrun.mjs', 'e2e/mobile.mjs', 'e2e/presets.mjs', 'e2e/history.mjs', 'e2e/dialog.mjs', 'e2e/psd.mjs', 'e2e/region.mjs', 'e2e/fastpaths.mjs', 'e2e/qa.mjs']) {
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit', env: { ...process.env, URL: URL_ } });
  if (r.status !== 0) { failed = true; console.log(`${script} failed`); }
}
server?.kill();
process.exit(failed ? 1 : 0);
