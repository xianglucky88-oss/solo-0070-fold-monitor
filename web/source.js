import { decodeWav } from '../audio/decode.js';
import { layouts } from '../audio/layouts.js';
import { readWavInfo, MAX_WAV_BYTES } from '../audio/stream-wav.js';
import { fileByteSource } from './byte-source.js';

// 小文件沿用整读解码的原路径（即时波形/全量试听/Blob 下载）；
// 大文件或超过旧 20 秒上限的文件只建立流式字节源与格式信息，
// 渲染由 audio/stream-render.js 分段完成。
export const MEMORY_LIMIT_BYTES = 24_000_000;

export function layoutForChannels(channels) {
  return Object.keys(layouts).find(key => layouts[key].length === channels) || null;
}

export function formatMiB(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

export async function sourceFromFile(file) {
  if (!file) throw Error('请选择 WAV 文件。');
  if (file.size > MAX_WAV_BYTES)
    throw Error(`WAV 最大支持 512 MiB，当前文件为 ${formatMiB(file.size)}。`);

  const byteSource = fileByteSource(file);
  const info = await readWavInfo(byteSource);
  const layout = layoutForChannels(info.channels);
  if (!layout) throw Error('需要 1、2、4 或 6 声道的 PCM16 WAV。');

  const withinLegacyLimit = file.size <= MEMORY_LIMIT_BYTES && info.frames <= info.rate * 20;
  if (withinLegacyLimit) {
    const source = decodeWav(await file.arrayBuffer());
    return { kind: 'memory', source, layout, label: file.name, file, info };
  }
  return { kind: 'stream', layout, label: file.name, file, info, byteSource };
}
