// Copies the shipped web app into native/www and makes it native-safe.
// Run before every `cap sync`. It never edits ../public — source of truth stays there.
import { cp, mkdir, readdir, readFile, rm, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const src = path.join(root, 'public');
const out = path.join(here, 'www');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(src, out, { recursive: true });

const FLAG = '<script>window.MUYASSAR_NATIVE=true;</script>';
const SW_GUARDS = [
  'if ("serviceWorker" in navigator) {',
  "if ('serviceWorker' in navigator) {",
];

let htmlFiles = 0, swPatched = 0, flagged = 0;

for (const file of await readdir(out)) {
  if (!file.endsWith('.html')) continue;
  const p = path.join(out, file);
  let html = await readFile(p, 'utf8');
  const before = html;

  // 1. No service worker inside the Android shell: Capacitor serves from
  //    https://localhost and a cached shell only gets in the way of updates.
  for (const guard of SW_GUARDS) html = html.split(guard).join('if (false) {');
  if (html !== before) swPatched++;

  // 2. Tell the app it is native (safe-area padding, no install prompts).
  if (!html.includes('MUYASSAR_NATIVE')) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${FLAG}`);
    flagged++;
  }

  await writeFile(p, html);
  htmlFiles++;
}

const size = async (f) => (await stat(path.join(out, f))).size.toLocaleString();
console.log(`www ready: ${htmlFiles} html files, ${swPatched} service-worker guards disabled, ${flagged} flagged native`);
for (const f of ['index.html', 'admin.html']) {
  try { console.log(`  ${f.padEnd(11)} ${await size(f)} bytes`); } catch { /* optional */ }
}
