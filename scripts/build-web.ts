/**
 * Static build of the play interface for GitHub Pages: the engine is bundled into a Web Worker
 * that answers the same API as the local server (src/play/server.ts), so the page works with no
 * backend.
 *
 *   npm run build:web        # writes dist-web/index.html and dist-web/worker.js
 */
import { build, type Plugin } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist-web');

/**
 * The engine only touches node:fs to find regulation files on disk; in the browser the regulation
 * is bundled instead (web/worker.ts), so these modules are replaced with inert stubs.
 */
const nodeStubs: Plugin = {
  name: 'node-stubs',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: 'node-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'node-stub' }, () => ({
      contents: `
        export const existsSync = () => false;
        export const readdirSync = () => [];
        export const readFileSync = () => { throw new Error('No file system in the browser'); };
        export const join = (...p) => p.join('/');
        export const dirname = (p) => p.split('/').slice(0, -1).join('/');
        export const fileURLToPath = (u) => String(u);
      `,
      loader: 'js',
    }));
  },
};

mkdirSync(out, { recursive: true });
const result = await build({
  entryPoints: [join(root, 'web/worker.ts')],
  outfile: join(out, 'worker.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  loader: { '.txt': 'text' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"file:///"' },
  plugins: [nodeStubs],
  metafile: true,
  logLevel: 'warning',
});
const html = readFileSync(join(root, 'web/play.html'), 'utf8').replace('<head>', '<head>\n<script>window.VGC_STATIC = true;</script>');
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, '.nojekyll'), '');
const size = Object.values(result.metafile.outputs).reduce((a, o) => a + o.bytes, 0);
console.log(`dist-web/ written (worker.js ${(size / 1024 / 1024).toFixed(1)} MB)`);
