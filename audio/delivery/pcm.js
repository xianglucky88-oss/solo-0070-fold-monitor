// 交件核验共用的 PCM 几何与身份原语。
// 身份只锁定 data 音块里的实际 PCM16 帧字节；RIFF 中附加块（LIST/JUNK 等）
// 或供应商重封装改变容器，都不改变同一 PCM 的身份。
import {chunks} from '../riff.js';
import {format} from '../wave-format.js';
import {layouts} from '../layouts.js';
import {sha256Hex} from './sha256.js';

export {sha256Hex};

export const CREDENTIAL_SCHEMA = 'fold-monitor/delivery-credential';
export const REASON = Object.freeze({
  VERIFIED: 'verified',
  SOURCE_MISMATCH: 'source_mismatch',
  RECIPE_UNBUILDABLE: 'recipe_unbuildable',
  INCOMING_MISMATCH: 'incoming_mismatch',
  CREDENTIAL_INVALID: 'credential_invalid',
  EVIDENCE_INCOMPLETE: 'evidence_incomplete',
});

export const REASON_LABELS = Object.freeze({
  [REASON.VERIFIED]: '完整核验通过',
  [REASON.SOURCE_MISMATCH]: '源不符：原录音的采样率、声道顺序、帧数或 PCM 身份与凭据锁定不一致',
  [REASON.RECIPE_UNBUILDABLE]: '配方重建失败：源与锁定一致，但当前规则无法用锁定的矩阵、延迟、静音、折叠与峰值限额重建获批 PCM',
  [REASON.INCOMING_MISMATCH]: '来件不符：证据链可重建获批 PCM，但来件 PCM 与批准成品身份不一致（成品被改、分件缺失或被改）',
  [REASON.CREDENTIAL_INVALID]: '交件凭据本身无效',
  [REASON.EVIDENCE_INCOMPLETE]: '证据不足：未提供可核验的整件或分件',
});

export function channelOrderFor(channels, layoutId) {
  if (layoutId && Object.hasOwn(layouts, layoutId)) return [...layouts[layoutId]];
  const fallback = {1: ['M'], 2: ['L', 'R'], 4: ['L', 'R', 'Ls', 'Rs'], 6: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs']};
  const order = fallback[channels];
  if (!order) throw Error(`不支持的 ${channels} 声道 PCM。`);
  return [...order];
}

// 读取 WAV 的实际 PCM data 载荷与格式锁。bytes 为 ArrayBuffer。
export function readWavPcm(bytes) {
  const {view, result} = chunks(bytes);
  const fmt = format(view, result.get('fmt '));
  const dataChunk = result.get('data');
  if (!dataChunk || dataChunk.size === 0) throw Error('WAV 缺少非空 data 音块。');
  if (dataChunk.size % fmt.alignment !== 0) throw Error('WAV data 长度与声道对齐不一致。');
  const frames = dataChunk.size / fmt.alignment;
  const data = new Uint8Array(view.buffer, dataChunk.start, dataChunk.size);
  return {
    rate: fmt.rate,
    channels: fmt.channels,
    frameBytes: fmt.alignment,
    frames,
    data,
    dataOffset: dataChunk.start,
    dataLength: dataChunk.size,
    channelOrder: channelOrderFor(fmt.channels),
  };
}

export function pcmIdentityOf(bytes) {
  const pcm = readWavPcm(bytes);
  return {
    sha256: sha256Hex(pcm.data),
    rate: pcm.rate,
    channels: pcm.channels,
    frames: pcm.frames,
    channelOrder: pcm.channelOrder,
    dataBytes: pcm.dataLength,
    peak: pcmPeakFromData(pcm.data, pcm.frameBytes),
  };
}

// 扫描 PCM16 交织载荷的样点峰值（含位置），用于峰值限额锁定与复测。
export function pcmPeakFromData(data, frameBytes) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sampleCount = data.length / 2;
  let peakInt16 = 0;
  let index = 0;
  for (let i = 0; i < sampleCount; i++) {
    const value = Math.abs(view.getInt16(i * 2, true));
    if (value > peakInt16) { peakInt16 = value; index = i; }
  }
  const channels = frameBytes / 2;
  return {
    peakInt16,
    peakAmplitude: peakInt16 / 32768,
    frame: channels ? Math.floor(index / channels) : 0,
    channel: channels ? index % channels : 0,
  };
}

export function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// 返回首个不同字节的下标；完全相同返回 -1；长度不同时返回较短长度。
export function firstDifference(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

export function frameIsZero(data, frameBytes, frame) {
  const off = frame * frameBytes;
  for (let k = 0; k < frameBytes; k++) if (data[off + k] !== 0) return false;
  return true;
}

export function allZeroFrames(data, frameBytes, startFrame, count) {
  for (let f = 0; f < count; f++) if (!frameIsZero(data, frameBytes, startFrame + f)) return false;
  return true;
}

export function segmentBytes(data, frameBytes, startFrame, endFrame) {
  return data.subarray(startFrame * frameBytes, endFrame * frameBytes);
}

// 用现成的 PCM16 小端交织载荷包一个标准 WAV（用于试听与存档）。
export function wrapPcmWav({rate, channels, data}) {
  const frameBytes = channels * 2;
  const bytes = new ArrayBuffer(44 + data.length);
  const view = new DataView(bytes);
  const label = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  const u16 = (i, n) => view.setUint16(i, n, true);
  const u32 = (i, n) => view.setUint32(i, n, true);
  label(0, 'RIFF'); u32(4, bytes.byteLength - 8); label(8, 'WAVEfmt '); u32(16, 16);
  u16(20, 1); u16(22, channels); u32(24, rate); u32(28, rate * frameBytes);
  u16(32, frameBytes); u16(34, 16);
  label(36, 'data'); u32(40, data.length);
  new Uint8Array(bytes, 44).set(data);
  return bytes;
}

// 稳定序列化（对象键排序），用于凭据编号与签名式指纹。
export function stableStringify(value) {
  const seen = new WeakSet();
  const walk = v => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (seen.has(v)) return '"[circular]"';
    seen.add(v);
    if (Array.isArray(v)) return `[${v.map(walk).join(',')}]`;
    const keys = Object.keys(v).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${walk(v[k])}`).join(',')}}`;
  };
  return walk(value);
}

// 在 RIFF/WAVE 末尾追加一个音块（如 LIST 元数据或 JUNK），并重写 RIFF 长度。
// 原 PCM data 字节保持不变，用于验证“附加块变化不影响同一 PCM 身份”。
export function appendRiffChunk(wavBytes, fourCC, payload) {
  const src = new Uint8Array(wavBytes);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  if (src.length < 12 || String.fromCharCode(...src.subarray(0, 4)) !== 'RIFF' ||
      String.fromCharCode(...src.subarray(8, 12)) !== 'WAVE') throw Error('需要 RIFF/WAVE 文件。');
  const riffSize = dv.getUint32(4, true);
  const riffEnd = 8 + riffSize;
  if (riffEnd > src.length) throw Error('RIFF 长度无效。');
  const pad = payload.length & 1;
  const chunkLength = 8 + payload.length + pad;
  const out = new Uint8Array(riffEnd + chunkLength);
  out.set(src.subarray(0, riffEnd), 0);
  const o = new DataView(out.buffer);
  o.setUint32(4, riffSize + chunkLength, true);
  for (let i = 0; i < 4; i++) out[riffEnd + i] = fourCC.charCodeAt(i);
  o.setUint32(riffEnd + 4, payload.length, true);
  out.set(payload, riffEnd + 8);
  if (pad) out[riffEnd + 8 + payload.length] = 0;
  return out.buffer;
}
