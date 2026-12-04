// 长节目流式 WAV 读取：
// 不把整个文件读入内存，只按偏移读取 RIFF 头与 fmt/data 块描述，
// 渲染阶段再按帧窗口读取音频字节。任意读取分段都由 readExactAt 拼齐，
// 因此跨读取边界的样点不会丢失或错位。
import { parseFormat } from './wave-format.js';
import { WavFormatError, WavTruncatedError, DeliveryCancelledError } from './delivery-errors.js';

export const MAX_WAV_BYTES = 512 * 1024 * 1024; // 512 MiB
export const DEFAULT_READ_CHUNK = 64 * 1024;

export function tagAt(view, offset) {
  return String.fromCharCode(
    view.getUint8(offset), view.getUint8(offset + 1),
    view.getUint8(offset + 2), view.getUint8(offset + 3));
}

function dataView(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DeliveryCancelledError();
}

// 从 ByteSource 精确读取 length 字节；源提前结束即判定为尾部截断。
// ByteSource 只需实现 readAt(offset, maxBytes) -> Uint8Array（可异步、可返回短块）。
export async function readExactAt(source, offset, length, chunkSize = DEFAULT_READ_CHUNK, signal) {
  if (length === 0) return new Uint8Array(0);
  const out = new Uint8Array(length);
  let done = 0;
  let position = offset;
  while (done < length) {
    throwIfAborted(signal);
    const want = Math.min(chunkSize, length - done);
    const part = await source.readAt(position, want);
    if (!part || part.byteLength === 0) {
      throw new WavTruncatedError(`WAV 音频数据在偏移 ${position} 处提前结束，期望再读 ${length - done} 字节。`);
    }
    const take = Math.min(part.byteLength, length - done);
    out.set(part.subarray(0, take), done);
    done += take;
    position += take;
    // 若源返回的块短于请求但仍可能有后续数据，下一轮继续；
    // 只有再次读到空块才按截断处理。
  }
  return out;
}

// 内存 Buffer/Uint8Array 适配；fragmentSize>0 时把每次 readAt 切碎，
// 用于验证任意读取边界下的样点位置。
export function bufferByteSource(bytes, fragmentSize = 0) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    size: data.byteLength,
    async readAt(offset, length) {
      if (offset >= data.byteLength) return new Uint8Array(0);
      const end = Math.min(data.byteLength, offset + length);
      if (!fragmentSize || fragmentSize >= length) return data.subarray(offset, end);
      return data.subarray(offset, Math.min(end, offset + fragmentSize));
    },
  };
}

// 解析 RIFF/WAVE 容器，返回流式渲染所需的全部几何信息。
// 与 audio/riff.js + wave-format.js 的校验口径一致，但不持有整文件。
export async function readWavInfo(source, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_WAV_BYTES;
  if (!source || typeof source.readAt !== 'function' || !Number.isFinite(source.size))
    throw new WavFormatError('缺少可随机读取的 WAV 字节源。');
  if (source.size > maxBytes)
    throw new WavFormatError(`WAV 文件为 ${(source.size / 1048576).toFixed(1)} MiB，超过 512 MiB 上限。`);

  const head = await readExactAt(source, 0, 12, DEFAULT_READ_CHUNK, options.signal);
  const headView = dataView(head);
  if (tagAt(headView, 0) !== 'RIFF' || tagAt(headView, 8) !== 'WAVE')
    throw new WavFormatError('需要 RIFF/WAVE 文件。');
  const riffSize = headView.getUint32(4, true);
  const riffEnd = 8 + riffSize;
  if (riffEnd < 12) throw new WavFormatError('WAV 文件长度无效。');
  if (riffEnd > source.size)
    throw new WavTruncatedError('WAV 文件已截断：RIFF 声明的长度超出实际文件。');

  let pos = 12;
  let fmt = null;
  let data = null;
  const seen = new Set();
  while (pos + 8 <= riffEnd) {
    const header = await readExactAt(source, pos, 8, DEFAULT_READ_CHUNK, options.signal);
    const view = dataView(header);
    const name = tagAt(view, 0);
    const size = view.getUint32(4, true);
    const start = pos + 8;
    const bodyEnd = start + size + (size & 1);
    if (bodyEnd > riffEnd) throw new WavFormatError('WAV 音块不完整。');
    if ((name === 'fmt ' || name === 'data') && seen.has(name))
      throw new WavFormatError('WAV 关键音块重复。');
    seen.add(name);

    if (name === 'fmt ') {
      if (size < 16) throw new WavFormatError('WAV 缺少格式块。');
      const fmtBytes = await readExactAt(source, start, Math.min(size, 16), DEFAULT_READ_CHUNK, options.signal);
      fmt = { start, size, ...parseFormat(dataView(fmtBytes), 0) };
    } else if (name === 'data') {
      data = { start, size };
    }
    pos = bodyEnd;
    if (fmt && data) break; // 后续音块（如 LIST）与交付无关，无需读取
  }

  if (!fmt) throw new WavFormatError('WAV 缺少格式块。');
  if (!data) throw new WavFormatError('WAV 缺少数据块。');
  const { channels, rate, alignment } = fmt;
  if (!data.size || data.size % alignment !== 0)
    throw new WavFormatError('需要完整的 PCM16 音频数据（data 块大小需按声道对齐）。');
  const frames = data.size / alignment;
  if (!Number.isInteger(frames) || frames <= 0) throw new WavFormatError('WAV 帧数无效。');
  if (data.start + data.size > source.size)
    throw new WavTruncatedError('WAV 音频数据尾部截断：data 块超出文件末尾。');

  return {
    rate, channels, alignment,
    dataStart: data.start,
    dataSize: data.size,
    frames,
    riffEnd,
  };
}
