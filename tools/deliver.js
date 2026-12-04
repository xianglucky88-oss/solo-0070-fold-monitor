#!/usr/bin/env node
// 长节目流式交付 CLI：
//   node tools/deliver.js <输入.wav> <输出.wav> [选项]
// 选项：
//   --layout mono|stereo|quad|surround   不指定则按声道数自动选择
//   --mode stereo|mono                    交付模式（默认 stereo）
//   --ceiling <dB>                        峰值上限 -30..0（默认 -1）
//   --no-protect                          关闭全篇峰值保护
//   --block-frames <n>                    输出分段帧数（默认 4096，任意正整数结果等价）
//   --read-chunk <bytes>                  读取分块（默认 65536）
//   --recipe <file.json>                  完整配方（routes 等），覆盖上述矩阵选项
//   --budget                              只打印驻留预算估计
// 退出码：0 成功；2 参数/格式错误；3 源截断；4 取消；5 保存失败。
import { open } from 'node:fs/promises';
import { readWavInfo } from '../audio/stream-wav.js';
import { deliverWav, estimateWorkingSetBytes, RESIDENT_AUDIO_BUDGET } from '../audio/stream-render.js';
import { preset } from '../audio/presets.js';
import { layouts } from '../audio/layouts.js';
import { DeliveryCancelledError, WavTruncatedError, SaveFailedError } from '../audio/delivery-errors.js';
import { nodeFileSource, nodeFileSink } from './node-source.js';

function parseArgs(argv) {
  const args = { positional: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      if (key === 'no-protect') args.flags.protect = false;
      else if (key === 'budget') args.flags.budget = true;
      else args.flags[key] = argv[++i];
    } else args.positional.push(token);
  }
  return args;
}

function layoutForChannels(channels) {
  return Object.keys(layouts).find(key => layouts[key].length === channels) || null;
}

async function main() {
  const { positional: [inputPath, outputPath], flags } = parseArgs(process.argv.slice(2));
  if (flags.budget) {
    for (const [name, ch, rate] of [['mono', 1, 96000], ['stereo', 2, 96000], ['quad', 4, 96000], ['surround', 6, 96000]]) {
      const bytes = estimateWorkingSetBytes({ channels: ch, rate });
      console.log(`${name}: 单周期驻留估计 ${bytes} 字节 (${(bytes / 1048576).toFixed(2)} MiB)，预算 ${RESIDENT_AUDIO_BUDGET / 1048576} MiB`);
    }
    return;
  }
  if (!inputPath || !outputPath) {
    console.error('用法: node tools/deliver.js <输入.wav> <输出.wav> [--mode stereo|mono] [--ceiling -1] [--no-protect] [--block-frames N]');
    process.exitCode = 2;
    return;
  }

  const source = nodeFileSource(inputPath);
  let info;
  try {
    info = await readWavInfo(source);
  } catch (error) {
    console.error(`输入解析失败：${error.message}`);
    process.exitCode = error.code === 'WAV_TRUNCATED' ? 3 : 2;
    return;
  }

  const layout = flags.layout || layoutForChannels(info.channels);
  if (!layout) { console.error('需要 1、2、4 或 6 声道 WAV。'); process.exitCode = 2; return; }

  let recipe;
  if (flags.recipe) {
    const { readFile } = await import('node:fs/promises');
    recipe = JSON.parse(await readFile(flags.recipe, 'utf8'));
  } else {
    recipe = {
      layout,
      mode: flags.mode || 'stereo',
      ceiling: flags.ceiling === undefined ? -1 : Number(flags.ceiling),
      protect: flags.protect !== false,
      routes: preset(layout),
    };
  }

  const blockFrames = flags['block-frames'] ? Number(flags['block-frames']) : 4096;
  const readChunk = flags['read-chunk'] ? Number(flags['read-chunk']) : 65536;
  const budgetBytes = estimateWorkingSetBytes(info, blockFrames);
  if (budgetBytes > RESIDENT_AUDIO_BUDGET) {
    console.error(`分段参数导致单周期驻留估计 ${budgetBytes} 字节超过 16 MiB 预算，请减小 --block-frames。`);
    process.exitCode = 2; return;
  }
  console.error(`输入 ${inputPath}：${info.channels} 声道 ${info.rate} Hz ${info.frames} 帧；输出配方 ${recipe.mode}；块 ${blockFrames} 帧；驻留估计 ${(budgetBytes / 1048576).toFixed(3)} MiB。`);

  const handle = await open(outputPath, 'w');
  const sink = nodeFileSink(handle);
  const started = Date.now();
  let lastPct = -1;
  try {
    const result = await deliverWav(source, recipe, info, sink, {
      blockFrames, readChunk,
      onProgress: p => {
        const pct = Math.floor(p.fraction * 100);
        if (pct !== lastPct || p.done === p.total) {
          lastPct = pct;
          process.stderr.write(`\r${p.phase} ${pct}% (${p.done}/${p.total})   `);
        }
      },
    });
    await sink.close();
    process.stderr.write('\n');
    const peak = Math.max(...result.meters.map(m => m.peak));
    const rms = Math.sqrt(result.meters.reduce((s, m) => s + m.rms * m.rms, 0) / result.meters.length);
    console.log(JSON.stringify({
      output: outputPath, frames: result.frames, channels: result.channels, rate: result.rate,
      gain: result.gain, postPeak: peak, postRms: rms,
      compatibility: result.compatibility, correlation: result.correlation,
      bytes: result.bytesWritten, elapsedMs: Date.now() - started,
    }, null, 2));
  } catch (error) {
    try { await sink.abort(); } catch { /* ignore */ }
    if (error instanceof DeliveryCancelledError) { console.error(`\n已取消：${error.message}`); process.exitCode = 4; }
    else if (error instanceof WavTruncatedError) { console.error(`\n交付失败（源截断）：${error.message}`); process.exitCode = 3; }
    else if (error instanceof SaveFailedError || error?.code === 'SAVE_FAILED' || error?.code === 'EACCES' || error?.code === 'ENOSPC') {
      console.error(`\n交付失败（保存）：${error.message}`); process.exitCode = 5;
    } else {
      console.error(`\n交付失败：${error.message}`); process.exitCode = 2;
    }
  } finally {
    await source.close?.();
  }
}

main();
