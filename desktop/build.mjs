// Baut Hauptprozess, Vorladeskript, Oberfläche und die mitgelieferten Server-Prozesse nach dist/.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });

const node = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: false,
  logLevel: 'warning',
  // diese zwei bringen eigene Dateien mit und bleiben als Pakete erhalten
  external: ['electron', '@anthropic-ai/claude-agent-sdk', 'playwright-core'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};

await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', external: [...node.external, './local-claude.ts'] , plugins: [localSplit()] }),
  build({ ...node, entryPoints: ['src/main/local-claude.ts'], outfile: 'dist/local-claude.js' }),
  build({ ...node, entryPoints: ['../server/src/main.ts'], outfile: 'dist/server.mjs' }),
  build({ ...node, entryPoints: ['../server/src/keeper/main.ts'], outfile: 'dist/keeper.mjs' }),
  build({ entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'warning' }),
  build({ entryPoints: ['src/main/web/page-preload.ts'], outfile: 'dist/page-preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'warning' }),
  build({ entryPoints: ['src/renderer/index.tsx'], outfile: 'dist/renderer/index.js', bundle: true, format: 'esm', target: 'chrome140', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning' }),
]);

for (const file of ['index.html', 'eddie.css']) cpSync(`src/renderer/${file}`, `dist/renderer/${file}`);
for (const file of ['tokens.css', 'kit.css', 'icons.css', 'icons.js']) cpSync(`src/renderer/style/${file}`, `dist/renderer/${file}`);
cpSync('src/main/input.ps1', 'dist/input.ps1');

/** Der Hauptprozess lädt „Lokal Claude“ erst bei Bedarf. */
function localSplit() {
  return {
    name: 'local-split',
    setup(b) {
      b.onResolve({ filter: /^\.\/local-claude\.ts$/ }, () => ({ path: './local-claude.js', external: true }));
    },
  };
}
