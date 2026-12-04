// 长节目分段渲染核心。
//
// 与 audio/render.js 的整文件路径保持同一套数学语义：
//   compileRoutes 的整数样点延迟 -> downmix 的路由顺序累加
//   -> fold 的 (L+R)*0.5 -> headroom 的全篇单一增益 -> PCM16 量化。
//
// 分段策略：按“输出帧块”驱动。每个输出块 [j0,j1) 只回读所需的源帧窗口
// [j0-最大延迟, j1-最小延迟)，窗口按帧对齐、按读取分块拼齐。
// 每个输出帧严格按路由数组顺序逐项累加，因此无论 blockFrames 或底层
// readAt 分段大小如何变化，每个输出样点的浮点累加顺序都与小文件路径一致，
// 编码出的 PCM16 字节逐字节相同，有效帧数也相同。
import { validateRecipe } from './recipe.js';
import { compileRoutes } from './delay.js';
import { meter, db } from './meter.js';
import { wavHeaderBytes, encodePcm16Sample } from './encode.js';
import { readExactAt, DEFAULT_READ_CHUNK } from './stream-wav.js';
import { DeliveryCancelledError } from './delivery-errors.js';

export const DEFAULT_BLOCK_FRAMES = 4096;
export const MAX_DELAY_MS = 100;
export const PEAK_CEILING_FULL = 32767 / 32768;

export function positiveInt(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value <= 0) throw Error('分段帧数必须是正整数。');
  return value;
}

export function activeRoutes(routes) {
  return routes.filter(r => !r.muted && r.gains.some(g => g !== 0));
}

// 有效输出帧数 = 源帧数 + 有效路由的最大延迟；没有有效路由时尾部为 0。
export function outputFrameCount(sourceFrames, routes) {
  const live = activeRoutes(routes);
  return sourceFrames + Math.max(0, ...live.map(r => r.frames));
}

// 校验配方并编译路由，返回两趟渲染共用的几何/路由描述。
export function prepareDelivery(recipe, info) {
  // validateRecipe 只使用 source.samples.length 核对布置声道数。
  validateRecipe(recipe, { samples: Array.from({ length: info.channels }) });
  const routes = compileRoutes(recipe.routes, info.rate);
  const live = activeRoutes(routes);
  const tail = Math.max(0, ...live.map(r => r.frames));
  const frames = info.frames;
  const outFrames = frames + tail;
  const dmax = live.reduce((m, r) => Math.max(m, r.frames), 0);
  const dmin = live.reduce((m, r) => Math.min(m, r.frames), 0);
  return {
    recipe,
    mode: recipe.mode,
    routes,
    live,
    frames,
    outFrames,
    tail,
    dmax,
    dmin,
    outChannels: recipe.mode === 'mono' ? 1 : 2,
  };
}

function checkSignal(signal) {
  if (signal?.aborted) throw new DeliveryCancelledError();
}

// 渲染一个输出帧块，返回 pair（始终计算，供折叠兼容/相关）与 mono。
// 结果数组长度为实际块长 n（最后一块可能短于请求）。
export async function computeOutputBlock(info, prep, j0, j1Requested, options = {}) {
  const { live, frames: F, outFrames: O, dmax, dmin } = prep;
  const blockFrames = positiveInt(options.blockFrames, DEFAULT_BLOCK_FRAMES);
  const j1 = Math.min(j1Requested, O);
  const n = j1 - j0;
  if (n <= 0) return null;

  // 该输出块涉及的源帧并集（夹到 [0,F)）。
  const lo = Math.max(0, j0 - dmax);
  const hi = Math.min(F, j1 - dmin);
  const alignment = info.alignment;

  // src[ch][k]：以 Float32 保存，复刻 decodeWav 中存入 Float32Array 的舍入。
  let src;
  if (hi > lo) {
    const windowFrames = hi - lo;
    const bytes = await readExactAt(
      options.source ?? info.source,
      info.dataStart + lo * alignment,
      windowFrames * alignment,
      options.readChunk ?? DEFAULT_READ_CHUNK,
      options.signal,
    );
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    src = Array.from({ length: info.channels }, () => new Float32Array(windowFrames));
    for (let k = 0; k < windowFrames; k++) {
      const base = k * alignment;
      for (let ch = 0; ch < info.channels; ch++) {
        src[ch][k] = view.getInt16(base + 2 * ch, true) / 32768;
      }
    }
    options.onSourceBlock?.(src, lo, hi);
  } else {
    src = Array.from({ length: info.channels }, () => new Float32Array(0));
  }

  const pair = [new Float64Array(n), new Float64Array(n)];
  const mono = new Float64Array(n);

  for (let q = 0; q < n; q++) {
    const j = j0 + q;
    // 关键：对固定输出帧，按路由数组顺序累加，与 downmix 各路由整段循环
    // 落到该单元的更新顺序完全一致。
    for (let ri = 0; ri < live.length; ri++) {
      const route = live[ri];
      const f = j - route.frames;
      if (f < 0 || f >= F) continue;
      const k = f - lo;
      if (k < 0 || k >= src[route.index].length) continue;
      const value = src[route.index][k];
      const g0 = route.gains[0];
      if (g0 !== 0) pair[0][q] += g0 * value;
      const g1 = route.gains[1];
      if (g1 !== 0) pair[1][q] += g1 * value;
    }
    mono[q] = (pair[0][q] + pair[1][q]) * 0.5;
  }

  return { j0, j1, n, pair, mono };
}

// 像素包络累加：分箱口径与 audio/envelope.js 相同
// （bin i 覆盖 [floor(i*N/w), floor((i+1)*N/w))）。
function createEnvelope(channels, bins) {
  const width = Math.max(1, Math.min(bins, channels > 0 ? Infinity : 1));
  return Array.from({ length: channels }, () => ({
    lo: new Float64Array(width).fill(Infinity),
    hi: new Float64Array(width).fill(-Infinity),
    width,
  }));
}

function addEnvelopeFrame(envelope, channel, j, O, value) {
  const w = envelope[channel].width;
  const bin = Math.min(w - 1, Math.max(0, Math.ceil((w * (j + 1)) / O) - 1));
  const box = envelope[channel];
  if (value < box.lo[bin]) box.lo[bin] = value;
  if (value > box.hi[bin]) box.hi[bin] = value;
}

function progress(options, phase, done, total) {
  options.onProgress?.({ phase, done, total, fraction: total ? done / total : 0 });
}

// 第一遍：测量整篇实际交付声道（单声道模式为折叠后）的峰值、均方根、
// 折叠兼容与相关性，并确定全篇唯一保护增益。
export async function measureDelivery(source, recipe, info, options = {}) {
  const prep = prepareDelivery(recipe, info);
  const { outFrames: O, mode } = prep;
  const blockFrames = positiveInt(options.blockFrames, DEFAULT_BLOCK_FRAMES);
  const wantEnvelope = options.envelopeBins > 0;
  const envelopes = wantEnvelope ? createEnvelope(prep.outChannels, options.envelopeBins) : null;

  // pair 与 mono 的累加器（兼容/相关始终基于折叠前一对，口径不变）。
  const pPeak = [0, 0], pSq = [0, 0], pOver = [0, 0];
  let cross = 0, aa = 0, bb = 0;
  let mPeak = 0, mSq = 0, mOver = 0;
  const sourcePeaks = new Array(info.channels).fill(0);
  let peakFrame = 0, peakValue = 0, peakChannel = 0;

  const renderOptions = {
    ...options,
    onSourceBlock(src) {
      for (let ch = 0; ch < info.channels; ch++) {
        const channel = src[ch];
        for (let k = 0; k < channel.length; k++) {
          const ax = Math.abs(channel[k]);
          if (ax > sourcePeaks[ch]) sourcePeaks[ch] = ax;
        }
      }
    },
  };

  let done = 0;
  for (let j0 = 0; j0 < O; j0 += blockFrames) {
    checkSignal(options.signal);
    const block = await computeOutputBlock({ ...info, source }, prep, j0, j0 + blockFrames, renderOptions);
    for (let q = 0; q < block.n; q++) {
      const j = block.j0 + q;
      const l = block.pair[0][q], r = block.pair[1][q], m = block.mono[q];

      for (let c = 0; c < 2; c++) {
        const x = c === 0 ? l : r;
        const ax = Math.abs(x);
        if (ax > pPeak[c]) pPeak[c] = ax;
        pSq[c] += x * x;
        if (x > PEAK_CEILING_FULL || x < -1) pOver[c]++;
        if (mode === 'stereo' && ax > peakValue) { peakValue = ax; peakFrame = j; peakChannel = c; }
        if (envelopes && mode === 'stereo') addEnvelopeFrame(envelopes, c, j, O, x);
      }
      cross += l * r; aa += l * l; bb += r * r;

      const am = Math.abs(m);
      if (am > mPeak) mPeak = am;
      mSq += m * m;
      if (m > PEAK_CEILING_FULL || m < -1) mOver++;
      if (mode === 'mono' && am > peakValue) { peakValue = am; peakFrame = j; peakChannel = 0; }
      if (envelopes && mode === 'mono') addEnvelopeFrame(envelopes, 0, j, O, m);
    }

    done += block.n;
    progress(options, 'measure', done, O);
  }

  const selectionPeak = mode === 'mono' ? mPeak : Math.max(pPeak[0], pPeak[1]);
  const ceilingMax = Math.min(PEAK_CEILING_FULL, 10 ** (recipe.ceiling / 20));
  const gain = recipe.protect && selectionPeak > ceilingMax ? ceilingMax / selectionPeak : 1;

  const rmsL = Math.sqrt(pSq[0] / O);
  const rmsR = Math.sqrt(pSq[1] / O);
  const rmsM = Math.sqrt(mSq / O);
  const stereoRms = Math.hypot(rmsL, rmsR) / Math.SQRT2;
  const compatibility = stereoRms ? db(rmsM / stereoRms) : null;
  const correlation = aa && bb ? Math.max(-1, Math.min(1, cross / Math.sqrt(aa * bb))) : null;

  // 保护后展示指标：与 headroom 对缩放数组跑 meter 的口径一致
  // （峰值就是“最大绝对值样点 * gain”；RMS 为 preRms*gain）。
  const scale = gain === 1 ? 1 : gain;
  const postMeters = mode === 'mono'
    ? [{ peak: mPeak * scale, rms: rmsM * scale, overload: gain === 1 ? mOver : 0 }]
    : [0, 1].map(c => ({
        peak: pPeak[c] * scale,
        rms: (c === 0 ? rmsL : rmsR) * scale,
        overload: gain === 1 ? pOver[c] : 0,
      }));

  return {
    rate: info.rate,
    profile: mode,
    frames: O,
    sourceFrames: info.frames,
    tail: prep.tail,
    blockFrames: positiveInt(options.blockFrames, DEFAULT_BLOCK_FRAMES),
    gain,
    ceiling: recipe.ceiling,
    protect: recipe.protect,
    peak: selectionPeak,
    postPeak: Math.max(...postMeters.map(m => m.peak)),
    postRms: Math.sqrt(postMeters.reduce((s, m) => s + m.rms * m.rms, 0) / postMeters.length),
    preMeters: mode === 'mono'
      ? [{ peak: mPeak, rms: rmsM, overload: mOver }]
      : [0, 1].map(c => ({ peak: pPeak[c], rms: c === 0 ? rmsL : rmsR, overload: pOver[c] })),
    meters: postMeters,
    compatibility,
    correlation,
    envelopes,
    peakFrame,
    peakChannel,
    sourcePeaks,
  };
}

// 第二遍：按已确定的全篇增益重新分块渲染，量化为 PCM16 片段并写入 sink。
// sink: { write(Uint8Array): Promise<void>|void }，调用方负责 close/abort。
export async function encodeDelivery(source, recipe, info, measured, sink, options = {}) {
  const prep = prepareDelivery(recipe, info);
  const K = prep.outChannels;
  const O = measured.frames;
  const mode = measured.profile ?? prep.mode;
  const blockFrames = positiveInt(options.blockFrames ?? measured.blockFrames, DEFAULT_BLOCK_FRAMES);
  const gain = measured.gain;

  await sink.write(wavHeaderBytes(K, info.rate, O));

  const post = Array.from({ length: K }, () => ({ peak: 0, sum: 0, overload: 0 }));
  let bytesWritten = 44;
  let done = 0;

  for (let j0 = 0; j0 < O; j0 += blockFrames) {
    checkSignal(options.signal);
    const block = await computeOutputBlock({ ...info, source }, prep, j0, j0 + blockFrames, options);
    const selected = mode === 'mono' ? [block.mono] : block.pair;
    const fragment = new Uint8Array(block.n * K * 2);
    const view = new DataView(fragment.buffer);

    for (let q = 0; q < block.n; q++) {
      for (let c = 0; c < K; c++) {
        let x = selected[c][q];
        if (gain !== 1) x = x * gain; // 与 headroom 的 ch.map(x => x*gain) 同序同运算
        const acc = post[c];
        const ax = Math.abs(x);
        if (ax > acc.peak) acc.peak = ax;
        acc.sum += x * x;
        if (x > PEAK_CEILING_FULL || x < -1) acc.overload++;
        encodePcm16Sample(view, (q * K + c) * 2, x);
      }
    }

    await sink.write(fragment);
    bytesWritten += fragment.byteLength;
    done += block.n;
    progress(options, 'encode', done, O);
  }

  const meters = post.map(m => ({ peak: m.peak, rms: Math.sqrt(m.sum / O), overload: m.overload }));
  return { frames: O, channels: K, rate: info.rate, gain, meters, bytesWritten };
}

// 便捷的两趟交付：测量 + 编码到任意 sink。Node 检查/CLI 使用。
// info 由 readWavInfo(source) 得到；sink 需实现 write(chunk)，生命周期由调用方管理。
export async function deliverWav(source, recipe, info, sink, options = {}) {
  const measured = await measureDelivery(source, recipe, info, options);
  const encoded = await encodeDelivery(source, recipe, info, measured, sink, options);
  return { ...measured, ...encoded };
}

// 驻留预算估计：单个渲染块周期内音频样点 + 编码片段的峰值字节数。
// 默认参数（4096 帧块、96 kHz、6 声道、100 ms 最大延迟）下远低于 16 MiB。
export function estimateWorkingSetBytes(info, blockFrames = DEFAULT_BLOCK_FRAMES) {
  const b = positiveInt(blockFrames, DEFAULT_BLOCK_FRAMES);
  const maxDelayFrames = Math.round(MAX_DELAY_MS * info.rate / 1000);
  const windowFrames = b + maxDelayFrames;
  const alignment = info.channels * 2;
  const readWindow = windowFrames * alignment;                 // 拼齐的源字节窗口
  const decodedFloat32 = windowFrames * info.channels * 4;      // 解码样点
  const mixFloat64 = b * 2 * 8 + b * 8;                        // pair + mono
  const encodedFragment = b * 2 * 2;                             // 最多立体声 PCM16 片段
  return readWindow + decodedFloat32 + mixFloat64 + encodedFragment + 44;
}

export const RESIDENT_AUDIO_BUDGET = 16 * 1024 * 1024;
