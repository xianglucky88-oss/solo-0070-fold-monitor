// 交件凭据签发：把原录音身份、实际矩阵/延迟、静音、折叠、峰值限额、
// 批准成品的实际 PCM 身份以及连续覆盖全件的分件帧范围一次性锁定。
import {decodeWav} from '../decode.js';
import {encodeWav} from '../encode.js';
import {renderMix} from '../render.js';
import {compileRoutes} from '../delay.js';
import {
  CREDENTIAL_SCHEMA, readWavPcm, pcmIdentityOf, sha256Hex, segmentBytes, stableStringify,
} from './pcm.js';

// 用当前规则从原录音与锁定配方重建交付 PCM（签发与核验共用同一条路径）。
export function buildApprovedWav(sourceBytes, recipe) {
  const source = decodeWav(sourceBytes);
  const result = renderMix(source, recipe);
  return {approvedBytes: encodeWav(result.samples, result.rate), result, source};
}

// 规划连续覆盖 [0, frames) 的批准范围。
// split 支持：
//   {count:n}                 等分 n 段（边界四舍五入）
//   {boundaries:[c1,c2,...]}  内部切点（不含 0 与 frames）
//   {ranges:[{start,end}]}   显式范围，必须首尾相接且覆盖全件
export function makeRanges(frames, split = {}) {
  if (!Number.isInteger(frames) || frames <= 0) throw Error('批准成品帧数无效。');
  let raw;
  if (Array.isArray(split?.ranges)) {
    raw = split.ranges.map(r => ({start: r.start, end: r.end}));
  } else if (Array.isArray(split?.boundaries)) {
    const cuts = [...new Set(split.boundaries)].filter(b => Number.isInteger(b) && b > 0 && b < frames)
      .sort((a, b) => a - b);
    raw = [];
    let prev = 0;
    for (const cut of cuts) { raw.push({start: prev, end: cut}); prev = cut; }
    raw.push({start: prev, end: frames});
  } else {
    const count = Math.max(1, Math.min(64, Number.isInteger(split?.count) ? split.count : 1));
    raw = Array.from({length: count}, (_, i) => ({
      start: Math.round(i * frames / count),
      end: Math.round((i + 1) * frames / count),
    }));
  }
  const ranges = raw.map((r, i) => ({id: `R${i + 1}`, start: r.start, end: r.end}));
  if (ranges.length === 0) throw Error('至少需要一个批准范围。');
  if (ranges[0].start !== 0 || ranges[ranges.length - 1].end !== frames)
    throw Error('分件帧范围必须从 0 连续覆盖到全件末尾。');
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (!Number.isInteger(r.start) || !Number.isInteger(r.end) || r.end <= r.start)
      throw Error(`批准范围 ${r.id} 帧区间无效。`);
    if (i > 0 && r.start !== ranges[i - 1].end)
      throw Error(`批准范围 ${ranges[i - 1].id} 与 ${r.id} 之间不连续。`);
  }
  return ranges;
}

function plainRecipe(recipe) {
  // 凭据只保存纯数据，避免把运行时对象/函数带入 JSON。
  return JSON.parse(JSON.stringify(recipe));
}

// 签发凭据。sourceBytes 为原录音 WAV（ArrayBuffer）；recipe 为监听台配方
// {layout,mode,ceiling,protect,routes}；approvedBytes 可传入已批准的整件 WAV，
// 缺省时用当前规则重建（签发时刻即批准时刻）。
export function createCredential({
  sourceBytes, recipe, approvedBytes, split = {count: 1}, paddingCapFrames = 0, issuedAt,
}) {
  if (!sourceBytes) throw Error('签发凭据需要原录音 WAV。');
  if (!recipe || typeof recipe !== 'object') throw Error('签发凭据需要锁定配方。');
  const sourcePcm = readWavPcm(sourceBytes);
  let built = null;
  if (approvedBytes === undefined) {
    built = buildApprovedWav(sourceBytes, recipe);
    approvedBytes = built.approvedBytes;
  }
  const approvedPcm = readWavPcm(approvedBytes);
  const source = pcmIdentityOf(sourceBytes);
  const approved = pcmIdentityOf(approvedBytes);
  const compiled = compileRoutes(recipe.routes, sourcePcm.rate);
  const liveTail = Math.max(0, ...compiled
    .filter(r => !r.muted && Array.isArray(r.gains) && r.gains.some(g => g !== 0))
    .map(r => r.frames));
  const ranges = makeRanges(approvedPcm.frames, split).map(r => ({
    ...r,
    frames: r.end - r.start,
    sha256: sha256Hex(segmentBytes(approvedPcm.data, approvedPcm.frameBytes, r.start, r.end)),
  }));
  const cap = Number.isInteger(paddingCapFrames) && paddingCapFrames >= 0 ? paddingCapFrames : 0;
  const ceilingAmp = Number.isFinite(recipe.ceiling)
    ? Math.min(32767 / 32768, 10 ** (recipe.ceiling / 20)) : null;
  const credential = {
    schema: CREDENTIAL_SCHEMA,
    version: 1,
    issuedAt: issuedAt ?? new Date().toISOString(),
    source: {
      ...source,
      layout: recipe.layout ?? null,
      // 明确锁定声道顺序（布局名 + 有序声道名）。
      channelOrder: source.channelOrder,
    },
    recipe: plainRecipe(recipe),
    matrix: {
      rate: sourcePcm.rate,
      routeCount: compiled.length,
      tailFrames: liveTail,
      routes: compiled.map(r => ({
        index: r.index,
        channel: r.channel,
        gains: [...r.gains],
        delayMs: r.delay,
        delayFrames: r.frames,
        muted: !!r.muted,
      })),
      outputChannels: approvedPcm.channels,
      outputChannelOrder: approvedPcm.channelOrder,
    },
    fold: {
      mode: recipe.mode,
      // 现有折叠规则：(L+R)*0.5；mono 交付即该折叠结果，stereo 保留成对声道。
      coefficient: recipe.mode === 'mono' ? 0.5 : null,
    },
    limits: {
      ceilingDb: recipe.ceiling,
      protect: !!recipe.protect,
      ceilingAmplitude: ceilingAmp,
    },
    approved,
    split: {paddingCapFrames: cap, ranges},
  };
  // 凭据编号只覆盖锁定内容，不含签发时间。
  credential.id = sha256Hex(stableStringify({
    source: credential.source, recipe: credential.recipe, matrix: credential.matrix,
    fold: credential.fold, limits: credential.limits, approved: credential.approved, split: credential.split,
  })).slice(0, 16);
  return credential;
}

// 校验凭据自身结构与范围覆盖，返回错误字符串数组（空数组表示有效）。
export function validateCredential(credential) {
  const errors = [];
  if (!credential || typeof credential !== 'object') return ['凭据不是 JSON 对象。'];
  if (credential.schema !== CREDENTIAL_SCHEMA) errors.push('凭据 schema 标识不符。');
  if (credential.version !== 1) errors.push('凭据版本不受支持。');
  for (const key of ['source', 'recipe', 'matrix', 'fold', 'limits', 'approved', 'split'])
    if (!credential[key] || typeof credential[key] !== 'object') errors.push(`凭据缺少锁定块 ${key}。`);
  if (errors.length) return errors;
  const a = credential.approved, s = credential.source;
  for (const [name, v] of [['approved.sha256', a.sha256], ['source.sha256', s.sha256]])
    if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) errors.push(`${name} 不是有效 SHA-256。`);
  if (!Number.isInteger(a.rate) || !Number.isInteger(a.frames) || ![1, 2].includes(a.channels))
    errors.push('批准成品格式锁无效（应为 1/2 声道 PCM）。');
  if (!Number.isInteger(s.rate) || !Number.isInteger(s.frames) || ![1, 2, 4, 6].includes(s.channels))
    errors.push('原录音格式锁无效。');
  const ranges = credential.split?.ranges;
  if (!Array.isArray(ranges) || ranges.length === 0) { errors.push('凭据没有分件帧范围。'); return errors; }
  let cursor = 0;
  const ids = new Set();
  ranges.forEach((r, i) => {
    if (!r || typeof r.id !== 'string' || ids.has(r.id)) errors.push(`范围 #${i + 1} 编号无效或重复。`);
    ids.add(r?.id);
    if (!Number.isInteger(r.start) || !Number.isInteger(r.end) || r.end <= r.start)
      errors.push(`范围 ${r?.id ?? i + 1} 帧区间无效。`);
    else if (r.start !== cursor) errors.push(`范围 ${r?.id ?? i + 1} 未与前一范围连续覆盖。`);
    cursor = r?.end ?? cursor;
    if (r && typeof r.sha256 !== 'string') errors.push(`范围 ${r.id} 缺少分段 PCM 身份。`);
  });
  if (cursor !== a.frames) errors.push(`分件范围覆盖到 ${cursor} 帧，与批准成品 ${a.frames} 帧不一致。`);
  if (!Number.isInteger(credential.split.paddingCapFrames) || credential.split.paddingCapFrames < 0)
    errors.push('首尾零帧裁除上限无效。');
  return errors;
}
