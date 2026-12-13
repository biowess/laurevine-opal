// Project guardrails: npm run check
//  - every JS file parses
//  - every icon("name") exists in the generated icon set
//  - every var(--token) used in CSS is defined in tokens.css
//  - preload channel lists match the handlers/events in main
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'vendor' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    statSync(full).isDirectory() ? walk(full, out) : out.push(full);
  }
  return out;
};
const files = walk(root);
const rel = (f) => path.relative(root, f);

for (const f of files.filter((f) => /\.(js|mjs)$/.test(f))) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { problems.push(`Syntax error in ${rel(f)}\n${e.stderr}`); }
}

const { iconData } = await import(path.join(root, 'renderer/src/ui/icon-data.js'));
for (const f of files.filter((f) => f.startsWith(path.join(root, 'renderer', 'src')) && f.endsWith('.js'))) {
  for (const m of readFileSync(f, 'utf8').matchAll(/\bicon\(\s*['"]([a-z0-9-]+)['"]/g)) {
    if (!iconData[m[1]]) problems.push(`${rel(f)}: unknown icon "${m[1]}"`);
  }
}

const css = files.filter((f) => f.endsWith('.css'));
// Per-element custom properties (swatch/dot color, page zoom, range fill, PDF.js text layer) are allowed besides the tokens.
const LOCAL = [
  '--c', '--zoom', '--rot',
  '--fill', '--pw', '--ph', '--inv-zoom', '--tw', '--th',
  '--total-scale-factor', '--min-font-size', '--text-scale-factor',
  '--font-height', '--rotate', '--scale-x', '--min-font-size-inv', '--place-cursor',
];
const defined = new Set([...readFileSync(path.join(root, 'renderer/styles/tokens.css'), 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]).concat(LOCAL));
for (const f of css) {
  for (const m of readFileSync(f, 'utf8').matchAll(/var\((--[a-z0-9-]+)/g)) {
    if (!defined.has(m[1])) problems.push(`${rel(f)}: undefined token ${m[1]}`);
  }
}

const list = (src, name) => [...(src.match(new RegExp(`${name}\\s*=\\s*\\[([^\\]]*)\\]`))?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]).sort().join(',');
const preload = readFileSync(path.join(root, 'preload/preload.cjs'), 'utf8');
const ipc = readFileSync(path.join(root, 'main/ipc.js'), 'utf8');
const win = readFileSync(path.join(root, 'main/window.js'), 'utf8');
const handled = [...ipc.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]).sort().join(',');
const sent = [...win.matchAll(/\.send\('([^']+)'/g)].map((m) => m[1]).sort().join(',');
if (list(preload, 'INVOKE') !== handled) problems.push('preload INVOKE list does not match ipcMain.handle channels in main/ipc.js');
if (list(preload, 'EVENTS') !== sent) problems.push('preload EVENTS list does not match webContents.send channels in main/window.js');

if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`OK: ${files.filter((f) => /\.(js|mjs)$/.test(f)).length} scripts, ${css.length} stylesheets, ${Object.keys(iconData).length} icons.`);
