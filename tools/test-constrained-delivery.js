import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {
  readProtectedStereo, writePcm16, readBackPcm16, deliverProtected,
} from '../audio/constrained-delivery.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'constrained-deliver-cli.js');

// 构造一个 IEEE float32 双声道 WAV（轻底噪、含尾音式近整数样点）。
function makeFloatWav(rate, frames, gen) {
  const alignment = 8; // 2ch * 4 bytes
  const dataBytes = frames * alignment;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const u16 = (i, n) => v.setUint16(i, n, true);
  const u32 = (i, n) => v.setUint32(i, n, true);
  const label = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  label(0, 'RIFF'); u32(4, buf.byteLength - 8); label(8, 'WAVEfmt '); u32(16, 16);
  u16(20, 3); u16(22, 2); u32(24, rate); u32(28, rate * alignment);
  u16(32, alignment); u16(34, 32);
  label(36, 'data'); u32(40, dataBytes);
  for (let i = 0; i < frames; i++) {
    const [l, r] = gen(i);
    v.setFloat32(44 + i * 8, l / 32768, true);
    v.setFloat32(44 + i * 8 + 4, r / 32768, true);
  }
  return buf;
}

// 1) 读取 float32：理想码应保留小数。
{
  const wav = makeFloatWav(16000, 8, (i) => [1000 + 0.3, 1002 + 0.3]);
  const src = readProtectedStereo(wav);
  assert.equal(src.frames, 8);
  assert.ok(Math.abs(src.left[0] - 1000.3) < 1e-2);
  assert.equal(src.rate, 16000);
}

// 2) 也能读 PCM16 立体声（整码无损）。
{
  const codes = [Int32Array.from([100, 200, -300]), Int32Array.from([102, 202, -298])];
  const wav = writePcm16(codes, 16000);
  const src = readProtectedStereo(wav);
  assert.deepEqual([...src.left], [100, 200, -300]);
  assert.deepEqual([...src.right], [102, 202, -298]);
}

// 3) 端到端交付：回读折叠逐帧一致、波形即整码、最坏窗在限额内。
{
  const frames = 200;
  const wav = makeFloatWav(16000, frames, (i) => {
    const base = 5000 + (i % 7) * 13;
    const f = i % 2 === 0 ? 0.25 : 0.75; // 互补分数，利于限额满足
    return [base + f, base + 2 + f];
  });
  const report = deliverProtected(wav, 1, 32);
  assert.equal(report.frames, frames);
  // 回读的整码与交付整码完全一致（试听即整数波形）。
  const back = readBackPcm16(report.stereoBytes);
  assert.deepEqual([...back.codes[0]], [...report.stereoCodes[0]]);
  // 折叠逐帧。
  for (let i = 0; i < frames; i++) {
    assert.equal((back.codes[0][i] + back.codes[1][i]) / 2, report.monoCodes[i]);
  }
  report.readbackWorst.forEach((w) => assert.ok(w.abs <= 1 + 1e-9));
  // 立体声与单声道帧数/采样率一致。
  const mb = readBackPcm16(report.monoBytes);
  assert.equal(mb.frames, frames);
  assert.equal(mb.channels, 1);
  assert.equal(back.rate, mb.rate);
}

// 4) 无候选样点：超出 PCM16 邻域应抛 sample 诊断。
{
  const wav = makeFloatWav(16000, 1, () => [32767.6, 32767.6]);
  assert.throws(() => deliverProtected(wav, 1, 32), (e) => e.kind === 'sample');
}

// 5) CLI：成对交付、不覆盖、只交一份。
{
  const dir = mkdtempSync(join(tmpdir(), 'constrained-'));
  try {
    const input = join(dir, 'in.wav');
    const wav = makeFloatWav(16000, 128, (i) => {
      const base = 8000 + (i % 5) * 31;
      const f = i % 2 === 0 ? 0.3 : 0.7;
      return [base + f, base + 1 + f];
    });
    writeFileSync(input, Buffer.from(wav));
    const sOut = join(dir, 's.wav'), mOut = join(dir, 'm.wav');
    const run = (extra) => execFileSync('node',
      [CLI, input, '--limit', '16', ...extra],
      {encoding: 'utf8'});
    const log = run(['--stereo', sOut, '--mono', mOut]);
    assert.ok(log.includes('写出 stereo') && log.includes('写出 mono'));
    assert.ok(existsSync(sOut) && existsSync(mOut));
    // 拒绝覆盖。
    assert.throws(() => run(['--stereo', sOut, '--mono', join(dir, 'm2.wav')]), /拒绝覆盖/);
    // 只交一份普通 WAV。
    const only = join(dir, 'only.wav');
    const log2 = run(['--only', 'mono', '--mono', only]);
    assert.ok(log2.includes('写出 mono') && !log2.includes('stereo'));
    const onlyBuf = readFileSync(only);
    const single = readBackPcm16(onlyBuf.buffer.slice(
      onlyBuf.byteOffset, onlyBuf.byteOffset + onlyBuf.byteLength));
    assert.equal(single.channels, 1);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

// 6) CLI 无解：退出码非零且不创建任何输出。
{
  const dir = mkdtempSync(join(dir0(), 'constrained-fail-'));
  try {
    const input = join(dir, 'in.wav');
    // 限额 0、单个非整数自由帧，必无解。
    const wav = makeFloatWav(16000, 1, () => [10.3, 12.3]);
    writeFileSync(input, Buffer.from(wav));
    const out = join(dir, 'x.wav');
    let code = 0;
    try {
      execFileSync('node', [CLI, input, '--limit', '0',
        '--only', 'mono', '--mono', out], {encoding: 'utf8'});
    } catch (e) { code = e.status; }
    assert.notEqual(code, 0);
    assert.ok(!existsSync(out));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}
function dir0() { return tmpdir(); }

console.log('交付管线与 CLI 测试通过');
