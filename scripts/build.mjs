// Build script: bundles every extension entry point with esbuild and copies static assets into dist*/.
// Usage: node scripts/build.mjs [--watch] [--target=chrome|firefox] [--out=dir]
import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateIcons } from './icons.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback = null) => {
  const hit = process.argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : fallback;
};
const target = arg('--target', 'chrome');
if (target !== 'chrome' && target !== 'firefox') throw new Error(`Unknown --target: ${target}`);
const dist = join(root, arg('--out', target === 'firefox' ? 'dist-firefox' : 'dist'));
const watch = process.argv.includes('--watch');

/** Every script the extension loads. Content scripts must be classic scripts, so everything is IIFE. */
const entries = {
  'content': 'src/content/index.ts',
  'main-world': 'src/content/main-world.ts',
  'popup': 'src/popup/popup.tsx',
  'options': 'src/options/options.tsx',
  'dashboard': 'src/dashboard/dashboard.tsx',
  'background': 'src/background/index.ts',
};

async function copyStatic() {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(join(root, 'src/manifest.json'), 'utf8'));
  manifest.version = pkg.version; // single source of truth for the version
  if (target === 'firefox') {
    // Firefox MV3: use background scripts (event page semantics) for broad compatibility.
    manifest.background = { scripts: ['background.js'] };
    manifest.browser_specific_settings = {
      gecko: {
        id: 'kalima@kalima.local',
        strict_min_version: '128.0',
        // AMO requires this for new submissions. Kalima sends selected subtitle/word text to
        // translation/dictionary endpoints when those features are used; no account/identity data.
        data_collection_permissions: {
          required: ['websiteContent'],
          optional: [],
        },
      },
      // gecko_android not declared: desktop-only (matches current YouTube support).
    };
    delete manifest.key;
    delete manifest.minimum_chrome_version;
  }
  await writeFile(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await cp(join(root, 'src/popup/popup.html'), join(dist, 'popup.html'));
  await cp(join(root, 'src/popup/popup.css'), join(dist, 'popup.css'));
  await cp(join(root, 'src/options/options.html'), join(dist, 'options.html'));
  await cp(join(root, 'src/options/options.css'), join(dist, 'options.css'));
  await cp(join(root, 'src/dashboard/dashboard.html'), join(dist, 'dashboard.html'));
  await cp(join(root, 'src/dashboard/dashboard.css'), join(dist, 'dashboard.css'));
  await cp(join(root, 'src/_locales'), join(dist, '_locales'), { recursive: true });
  await generateIcons(join(dist, 'icons'));
}

const options = {
  absWorkingDir: root,
  entryPoints: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v])),
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: target === 'firefox' ? 'firefox128' : 'chrome116',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
  logLevel: 'info',
};

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await copyStatic();

if (watch) {
  const ctx = await esbuild.context({
    ...options,
    plugins: [{ name: 'static', setup(b) { b.onEnd(() => copyStatic().catch(console.error)); } }],
  });
  await ctx.watch();
  console.log(`Watching for changes (${target})...`);
} else {
  await esbuild.build(options);
  console.log(`Built ${target} extension into ${dist}/`);
}
