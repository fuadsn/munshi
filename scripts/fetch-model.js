#!/usr/bin/env node
'use strict';

/**
 * Fetch the offline ear's Hindi model into public/models/ (Vercel build step;
 * locally: npm run build:model). Not kept in git: it is 44 MB.
 *
 * alphacephei.com ships a .zip and sends no CORS header; vosk-browser wants a
 * .tar.gz with one top folder, served from the page's own origin. So: download
 * the pinned zip, check its SHA-256, unzip in memory, write a ustar tar, gzip.
 * Zero dependencies: https, crypto, zlib.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const NAME = 'vosk-model-small-hi-0.22';
const URL_ZIP = `https://alphacephei.com/vosk/models/${NAME}.zip`;
const SHA256 = '7c50a10866889f0ac21d912c20537a055a597ed09fc1d3e5bcd798f9f0017e48';
const OUT = path.join(__dirname, '..', 'public', 'models', `${NAME}.tar.gz`);

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Every file in a zip, from its central directory.
function unzip(zip) {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a zip');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const files = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = zip.readUInt16LE(p + 10);
    const packed = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) { files.push({ name, data: null }); continue; }
    if (method !== 0 && method !== 8) throw new Error(`${name}: zip method ${method} not supported`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    if (data.length !== size) throw new Error(`${name}: size mismatch`);
    files.push({ name, data });
  }
  return files;
}

function tarHeader(name, size, dir) {
  const h = Buffer.alloc(512);
  if (Buffer.byteLength(name) > 100) throw new Error(`name too long for tar: ${name}`);
  h.write(name, 0);
  h.write(dir ? '0000755\0' : '0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(Date.UTC(2022, 2, 17) / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148);
  h.write(dir ? '5' : '0', 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

function tar(files) {
  const parts = [];
  const dirs = new Set();
  for (const f of files) {
    const segs = f.name.split('/').filter(Boolean);
    // Parent folders first, once each.
    for (let i = 1; i < segs.length + (f.data ? 0 : 1); i++) {
      const d = segs.slice(0, i).join('/') + '/';
      if (!dirs.has(d)) { dirs.add(d); parts.push(tarHeader(d, 0, true)); }
    }
    if (!f.data) continue;
    parts.push(tarHeader(f.name, f.data.length, false), f.data, Buffer.alloc((512 - (f.data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

async function main() {
  if (fs.existsSync(OUT)) { console.log(`${path.relative(process.cwd(), OUT)} already there`); return; }
  const zip = process.env.MODEL_ZIP ? fs.readFileSync(process.env.MODEL_ZIP) : await download(URL_ZIP);
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  if (sha !== SHA256) throw new Error(`${NAME}.zip: SHA-256 ${sha}, expected ${SHA256}`);
  const files = unzip(zip).filter((f) => f.name.startsWith(`${NAME}/`));
  if (!files.some((f) => f.name.endsWith('am/final.mdl'))) throw new Error('model zip has no am/final.mdl');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, zlib.gzipSync(tar(files), { level: 6 }));
  console.log(`wrote ${path.relative(process.cwd(), OUT)} (${(fs.statSync(OUT).size / 1e6).toFixed(1)} MB, ${files.length} entries)`);
}

// A failed model download must never fail the deploy: the app ships without
// offline hearing (the download button reports it), unless STRICT_MODEL=1.
main().catch((err) => {
  console.error(`offline model skipped: ${err.message || err}`);
  process.exit(process.env.STRICT_MODEL === '1' ? 1 : 0);
});
