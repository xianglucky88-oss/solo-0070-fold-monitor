import { sourceStats } from '../audio/source-stats.js';
import { layouts } from '../audio/layouts.js';
import { db } from '../audio/meter.js';

export function peakLabel(peak) {
  const level = db(peak);
  return Number.isFinite(level) ? `${level.toFixed(1)} dB` : '−∞ dB';
}

function appendPeakItems(node, peaks, layout) {
  node.replaceChildren(...peaks.map((peak, index) => {
    const item = document.createElement('li');
    const name = layouts[layout]?.[index] ?? `声道${index + 1}`;
    item.textContent = `${name} ${peakLabel(peak)}`;
    return item;
  }));
}

export function showInput(node, { source, layout }) {
  appendPeakItems(node, sourceStats(source, layout).map(({ peak }) => peak), layout);
}

// 长节目：导入后先显示格式信息，整篇测量完成后用真实输入声道峰值填充。
export function showStreamInput(node, input) {
  const { info, layout } = input;
  const seconds = info.frames / info.rate;
  const duration = seconds >= 60
    ? `${Math.floor(seconds / 60)} 分 ${Math.round(seconds % 60)} 秒`
    : `${seconds.toFixed(1)} 秒`;
  const items = [
    `${layouts[layout]?.join('/') ?? `${info.channels} 声道`}`,
    `${info.rate} Hz`,
    `${(input.file.size / 1024 / 1024).toFixed(1)} MiB`,
    `时长 ${duration}`,
    '峰值待整篇测量',
  ];
  node.replaceChildren(...items.map(text => Object.assign(document.createElement('li'), { textContent: text })));
}

export function showSourcePeaks(node, peaks, layout) {
  appendPeakItems(node, peaks, layout);
}
