// 生成交件核验的标准检验来件（确定性、无外部数据）。
// 覆盖任务要求的三类关键现象：
//   1) 原录音/成品中保留的原有静音（带供应商首尾零填充仍须精确归位）；
//   2) 两件部分相同（共享长相同帧段，但全段归属仍可区分）；
//   3) 一次末样点被改的来件（必须判来件不符并拒绝）。
// 另含：重封装附加块、乱序无编号分件、归属歧义、源换、配方锁错、旧件存档。
import {mkdirSync, writeFileSync, copyFileSync} from 'node:fs';
import path from 'node:path';
import {encodeWav} from '../audio/encode.js';
import {createCredential, buildApprovedWav} from '../audio/delivery/credential.js';
import {wrapPcmWav, readWavPcm, appendRiffChunk} from '../audio/delivery/pcm.js';

export const FIXTURE_RATE = 16000;
export const FIXTURE_FRAMES = 12000;
export const SILENCE_INTERVAL = [2400, 3200];
export const PERIOD = 1000;
export const PAD_CAP = 64;
export const DELAY_MS = 8; // 16 kHz 下 = 128 帧

// 一个在周期内有脉冲/斜坡、且含精确零点的整数形状（取值 ≤ 8000）。
function periodPattern() {
  const p = new Int16Array(PERIOD);
  for (let k = 0; k < PERIOD; k++) {
    let v;
    if (k < 120) v = 6000 * Math.sin((Math.PI * k) / 120);
    else if (k < 260) v = -4000 * Math.sin((Math.PI * (k - 120)) / 140);
    else v = (2000 * (k - 260)) / (PERIOD - 260) - 1000;
    p[k] = Math.round(v);
  }
  return p;
}

export function challengeRecipe() {
  return {
    layout: 'surround',
    mode: 'stereo',
    ceiling: -1,
    protect: true,
    routes: [
      {channel: 'L', gains: [1, 0], delay: 0, muted: false},
      {channel: 'R', gains: [0, 1], delay: 0, muted: false},
      {channel: 'C', gains: [0.5, 0.5], delay: 0, muted: false},
      {channel: 'LFE', gains: [0, 0], delay: 0, muted: true},
      {channel: 'Ls', gains: [0.5, 0], delay: DELAY_MS, muted: false},
      {channel: 'Rs', gains: [0, 0.5], delay: DELAY_MS, muted: false},
    ],
  };
}

// 构造六声道原录音 WAV（PCM16）。variant='other' 生成另一份不同源。
export function buildSourceWav(variant = 'challenge') {
  const rate = FIXTURE_RATE, frames = FIXTURE_FRAMES;
  if (variant === 'other') {
    // 不同频率/形状的另一份同格式源（模拟供应商交回了别的原录音）。
    const hz = [330, 220, 440, 0, 176, 264];
    const samples = hz.map((f, c) => Float32Array.from({length: frames}, (_, i) => {
      const t = i / rate;
      return f === 0 ? 0 : 0.2 * Math.sin(2 * Math.PI * f * t + c * 0.7);
    }));
    return encodeWav(samples, rate);
  }
  const pattern = periodPattern();
  const channelGain = [1, 0.8, 0.55, 0, 0.4, 0.3];
  const [s0, s1] = SILENCE_INTERVAL;
  const samples = channelGain.map(g => Float32Array.from({length: frames}, (_, i) => {
    if (i >= s0 && i < s1) return 0; // 原有静音：全声道精确零帧
    return Math.round(pattern[i % PERIOD] * g) / 32768;
  }));
  return encodeWav(samples, rate);
}

function longestZeroRun(pcm) {
  let best = {start: 0, end: 0, frames: 0};
  let runStart = -1;
  for (let f = 0; f <= pcm.frames; f++) {
    let zero = false;
    if (f < pcm.frames) {
      const off = f * pcm.frameBytes;
      zero = true;
      for (let k = 0; k < pcm.frameBytes; k++) if (pcm.data[off + k] !== 0) { zero = false; break; }
    }
    if (zero && runStart < 0) runStart = f;
    if (!zero && runStart >= 0) {
      const len = f - runStart;
      if (len > best.frames) best = {start: runStart, end: f, frames: len};
      runStart = -1;
    }
  }
  return best;
}

function zeroFrames(frames, channels) {
  return new Uint8Array(frames * channels * 2);
}

// 由范围分段 + 首尾零填充构造一件无编号分件 WAV（返回 ArrayBuffer）。
export function buildPartWav(approvedPcm, range, padHead, padTail, channels = approvedPcm.channels) {
  const fb = approvedPcm.frameBytes;
  const core = approvedPcm.data.subarray(range.start * fb, range.end * fb);
  const head = zeroFrames(padHead, channels);
  const tail = zeroFrames(padTail, channels);
  const pcm = new Uint8Array(head.length + core.length + tail.length);
  pcm.set(head, 0); pcm.set(core, head.length); pcm.set(tail, head.length + core.length);
  return wrapPcmWav({rate: approvedPcm.rate, channels, data: pcm});
}

// 修改一件分件“核心最后一个样点”（即该批准范围末样点），返回新 WAV。
export function tamperLastCoreSample(partWav, range, padHead, channels) {
  const pcm = readWavPcm(partWav);
  const fb = pcm.frameBytes;
  const lastSampleByte = (padHead + (range.end - range.start) - 1) * fb + (channels - 1) * 2;
  const view = new DataView(pcm.data.buffer, pcm.data.byteOffset, pcm.data.byteLength);
  const value = view.getInt16(lastSampleByte, true);
  view.setInt16(lastSampleByte, value < 32767 ? value + 1 : value - 1, true);
  return wrapPcmWav({rate: pcm.rate, channels: pcm.channels, data: pcm.data});
}

// 任意 LIST 附加块载荷（riff 解析器按顶层音块跳过，不解释其内部结构）。
const LIST_PAYLOAD = new TextEncoder().encode('INFO-vendor-repack-metadata-0123456789');

// 生成完整夹具树并返回内存中的工件与坐标。
export function buildFixtureBundle(rootDir) {
  mkdirSync(rootDir, {recursive: true});
  const write = (rel, bytes) => {
    const full = path.join(rootDir, rel);
    mkdirSync(path.dirname(full), {recursive: true});
    writeFileSync(full, Buffer.from(bytes));
    return full;
  };

  const sourceBytes = buildSourceWav('challenge');
  const otherSourceBytes = buildSourceWav('other');
  const recipe = challengeRecipe();

  // 用与核验完全相同的当前规则路径产出批准成品。
  const built = buildApprovedWav(sourceBytes, recipe);
  const approvedBytes = built.approvedBytes;
  const approvedPcm = readWavPcm(approvedBytes);
  const F = approvedPcm.frames;
  const delayFrames = Math.round((recipe.routes[4].delay * approvedPcm.rate) / 1000); // 128
  const zeroRun = longestZeroRun(approvedPcm);
  const periodicStart = SILENCE_INTERVAL[1] + delayFrames; // 3328：此后输出严格 P 周期

  if (zeroRun.frames < 500) throw Error(`夹具设计失败：原有静音零帧段只有 ${zeroRun.frames} 帧`);
  const probeA = approvedPcm.data.subarray(periodicStart * approvedPcm.frameBytes,
    (periodicStart + PERIOD) * approvedPcm.frameBytes);
  const probeB = approvedPcm.data.subarray((periodicStart + PERIOD) * approvedPcm.frameBytes,
    (periodicStart + 2 * PERIOD) * approvedPcm.frameBytes);
  for (let i = 0; i < probeA.length; i++) if (probeA[i] !== probeB[i])
    throw Error('夹具设计失败：周期重复块不一致');

  // 挑战分件：6 个连续范围；R2 是纯原有静音；R4 整段等于 R5 的前 1000 帧（部分相同）。
  const challengeRanges = [
    {id: 'R1', start: 0, end: zeroRun.start},
    {id: 'R2', start: zeroRun.start, end: zeroRun.end},
    {id: 'R3', start: zeroRun.end, end: periodicStart},
    {id: 'R4', start: periodicStart, end: periodicStart + PERIOD},
    {id: 'R5', start: periodicStart + PERIOD, end: periodicStart + PERIOD + 1200},
    {id: 'R6', start: periodicStart + PERIOD + 1200, end: F},
  ];
  const padPlan = [
    {head: 18, tail: 40}, {head: 0, tail: PAD_CAP}, {head: 33, tail: 7},
    {head: PAD_CAP, tail: PAD_CAP}, {head: 12, tail: 22}, {head: 5, tail: 0},
  ];
  // 无编号文件名 + 固定乱序映射（文件名不暴露范围编号）。
  const fileOrder = [
    {file: 'vendor-piece-alpha.wav', rangeIndex: 3},   // R4
    {file: 'vendor-piece-bravo.wav', rangeIndex: 0},  // R1
    {file: 'vendor-piece-charlie.wav', rangeIndex: 5}, // R6（末样点被改候选）
    {file: 'vendor-piece-delta.wav', rangeIndex: 1},   // R2 静音
    {file: 'vendor-piece-echo.wav', rangeIndex: 4},    // R5
    {file: 'vendor-piece-foxtrot.wav', rangeIndex: 2}, // R3
  ];

  const challengeCredential = createCredential({
    sourceBytes, recipe, approvedBytes, split: {ranges: challengeRanges}, paddingCapFrames: PAD_CAP,
  });
  write('challenge/credential.json', JSON.stringify(challengeCredential, null, 2));
  write('challenge/source.wav', sourceBytes);
  write('challenge/approved.wav', approvedBytes);
  write('challenge/source-repacked.wav', appendRiffChunk(sourceBytes, 'LIST', LIST_PAYLOAD));
  write('challenge/approved-repacked.wav', appendRiffChunk(approvedBytes, 'LIST', LIST_PAYLOAD));

  const challengeParts = [];
  for (const spec of fileOrder) {
    const range = challengeRanges[spec.rangeIndex];
    const pad = padPlan[spec.rangeIndex];
    let wav = buildPartWav(approvedPcm, range, pad.head, pad.tail);
    if (spec.rangeIndex === 1 || spec.rangeIndex === 3)
      wav = appendRiffChunk(wav, 'LIST', LIST_PAYLOAD); // 部分分件也被重封装
    write(path.join('challenge/parts', spec.file), wav);
    challengeParts.push({id: spec.file, name: spec.file, bytes: wav,
      rangeId: range.id, padHead: pad.head, padTail: pad.tail});
  }

  // 末样点被改的来件包：复制挑战包，仅把 R6（charlie）核心末样点 +1。
  const tamperDir = path.join(rootDir, 'tamper');
  write('tamper/credential.json', JSON.stringify(challengeCredential, null, 2));
  write('tamper/source.wav', sourceBytes);
  write('tamper/approved.wav', approvedBytes);
  const tamperParts = [];
  for (const spec of fileOrder) {
    const range = challengeRanges[spec.rangeIndex];
    const pad = padPlan[spec.rangeIndex];
    let wav = buildPartWav(approvedPcm, range, pad.head, pad.tail);
    if (spec.rangeIndex === 5) {
      wav = tamperLastCoreSample(wav, range, pad.head, approvedPcm.channels);
      wav = appendRiffChunk(wav, 'JUNK', new TextEncoder().encode('tampered vendor repack'));
    }
    write(path.join('tamper/parts', spec.file), wav);
    tamperParts.push({id: spec.file, name: spec.file, bytes: wav, rangeId: range.id});
  }

  // 整件模式正例（源与整件均重封装，附加块变化不影响 PCM 身份）。
  const wholeCredential = challengeCredential; // 同一把锁即可，范围不影响整件核验
  write('whole-ok/credential.json', JSON.stringify(wholeCredential, null, 2));
  write('whole-ok/source.wav', appendRiffChunk(sourceBytes, 'LIST', LIST_PAYLOAD));
  write('whole-ok/delivery.wav', appendRiffChunk(approvedBytes, 'JUNK', new TextEncoder().encode('repacked whole')));

  // 源换包：凭据锁的是挑战源，交回另一份原录音 + 正确批准整件。
  write('source-swap/credential.json', JSON.stringify(challengeCredential, null, 2));
  write('source-swap/source-other.wav', otherSourceBytes);
  write('source-swap/delivery.wav', approvedBytes);

  // 配方落错包：凭据里锁定的配方被改（C 路系数减半），源与批准整件仍为真。
  const wrongRecipeCredential = JSON.parse(JSON.stringify(challengeCredential));
  wrongRecipeCredential.id = challengeCredential.id + 'wrong';
  wrongRecipeCredential.recipe.routes[2].gains = [0.25, 0.25];
  write('recipe-wrong/credential.json', JSON.stringify(wrongRecipeCredential, null, 2));
  write('recipe-wrong/source.wav', sourceBytes);
  write('recipe-wrong/delivery.wav', approvedBytes);

  // 归属歧义包：两个等长且逐字节相同的范围（一个周期块重复两次），
  // 对应两件核心相同、零填充不同的无编号分件，乱序回传。
  const ambiguousRanges = [
    {id: 'A1', start: 0, end: zeroRun.start},
    {id: 'A2', start: zeroRun.start, end: periodicStart},
    {id: 'A3', start: periodicStart, end: periodicStart + PERIOD},
    {id: 'A4', start: periodicStart + PERIOD, end: periodicStart + 2 * PERIOD},
    {id: 'A5', start: periodicStart + 2 * PERIOD, end: F},
  ];
  const ambiguousCredential = createCredential({
    sourceBytes, recipe, approvedBytes, split: {ranges: ambiguousRanges}, paddingCapFrames: PAD_CAP,
  });
  write('ambiguous/credential.json', JSON.stringify(ambiguousCredential, null, 2));
  write('ambiguous/approved.wav', approvedBytes);
  const ambPlan = [
    {file: 'piece-1.wav', rangeIndex: 0, head: 9, tail: 3},
    {file: 'piece-2.wav', rangeIndex: 2, head: 8, tail: 16},   // A3 周期块
    {file: 'piece-3.wav', rangeIndex: 4, head: 2, tail: 30},
    {file: 'piece-4.wav', rangeIndex: 3, head: 40, tail: 2},  // A4 同一周期块
    {file: 'piece-5.wav', rangeIndex: 1, head: 0, tail: 64},
  ];
  const ambiguousParts = [];
  for (const spec of ambPlan) {
    const range = ambiguousRanges[spec.rangeIndex];
    const wav = buildPartWav(approvedPcm, range, spec.head, spec.tail);
    write(path.join('ambiguous/parts', spec.file), wav);
    ambiguousParts.push({id: spec.file, name: spec.file, bytes: wav});
  }

  // 旧件存档：上一版交付（不同配方），用于“失败保留旧件”。
  const oldRecipe = {
    layout: 'surround', mode: 'mono', ceiling: -3, protect: true,
    routes: [
      {channel: 'L', gains: [1, 0], delay: 0, muted: false},
      {channel: 'R', gains: [0, 1], delay: 0, muted: false},
      {channel: 'C', gains: [1, 1], delay: 0, muted: false},
      {channel: 'LFE', gains: [0, 0], delay: 0, muted: true},
      {channel: 'Ls', gains: [0, 0], delay: 0, muted: true},
      {channel: 'Rs', gains: [0, 0], delay: 0, muted: true},
    ],
  };
  const oldBuilt = buildApprovedWav(sourceBytes, oldRecipe);
  write('old-store/approved-old.wav', oldBuilt.approvedBytes);
  copyFileSync(path.join(rootDir, 'old-store/approved-old.wav'), path.join(rootDir, 'old-store/current.wav'));

  return {
    rootDir,
    coords: {rate: FIXTURE_RATE, frames: F, delayFrames, zeroRun, periodicStart, period: PERIOD, padCap: PAD_CAP},
    sourceBytes, otherSourceBytes, recipe, approvedBytes, approvedPcm,
    challengeCredential, challengeRanges, challengeParts, tamperParts,
    wholeCredential, wrongRecipeCredential,
    ambiguousCredential, ambiguousParts, ambiguousRanges,
    oldApprovedBytes: oldBuilt.approvedBytes,
  };
}
