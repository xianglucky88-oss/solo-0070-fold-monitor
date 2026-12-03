// 受约束量化交付：从同一已保护未量化立体声生成可交接的立体声与单声道 PCM16。
//
// 输入 WAV 为双声道：PCM16（format=1，码本身为整数）或 IEEE float32（format=3，
// 归一化样点 ×32768 得到理想整数码）。立体声整码按同一折叠规则逐帧等于单声道整码。
// 写盘直接用整码 setInt16，不再二次取整；回读按 PCM16 原样核对折叠与最坏误差窗。

import {chunks, tag} from './riff.js';
import {PCM_MIN, PCM_MAX, solveConstrained, verify, worstWindows, WINDOW} from './constrained-quantize.js';

// 读取已保护立体声 WAV，返回以 PCM16 码为单位的左右理想值（Float64，保留小数）。
export function readProtectedStereo(bytes) {
  const {view, result} = chunks(bytes);
  const fmt = result.get('fmt ');
  const data = result.get('data');
  if (!fmt || fmt.size < 16) throw Error('WAV 缺少格式块。');
  const s = fmt.start;
  const u16 = (i) => view.getUint16(s + i, true);
  const u32 = (i) => view.getUint32(s + i, true);
  const formatTag = u16(0);
  const channels = u16(2);
  const rate = u32(4);
  const bits = u16(14);
  if (channels !== 2) throw Error('受约束量化需要双声道立体声输入。');
  if (rate < 8000 || rate > 96000) throw Error('采样率需在 8–96 kHz 之间。');
  const frameBytes = channels * bits / 8;
  if (!data || data.size % frameBytes || data.size === 0) throw Error('WAV 数据块不完整。');
  const frames = data.size / frameBytes;

  const left = new Float64Array(frames);
  const right = new Float64Array(frames);
  if (formatTag === 1 && bits === 16) {
    for (let i = 0; i < frames; i++) {
      left[i] = view.getInt16(data.start + i * 4, true);
      right[i] = view.getInt16(data.start + i * 4 + 2, true);
    }
  } else if (formatTag === 3 && bits === 32) {
    for (let i = 0; i < frames; i++) {
      const l = view.getFloat32(data.start + i * 8, true);
      const r = view.getFloat32(data.start + i * 8 + 4, true);
      if (!Number.isFinite(l) || !Number.isFinite(r)) throw Error('输入含非有限样点。');
      left[i] = l * 32768;
      right[i] = r * 32768;
    }
  } else {
    throw Error('仅支持 PCM16 或 IEEE float32 双声道 WAV。');
  }
  return {rate, frames, left, right};
}

// 由整码数组（每声道一个 TypedArray）写标准 PCM16 WAV，不做任何额外取整或钳制外的缩放。
export function writePcm16(channelCodes, rate) {
  const count = channelCodes.length;
  const frames = channelCodes[0].length;
  const alignment = count * 2;
  const bytes = new ArrayBuffer(44 + frames * alignment);
  const view = new DataView(bytes);
  const u16 = (i, n) => view.setUint16(i, n, true);
  const u32 = (i, n) => view.setUint32(i, n, true);
  const label = (off, text) => { for (let i = 0; i < text.length; i++) view.setUint8(off + i, text.charCodeAt(i)); };
  label(0, 'RIFF'); u32(4, bytes.byteLength - 8); label(8, 'WAVEfmt '); u32(16, 16);
  u16(20, 1); u16(22, count); u32(24, rate); u32(28, rate * alignment);
  u16(32, alignment); u16(34, 16);
  label(36, 'data'); u32(40, frames * alignment);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const code = channelCodes[c][i];
      if (!Number.isInteger(code) || code < PCM_MIN || code > PCM_MAX) {
        throw Error(`写盘整码越界或非整数：帧 ${i} 声道 ${c} = ${code}`);
      }
      view.setInt16(44 + i * alignment + 2 * c, code, true);
    }
  }
  return bytes;
}

// 回读 PCM16 WAV 的整码（按声道）。
export function readBackPcm16(bytes) {
  const {view, result} = chunks(bytes);
  const fmt = result.get('fmt ');
  const data = result.get('data');
  const s = fmt.start;
  const channels = view.getUint16(s + 2, true);
  const rate = view.getUint32(s + 4, true);
  const bits = view.getUint16(s + 14, true);
  if (view.getUint16(s, true) !== 1 || bits !== 16) throw Error('回读目标应为 PCM16。');
  const frames = data.size / (channels * 2);
  const out = Array.from({length: channels}, () => new Int32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      out[c][i] = view.getInt16(data.start + i * channels * 2 + 2 * c, true);
    }
  }
  return {rate, frames, channels, codes: out};
}

// 一次完整交付：求解、写盘、回读核对，返回字节与可展示报告。文件写入由调用方（CLI）负责。
export function deliverProtected(sourceBytes, limit, window = WINDOW) {
  const src = readProtectedStereo(sourceBytes);
  const {left, right, rate, frames} = src;

  const result = solveConstrained(left, right, limit, window);
  const {leftInt, rightInt, monoInt} = result;

  // 独立校验（折叠逐帧、相邻整数、范围、窗口限额）。
  const problems = verify(left, right, leftInt, rightInt, monoInt, limit, window);
  if (problems.length) throw Error(`交付自检失败：${JSON.stringify(problems.slice(0, 3))}`);

  const stereoBytes = writePcm16([leftInt, rightInt], rate);
  const monoBytes = writePcm16([monoInt], rate);

  // 按回读的 PCM 核对真实折叠：立体声整码折叠必须逐帧等于单声道整码。
  const stereoBack = readBackPcm16(stereoBytes);
  const monoBack = readBackPcm16(monoBytes);
  const foldMismatch = [];
  for (let i = 0; i < frames; i++) {
    const folded = (stereoBack.codes[0][i] + stereoBack.codes[1][i]) / 2;
    if (folded !== monoBack.codes[0][i]) foldMismatch.push(i);
  }
  if (foldMismatch.length) throw Error(`回读折叠不一致，首帧 ${foldMismatch[0]}`);

  // 回读 PCM 上重新计算每侧最坏误差窗（试听即所选整数波形）。
  const readbackWorst = worstWindows(left, right, stereoBack.codes[0], stereoBack.codes[1], window);

  return {
    rate, frames, window, limit,
    stereoBytes, monoBytes,
    totalCost: result.totalCost,
    worst: result.worst,
    readbackWorst,
    monoCodes: monoBack.codes[0],
    stereoCodes: [stereoBack.codes[0], stereoBack.codes[1]],
  };
}
