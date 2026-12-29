import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const dir = new URL('../public/bank/', import.meta.url);
const target = new URL('GeneralUser-GS.sf2', dir);
const revision = '97049183643d5fc5a9322a69c5b09efb667c6c3a';
const url = `https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/${revision}/GeneralUser-GS.sf2`;
const digest = '9575028c7a1f589f5770fccc8cff2734566af40cd26ed836944e9a5152688cfe';

function verify(bytes) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error('GeneralUser GS 2.0.3 校验失败，请检查音色库版本和文件完整性。');
  }
}

async function download() {
  console.log('正在下载 GeneralUser GS 2.0.3 (31 MiB)…');
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } catch (cause) {
    throw new Error('下载失败，可用 npm run prepare:windows -- "本地音色.sf2" 导入。见 docs/windows-gm.md。', { cause });
  }
}

// Reuse verified banks offline. Leave any mismatched local file untouched.
await mkdir(dir, { recursive: true });
const existing = await readFile(target).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
const bank = existing ?? (process.argv[2] ? await readFile(process.argv[2]) : await download());
verify(bank);
if (!existing) await writeFile(target, bank, { flag: 'wx' });

const modules = new URL('../node_modules/', import.meta.url);
await copyFile(new URL('spessasynth_lib/dist/spessasynth_processor.min.js', modules), new URL('processor.js', dir));
for (const pkg of ['spessasynth_lib', 'spessasynth_core', 'fflate', 'stb-vorbis']) {
  await copyFile(new URL(`${pkg}/LICENSE`, modules), new URL(`${pkg}-LICENSE.txt`, dir));
}
console.log('已校验 GeneralUser GS，离线音源就绪。');
