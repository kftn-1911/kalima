/**
 * Builds Kalima and packs the ready-to-load extension into release/kalima-v<version>.zip.
 * The zip holds one folder, "kalima/", which users pick in chrome://extensions → Load unpacked.
 * Written without dependencies: a plain ZIP (deflate) writer.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const arg = (name, fallback = null) => {
  const hit = process.argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : fallback;
};
const target = arg('--target', 'chrome');
const outDir = arg('--out', target === 'firefox' ? 'dist-firefox' : 'dist');
const outName = arg('--name', target === 'firefox' ? `kalima-firefox-v` : `kalima-v`);
// AMO requires manifest.json at the zip root. Chrome install docs use a containing "kalima/" folder.
const rootPrefix = arg('--root', target === 'firefox' ? '' : 'kalima');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs'), `--target=${target}`, `--out=${outDir}`], { stdio: 'inherit' });

const dist = join(root, outDir);
// The build writes package.json's version into the manifest; make sure the zip really carries it.
const built = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')).version;
if (built !== version) { console.error(`${outDir}/manifest.json has version ${built}, expected ${version}.`); process.exit(1); }
const withPrefix = (p) => (rootPrefix ? `${rootPrefix}/${p}` : p);
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else files.push({ zipPath: withPrefix(relative(dist, p).split(sep).join('/')), data: readFileSync(p) });
  }
})(dist);
files.push({ zipPath: withPrefix('LICENSE'), data: readFileSync(join(root, 'LICENSE')) });

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// Fixed timestamp (1 Jan 2026) so the same build gives the same zip.
const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const locals = [], centrals = [];
let offset = 0;
for (const f of files) {
  const name = Buffer.from(f.zipPath, 'utf8');
  const packed = deflateRawSync(f.data, { level: 9 });
  const crc = crc32(f.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); // UTF-8 names
  local.writeUInt16LE(8, 8); local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(f.data.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(DOS_TIME, 12); central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(f.data.length, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
  locals.push(local, name, packed);
  centrals.push(central, name);
  offset += local.length + name.length + packed.length;
}
const cd = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);

mkdirSync(join(root, 'release'), { recursive: true });
const out = join(root, 'release', `${outName}${version}.zip`);
const zip = Buffer.concat([...locals, cd, end]);
writeFileSync(out, zip);
console.log(`\nPacked ${files.length} files → ${relative(root, out)} (${(zip.length / 1024).toFixed(0)} KB)`);
const hint = target === 'firefox'
  ? 'AMO-ready zip (manifest at root). Upload to AMO, or load dist-firefox/manifest.json via about:debugging for temporary testing.'
  : 'Upload it to a GitHub Release. Users: unzip, then chrome://extensions → Developer mode → Load unpacked → the "kalima" folder.';
console.log(hint);
