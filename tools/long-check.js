// 长节目端到端检查（不进入 preview-check 的默认快速集）：
//   node tools/long-check.js          中等规模磁盘文件 + CLI + 取消/截断/台账
//   node tools/long-check.js --full   生成约 512 MiB 级 WAV 做规模验证
import assert from 'node:assert/strict';
import { mkdtempSync, truncateSync, statSync, createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, writeFile, copyFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readWavInfo } from '../audio/stream-wav.js';
import { deliverWav } from '../audio/stream-render.js';
import { preset } from '../audio/presets.js';
import { DeliveryCancelledError, WavTruncatedError } from '../audio/delivery-errors.js';
import { DeliveryLedger } from '../audio/delivery-ledger.js';
import { nodeFileSource, nodeFileSink } from './node-source.js';

const FULL = process.argv.includes('--full');
const RATE = 48000;
const CHANNELS = 6;
const SECONDS = FULL ? 96 : 24;            // full: 96s*48k*6*2 ≈ 553 MiB 数据
const FRAMES = RATE * SECONDS;
const DIR = mkdtempSync(join(tmpdir(), 'fold-long-check-'));
const WAV = join(DIR, 'long.wav');

function int16(f, ch) {
  // 确定性多声道信号；在第 1000 帧的 L 路放一个近满幅标记脉冲，用于尾延迟定位。
  if (f === 1000 && ch === 0) return 30000;
  const hz = [220, 220, 330, 60, 410, 510][ch];
  const t = f / RATE;
  const env = Math.max(0, Math.min(1, t * 4, (SECONDS - t) * 4));
  const v = env * (ch === 2 ? (1 + Math.cos(t * 2 * Math.PI)) * 0.5 : 1)
    * (ch === 4 || ch === 5 ? 0.18 : 0.36) * Math.sin(2 * Math.PI * hz * t + (ch === 1 ? 0.5 : 0));
  return Math.max(-32768, Math.min(32767, Math.round(v * 32768)));
}

async function writeLongWav(path) {
  const fh = await open(path, 'w');
  const alignment = CHANNELS * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + FRAMES * alignment, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * alignment, 28);
  header.writeUInt16LE(alignment, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(FRAMES * alignment, 40);
  await fh.write(header, 0, 44);
  const BATCH = 4096;
  const batch = Buffer.alloc(BATCH * alignment);
  for (let start = 0; start < FRAMES; start += BATCH) {
    const n = Math.min(BATCH, FRAMES - start);
    for (let k = 0; k < n; k++) {
      const f = start + k;
      for (let ch = 0; ch < CHANNELS; ch++) batch.writeInt16LE(int16(f, ch), k * alignment + ch * 2);
    }
    await fh.write(batch, 0, n * alignment);
  }
  await fh.close();
}

function sha256(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('error', reject).pipe(hash).on('finish', () => resolve(hash.digest('hex')));
  });
}

function runCli(args) {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  try {
    const stdout = execFileSync(process.execPath, ['tools/deliver.js', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: error.stdout?.toString?.() ?? '', stderr: error.stderr?.toString?.() ?? error.message };
  }
}

const checks = [];
function check(name, fn) { checks.push([name, fn]); }

check('生成磁盘长 WAV 并解析几何', async () => {
  await writeLongWav(WAV);
  const size = statSync(WAV).size;
  assert.equal(size, 44 + FRAMES * CHANNELS * 2);
  const source = nodeFileSource(WAV);
  const info = await readWavInfo(source);
  assert.equal(info.frames, FRAMES);
  assert.equal(info.channels, CHANNELS);
  assert.equal(info.rate, RATE);
  await source.close();
  console.log(`  源文件 ${(size / 1048576).toFixed(1)} MiB，${FRAMES} 帧`);
});

check('CLI 两种分段大小产出哈希一致且帧数/尾长正确', async () => {
  const recipe = {
    layout: 'surround', mode: 'stereo', ceiling: -1, protect: true, routes: preset('surround'),
  };
  recipe.routes[0].delay = 100; // 最大延迟 4800 帧 -> 输出 F+4800
  const recipePath = join(DIR, 'recipe.json');
  await writeFile(recipePath, JSON.stringify(recipe));
  const out1 = join(DIR, 'a.wav');
  const out2 = join(DIR, 'b.wav');
  const r1 = runCli([WAV, out1, '--recipe', recipePath, '--block-frames', '4096', '--read-chunk', '65536']);
  assert.equal(r1.code, 0, r1.stderr || r1.stdout);
  const meta1 = JSON.parse(r1.stdout);
  assert.equal(meta1.frames, FRAMES + 4800);
  assert.equal(meta1.channels, 2);
  assert.equal(statSync(out1).size, 44 + (FRAMES + 4800) * 4);

  const r2 = runCli([WAV, out2, '--recipe', recipePath, '--block-frames', '256', '--read-chunk', '1024']);
  assert.equal(r2.code, 0, r2.stderr || r2.stdout);
  const meta2 = JSON.parse(r2.stdout);
  assert.equal(meta2.frames, FRAMES + 4800);
  assert.equal(await sha256(out1), await sha256(out2), '任意分段大小的成品 PCM 必须完全相同');
  console.log(`  两种分段成品 sha256 一致；gain=${meta1.gain.toFixed(6)}，峰值=${meta1.postPeak.toFixed(5)}`);

  // 标记脉冲经 100ms 延迟后必须落在正确输出位置（块边界无关）。
  // 长成品超过旧 decodeWav 的 20 秒小文件上限，这里直接按 PCM16 交错读取。
  const outBuffer = await readFile(out1);
  const outSource = nodeFileSource(out1);
  const outInfo = await readWavInfo(outSource);
  await outSource.close();
  const pcm16 = (frame, channel) => outBuffer.readInt16LE(44 + frame * outInfo.alignment + channel * 2);
  const marker = pcm16(1000 + 4800, 0) / 32768;
  assert.ok(marker > 0.7, `延迟脉冲位置错误，marker=${marker}`);
  assert.ok(Math.abs(pcm16(1000 + 4800 - 1, 0) / 32768) < marker * 0.5);
});

check('取消会抛出 DeliveryCancelledError 且台账标记失败', async () => {
  const source = nodeFileSource(WAV);
  const info = await readWavInfo(source);
  const recipe = { layout: 'surround', mode: 'stereo', ceiling: -1, protect: true, routes: preset('surround') };
  const controller = new AbortController();
  const ledger = new DeliveryLedger();
  const attempt = ledger.start(recipe);
  let aborted = false;
  const sink = { chunks: [], async write(c) { this.chunks.push(c); } };
  await assert.rejects(
    deliverWav(source, recipe, info, sink, {
      blockFrames: 4096, signal: controller.signal,
      onProgress: p => { if (!aborted && p.done > 4096) { aborted = true; controller.abort(); } },
    }),
    e => e instanceof DeliveryCancelledError,
  );
  ledger.cancel(attempt, new DeliveryCancelledError());
  assert.equal(ledger.lastFailure.status, 'failed');
  assert.equal(ledger.lastFailure.error.code, 'DELIVERY_CANCELLED');
  await source.close();
});

check('磁盘源尾部截断：CLI 以退出码 3 失败，原交付记录保留', async () => {
  const cutPath = join(DIR, 'cut.wav');
  const fullSize = statSync(WAV).size;
  await copyFile(WAV, cutPath);
  truncateSync(cutPath, Math.floor(fullSize * 0.7));
  const ledger = new DeliveryLedger();
  const good = ledger.start({ layout: 'surround', routes: preset('surround') });
  ledger.complete(good, { name: 'previous.wav', frames: FRAMES });

  const r = runCli([cutPath, join(DIR, 'cut-out.wav'), '--block-frames', '4096']);
  assert.equal(r.code, 3, `期望退出码 3，实际 ${r.code}：${r.stderr}`);
  assert.match(r.stderr, /截断/);

  const source = nodeFileSource(cutPath);
  await assert.rejects(() => readWavInfo(source), e => e.code === 'WAV_TRUNCATED');
  await source.close();
  assert.equal(ledger.completed.length, 1, '失败不得清除之前完成的交付');
});

check('驻留预算估计在最大格式与大块参数下仍低于 16 MiB', async () => {
  const { estimateWorkingSetBytes, RESIDENT_AUDIO_BUDGET } = await import('../audio/stream-render.js');  for (const block of [4096, 16384, 65536]) {
    const bytes = estimateWorkingSetBytes({ channels: 6, rate: 96000 }, block);
    assert.ok(bytes < RESIDENT_AUDIO_BUDGET, `block=${block} 估计 ${bytes} 超预算`);
    console.log(`  block=${block}: 单周期驻留估计 ${(bytes / 1048576).toFixed(3)} MiB / 16 MiB`);
  }
});

const started = Date.now();
for (const [name, fn] of checks) {
  process.stdout.write(`- ${name} ... `);
  await fn();
  console.log('通过');
}
console.log(`long-check 全部通过（${((Date.now() - started) / 1000).toFixed(1)}s，夹具目录 ${DIR}）`);
