// 长节目试听：只渲染一个短片段（默认 4 秒，围绕全篇最高峰帧），
// 复用分段渲染核心与全篇保护增益。片段按固定块累积为 K 条输出数组，
// 不把整份成品或超大源窗口驻留内存。
import { prepareDelivery, computeOutputBlock } from './stream-render.js';

export const AUDITION_SECONDS = 4;
const CLIP_BLOCK_FRAMES = 8192;

export async function renderAuditionClip(source, recipe, info, options = {}) {
  const prep = prepareDelivery(recipe, info);
  const O = prep.outFrames;
  const seconds = options.seconds ?? AUDITION_SECONDS;
  const clipFrames = Math.max(1, Math.min(O, Math.round(info.rate * seconds)));

  let j0 = 0;
  if (Number.isInteger(options.peakFrame) && options.peakFrame >= 0) {
    j0 = Math.max(0, Math.min(O - clipFrames, options.peakFrame - Math.floor(clipFrames / 2)));
  }

  const channelsOut = recipe.mode === 'mono' ? 1 : 2;
  const channels = Array.from({ length: channelsOut }, () => new Float64Array(clipFrames));
  const gain = Number.isFinite(options.gain) ? options.gain : 1;
  const blockFrames = options.blockFrames ?? CLIP_BLOCK_FRAMES;

  let produced = 0;
  const end = j0 + clipFrames;
  for (let start = j0; start < end; start += blockFrames) {
    const block = await computeOutputBlock(
      { ...info, source }, prep, start, Math.min(start + blockFrames, end),
      { blockFrames, readChunk: options.readChunk, signal: options.signal },
    );
    const selected = recipe.mode === 'mono' ? [block.mono] : block.pair;
    for (let q = 0; q < block.n; q++) {
      for (let c = 0; c < channelsOut; c++) {
        const x = selected[c][q];
        channels[c][produced + q] = gain === 1 ? x : x * gain;
      }
    }
    produced += block.n;
  }

  return { channels, rate: info.rate, startFrame: j0, frames: produced, gain };
}
