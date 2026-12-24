import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const version = `${new Date().toISOString().slice(0, 10)} ${(process.env.GITHUB_SHA ?? 'lokal').slice(0, 7)}`;

/** Write dist/sw.js with the list of built files; its version changes whenever a file does. */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    closeBundle() {
      const files = (readdirSync('dist', { recursive: true, withFileTypes: true }))
        .filter((f) => f.isFile() && f.name !== 'sw.js')
        .map((f) => join(f.parentPath, f.name).replaceAll('\\', '/').replace(/^dist\//, ''))
        .sort();
      const hash = (names: string[]) => {
        const h = createHash('sha256');
        for (const f of names) h.update(f).update(readFileSync(join('dist', f)));
        return h.digest('hex').slice(0, 12);
      };
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', hash(files))
        .replace('__MODELS__', hash(files.filter((f) => f.startsWith('models/'))))
        .replace('__FILES__', JSON.stringify(['./', ...files.filter((f) => f !== 'index.html')]));
      writeFileSync('dist/sw.js', source);
    },
  };
}

export default defineConfig({
  base: './',
  define: { __VERSION__: JSON.stringify(version) },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  plugins: [serviceWorker()],
});
