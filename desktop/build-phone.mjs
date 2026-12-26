// Baut die Oberfläche der PC-App auch für das Handy: dieselben Ansichten, in einer WebView der Handy-App.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;
const renderer = join(here, 'src/renderer');
const out = join(here, '../android/app/src/eddie/assets/eddie-web');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(renderer, 'index.tsx')],
  outfile: join(out, 'index.js'),
  bundle: true,
  format: 'iife',
  target: 'chrome110',
  jsx: 'automatic',
  minify: true,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

cpSync(join(renderer, 'eddie.css'), join(out, 'eddie.css'));
cpSync(join(renderer, 'phone-bridge.js'), join(out, 'bridge.js'));
for (const file of ['tokens.css', 'kit.css', 'icons.css', 'icons.js']) cpSync(join(renderer, 'style', file), join(out, file));

// dieselbe Seite wie am PC, nur mit der Brücke zur App statt der zu Electron
const page = readFileSync(join(renderer, 'index.html'), 'utf8')
  .replace('<script type="module" src="index.js"></script>', '<script src="bridge.js"></script>\n  <script src="index.js"></script>')
  .replace('content="width=device-width, initial-scale=1"', 'content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover"');
if (!page.includes('bridge.js')) throw new Error('index.html passt nicht mehr zum Handy-Bau');
writeFileSync(join(out, 'index.html'), page);
