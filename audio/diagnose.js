import {compileRoutes} from './delay.js';
import {downmix} from './matrix.js';
import {fold} from './fold.js';

// PCM16 的可表示边界（归一化到 1），与 audio/meter.js 的 overload 判定、
// audio/encode.js 的 clamp/round 保持同一套口径：
// 正方向最大整数码 32767 -> 32767/32768；负方向最小整数码 -32768 -> -1。
export const PCM16_POS_BOUND = 32767 / 32768;
export const PCM16_NEG_BOUND = -1;

export const isClippingSample = x => x > PCM16_POS_BOUND || x < PCM16_NEG_BOUND;

// 超出 PCM16 边界的幅度（归一化单位）；未超出为 0。
export function exceedance(x) {
  if (x > PCM16_POS_BOUND) return x - PCM16_POS_BOUND;
  if (x < PCM16_NEG_BOUND) return PCM16_NEG_BOUND - x;
  return 0;
}

// 一条路由进入“交付声道”的有效系数。
// 立体声交付取所选左右系数；单声道交付严格按 fold() 的实际折叠 (L+R)*0.5。
export function coefficientFor(route, target) {
  if (target?.mode === 'mono') return (route.gains[0] + route.gains[1]) * 0.5;
  return route.gains[target.channel];
}

export function targetLabel(target) {
  return target?.mode === 'mono' ? '单声道（折叠）' : target.channel === 1 ? '右声道' : '左声道';
}

// 用与 renderMix 完全相同的管线（compileRoutes -> downmix -> fold）
// 取得保护前的交付信号。
export function buildTargetSignal(source, recipe, target) {
  const compiled = compileRoutes(recipe.routes, source.rate);
  const pair = downmix(source, compiled);
  const mono = fold(pair);
  const signal = target.mode === 'mono' ? mono[0] : pair[target.channel];
  return {signal, pair, mono, compiled};
}

export function normalizeFrameWindow(window, length) {
  let start = 0;
  let end = length;
  if (window && Number.isFinite(window.startFrame)) start = window.startFrame;
  if (window && Number.isFinite(window.endFrame)) end = window.endFrame;
  start = Math.max(0, Math.min(length, Math.trunc(start)));
  end = Math.max(0, Math.min(length, Math.trunc(end)));
  if (end < start) [start, end] = [end, start];
  return {startFrame: start, endFrame: end};
}

// 在帧轴窗口内找出所有“连续超出 PCM16 正负边界”的极大游程。
export function findOverloadRuns(signal, window) {
  const {startFrame: a, endFrame: b} = window ?? {startFrame: 0, endFrame: signal.length};
  const runs = [];
  let i = a;
  while (i < b) {
    if (!isClippingSample(signal[i])) { i++; continue; }
    const start = i;
    let positive = false;
    let negative = false;
    while (i < b && isClippingSample(signal[i])) {
      const y = signal[i];
      if (y > PCM16_POS_BOUND) positive = true;
      if (y < PCM16_NEG_BOUND) negative = true;
      i++;
    }
    runs.push({startFrame: start, endFrame: i, positive, negative});
  }
  return runs;
}

// 某一输出帧上，每条在该帧有非零贡献的路由，按各自延迟回溯到源样点。
// 静音路由、有效系数为 0、回溯帧不在源范围内或样点贡献恰为 0 的路一律不算。
export function frameContributions(source, compiled, target, frame) {
  const rows = [];
  compiled.forEach((route, index) => {
    if (route.muted) return;
    const coefficient = coefficientFor(route, target);
    if (coefficient === 0) return;
    const sourceFrame = frame - route.frames;
    if (sourceFrame < 0 || sourceFrame >= source.frames) return;
    const sourceValue = source.samples[route.index][sourceFrame];
    const contribution = coefficient * sourceValue;
    if (contribution === 0) return;
    rows.push({
      routeIndex: index,
      channel: route.channel,
      delayMs: route.delay,
      delayFrames: route.frames,
      sourceFrame,
      sourceTimeSec: sourceFrame / source.rate,
      sourceValue,
      coefficient,
      contribution,
      pcmCode: Math.round(contribution * 32768),
      sign: contribution > 0 ? 1 : -1,
    });
  });
  return rows;
}

// 为段内每个候选路由预计算逐帧贡献项（与合成时加入的项同值）。
function segmentTerms(source, compiled, candidateIndices, target, start, end) {
  const length = end - start;
  return candidateIndices.map(index => {
    const route = compiled[index];
    const coefficient = coefficientFor(route, target);
    const terms = new Float64Array(length);
    const input = source.samples[route.index];
    for (let j = 0; j < length; j++) {
      const sourceFrame = start + j - route.frames;
      if (sourceFrame >= 0 && sourceFrame < source.frames) {
        terms[j] = coefficient * input[sourceFrame];
      }
    }
    return {index, terms};
  });
}

// 评估“移除 picks（candidate 位置列表）”后段内每一帧是否回到边界内。
// 残差按 y - 被移除路贡献之和计算；同时给出段内最大 |残差| 与最大越界量。
function evaluatePicks(signal, start, end, termList, pickPositions) {
  let peakAbs = 0;
  let maxExcess = 0;
  let worstFrame = start;
  let feasible = true;
  for (let j = 0; j < end - start; j++) {
    let removed = 0;
    for (const p of pickPositions) removed += termList[p].terms[j];
    const residual = signal[start + j] - removed;
    const abs = Math.abs(residual);
    if (abs > peakAbs) { peakAbs = abs; worstFrame = start + j; }
    const excess = exceedance(residual);
    if (excess > maxExcess) maxExcess = excess;
    if (isClippingSample(residual)) feasible = false;
  }
  return {feasible, peakAbs, maxExcess, worstFrame};
}

function lexCompareIndices(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

// 对一段找“同时移除后整段回到边界内”的最少路由组合。
// 候选为当前未静音且对该交付声道有有效系数的全部路由（含最严重帧上恰好为 0、
// 但段内其它帧有贡献的路）。枚举所有子集，按基数升序、同基数按原输入顺序
// （路由下标元组字典序）取第一个可行解。允许需要多路、且其中任一路单独
// 关闭反而更糟的组合——搜索不要求单路移除可行。
export function findMinimumCombo(signal, source, compiled, target, run) {
  const {startFrame: start, endFrame: end} = run;
  const candidateIndices = compiled
    .map((route, index) => ({route, index}))
    .filter(({route}) => !route.muted && coefficientFor(route, target) !== 0)
    .map(({index}) => index);
  const termList = segmentTerms(source, compiled, candidateIndices, target, start, end);
  const positionOf = new Map(candidateIndices.map((index, p) => [index, p]));

  const singletons = candidateIndices.map((index, p) => {
    const stat = evaluatePicks(signal, start, end, termList, [p]);
    return {index, channel: compiled[index].channel, ...stat};
  });

  const combos = [];
  const count = candidateIndices.length;
  for (let mask = 0; mask < (1 << count); mask++) {
    const positions = [];
    const indices = [];
    for (let p = 0; p < count; p++) {
      if (mask & (1 << p)) { positions.push(p); indices.push(candidateIndices[p]); }
    }
    combos.push({positions, indices});
  }
  combos.sort((a, b) => a.indices.length - b.indices.length || lexCompareIndices(a.indices, b.indices));

  let winner = null;
  for (const combo of combos) {
    if (combo.indices.length === 0) continue; // 段本身超限，空集不可能是解
    const stat = evaluatePicks(signal, start, end, termList, combo.positions);
    if (stat.feasible) {
      winner = {indices: combo.indices, ...stat};
      break;
    }
  }
  // 移除全部候选路后残差为 0，必然可行；理论上 winner 一定存在。
  if (!winner) {
    const allPositions = candidateIndices.map((_, p) => p);
    winner = {indices: candidateIndices.slice(), ...evaluatePicks(signal, start, end, termList, allPositions)};
  }
  const memberSolo = winner.indices.map(index => {
    const solo = singletons.find(item => item.index === index);
    return {index, channel: compiled[index].channel, soloFeasible: solo.feasible,
      soloPeakAbs: solo.peakAbs, soloMaxExcess: solo.maxExcess};
  });
  return {
    candidateIndices,
    singletons,
    combo: {
      indices: winner.indices,
      channels: winner.indices.map(index => compiled[index].channel),
      size: winner.indices.length,
      feasible: winner.feasible,
      peakAbs: winner.peakAbs,
      maxExcess: winner.maxExcess,
      memberSolo,
    },
  };
}

function buildSegmentReport(source, compiled, target, signal, run, ordinal, rate) {
  const {startFrame, endFrame} = run;
  let worstFrame = startFrame;
  let worstExcess = -1;
  for (let f = startFrame; f < endFrame; f++) {
    const excess = exceedance(signal[f]);
    // 同严重度取最早帧，保证确定性。
    if (excess > worstExcess) { worstExcess = excess; worstFrame = f; }
  }
  const worstValue = signal[worstFrame];
  const worstSide = worstValue > PCM16_POS_BOUND ? 'positive'
    : worstValue < PCM16_NEG_BOUND ? 'negative' : 'none';
  const contributions = frameContributions(source, compiled, target, worstFrame);
  const search = findMinimumCombo(signal, source, compiled, target, run);
  return {
    ordinal,
    startFrame,
    endFrame,
    length: endFrame - startFrame,
    startSec: startFrame / rate,
    endSec: endFrame / rate,
    durationSec: (endFrame - startFrame) / rate,
    hasPositive: run.positive,
    hasNegative: run.negative,
    worst: {
      frame: worstFrame,
      offset: worstFrame - startFrame,
      value: worstValue,
      excess: worstExcess,
      side: worstSide,
      pcmCode: Math.round(worstValue * 32768),
    },
    contributions,
    ...search,
  };
}

// 诊断主入口：给定来源、当前配方（不修改）、交付目标与帧窗口，
// 返回窗口内全部超限段及其归因与最少移除组合。
export function analyzeDiagnosis(source, recipe, target, windowFrames) {
  const {signal, compiled} = buildTargetSignal(source, recipe, target);
  const window = normalizeFrameWindow(windowFrames, signal.length);
  const runs = findOverloadRuns(signal, window);
  const segments = runs.map((run, ordinal) =>
    buildSegmentReport(source, compiled, target, signal, run, ordinal, source.rate));
  return {
    rate: source.rate,
    length: signal.length,
    target,
    targetName: targetLabel(target),
    window,
    signal,
    segments,
  };
}

// 把信号复制到 [start,end) 帧区间；源数组较短（例如绕开最大延迟路后
// downmix 尾部变短）时，区间内越界帧按 0 补齐，保持同一输出帧轴。
export function copyRange(signal, start, end) {
  const out = new Float64Array(end - start);
  for (let f = start; f < end; f++) {
    if (f >= 0 && f < signal.length) out[f - start] = signal[f];
  }
  return out;
}

// 按“临时移除若干路由”重走同一合成管线（不触碰配方对象），
// 返回同一帧范围的诊断信号切片。
export function renderRangeWithExclusion(source, recipe, target, start, end, excludeIndices) {
  const compiled = compileRoutes(recipe.routes, source.rate);
  const excluded = new Set(excludeIndices);
  const kept = compiled.filter(route => !excluded.has(route.index));
  const pair = downmix(source, kept);
  const mono = fold(pair);
  const channel = target.mode === 'mono' ? mono[0] : pair[target.channel];
  return copyRange(channel, start, end);
}

// 两种诊断共用一个衰减：取两路切片的共同峰值，只在会越过 PCM16 正边界
// 时统一拉低，保证保留全部与绕开建议路两种声音都不会自身再削波。
export function commonAttenuation(slices, ceiling = PCM16_POS_BOUND) {
  let peak = 0;
  for (const slice of slices) {
    for (let i = 0; i < slice.length; i++) {
      const abs = Math.abs(slice[i]);
      if (abs > peak) peak = abs;
    }
  }
  const gain = peak > ceiling ? ceiling / peak : 1;
  return {gain, peak, attenuationDb: gain === 1 ? 0 : 20 * Math.log10(gain)};
}

export function attenuate(slice, gain) {
  if (gain === 1) return slice;
  const out = new Float64Array(slice.length);
  for (let i = 0; i < slice.length; i++) out[i] = slice[i] * gain;
  return out;
}

// 一次构造段范围的两种诊断声音（原始切片 + 绕开组合切片）与共用衰减。
export function buildAuditionPair(source, recipe, target, range, excludeIndices, fullSignal = null) {
  const {startFrame, endFrame} = range;
  const allRaw = copyRange(fullSignal ?? buildTargetSignal(source, recipe, target).signal, startFrame, endFrame);
  const bypassRaw = renderRangeWithExclusion(source, recipe, target, startFrame, endFrame, excludeIndices);
  const attenuation = commonAttenuation([allRaw, bypassRaw]);
  return {
    rate: source.rate,
    startFrame,
    endFrame,
    allRaw,
    bypassRaw,
    gain: attenuation.gain,
    peak: attenuation.peak,
    attenuationDb: attenuation.attenuationDb,
    all: attenuate(allRaw, attenuation.gain),
    bypass: attenuate(bypassRaw, attenuation.gain),
  };
}
