#!/usr/bin/env node
// 受约束量化交付命令行。
//
// 用法：
//   node tools/constrained-deliver-cli.js <input.wav> --limit <number> \
//        [--window 32] [--stereo out-stereo.wav] [--mono out-mono.wav]
//   只交一份普通 W：加 --only stereo|mono，并只给对应输出。
//
// 无解时打印首个非法样点/窗口并以非零状态退出，且不会创建或覆盖任何成品；
// 任何输出路径已存在都会拒绝写入（不覆盖现有成品）。

import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {basename} from 'node:path';
import {deliverProtected} from '../audio/constrained-delivery.js';
import {WINDOW} from '../audio/constrained-quantize.js';

function parseArgs(argv) {
  const args = {window: WINDOW, only: null, stereo: null, mono: null, limit: null, input: null};
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (a === '--limit') args.limit = Number(rest.shift());
    else if (a === '--window') args.window = Number(rest.shift());
    else if (a === '--stereo') args.stereo = rest.shift();
    else if (a === '--mono') args.mono = rest.shift();
    else if (a === '--only') args.only = rest.shift();
    else if (a.startsWith('--')) throw Error(`未知参数 ${a}`);
    else if (args.input === null) args.input = a;
    else throw Error(`多余的位置参数 ${a}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input) throw Error('缺少输入 WAV 路径。');
  if (!(args.limit >= 0)) throw Error('必须用 --limit 指定非负限额。');
  if (!Number.isInteger(args.window) || args.window < 1) throw Error('--window 必须为正整数。');
  if (args.only && !['stereo', 'mono'].includes(args.only)) throw Error('--only 仅支持 stereo 或 mono。');
  if (!args.stereo && !args.mono) throw Error('至少要用 --stereo 或 --mono 指定一个输出路径。');

  const outputs = [];
  if (args.only !== 'mono' && args.stereo) outputs.push(['stereo', args.stereo]);
  if (args.only !== 'stereo' && args.mono) outputs.push(['mono', args.mono]);
  if (args.only === 'stereo' && !args.stereo) throw Error('--only stereo 需要 --stereo 输出路径。');
  if (args.only === 'mono' && !args.mono) throw Error('--only mono 需要 --mono 输出路径。');
  // 不覆盖现有成品：在任何计算前先检查全部目标路径。
  for (const [, path] of outputs) {
    if (existsSync(path)) throw Error(`输出已存在，拒绝覆盖：${path}`);
  }

  const sourceBytes = readFileSync(args.input);
  let report;
  try {
    report = deliverProtected(sourceBytes.buffer.slice(sourceBytes.byteOffset,
      sourceBytes.byteOffset + sourceBytes.byteLength), args.limit, args.window);
  } catch (e) {
    if (e.kind === 'sample') {
      console.error(`无解：样点 ${e.index} 不存在合法前缀（相邻整数或折叠约束无解）。未写入任何文件。`);
    } else if (e.kind === 'window') {
      console.error(`无解：首个非法窗口结束于样点 ${e.index}（帧 ${e.start}..${e.end}）。未写入任何文件。`);
    } else {
      console.error(`交付失败：${e.message} 未写入任何文件。`);
    }
    process.exitCode = 1;
    return;
  }

  const blobs = {stereo: report.stereoBytes, mono: report.monoBytes};
  for (const [kind, path] of outputs) writeFileSync(path, Buffer.from(blobs[kind]));

  console.log(`输入 ${basename(args.input)} · ${report.frames} 帧 · ${report.rate} Hz · 窗口 ${report.window} · 限额 ${report.limit}`);
  for (const [kind, path] of outputs) console.log(`写出 ${kind}：${path}（${blobs[kind].byteLength} 字节）`);
  console.log(`平方误差总和 ${report.totalCost.toFixed(6)}`);
  report.readbackWorst.forEach((w, c) => {
    console.log(`回读最坏误差窗 声道${c === 0 ? 'L' : 'R'}：|${w.signed.toFixed(6)}|=${w.abs.toFixed(6)}（帧 ${w.start}..${w.end}）`);
  });
  console.log(`回读折叠：立体声整码平均逐帧等于单声道（${report.frames} 帧全部一致）。`);
}

try {
  main();
} catch (e) {
  console.error(`交付失败：${e.message}`);
  process.exitCode = 1;
}
