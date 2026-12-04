// 校验 PCM16 WAV 的 fmt 块字段。
// view 覆盖整个文件时使用 base=chunk.start；
// 流式解析只读到 fmt 块体时使用 base=0。
export function parseFormat(view, base = 0) {
  if (view.byteLength < base + 16) throw Error('WAV 缺少格式块。');
  const get = i => view.getUint16(base + i, true);
  const channels = get(2), rate = view.getUint32(base + 4, true), alignment = get(12);
  if (get(0) !== 1 || ![1, 2, 4, 6].includes(channels) || get(14) !== 16 || alignment !== channels * 2 ||
     rate < 8000 || rate > 96000 || view.getUint32(base + 8, true) !== rate * alignment)
    throw Error('需要 8–96 kHz 的 1、2、4 或 6 声道 PCM16 WAV。');
  return { channels, rate, alignment };
}

export function format(view, chunk) {
  if (!chunk || chunk.size < 16) throw Error('WAV 缺少格式块。');
  return parseFormat(view, chunk.start);
}
