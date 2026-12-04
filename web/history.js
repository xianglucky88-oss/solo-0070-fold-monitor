import { db } from '../audio/meter.js';
import { downloadHandle } from './download.js';

const level = n => Number.isFinite(n) ? `${n.toFixed(1)} dB` : '−∞ dB';

function formatTime(at) {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
}

// 渲染已完成交付列表；失败尝试不进入此列表，也不会清空它。
export function renderHistory(node, ledger) {
  const entries = [...ledger.completed].reverse();
  node.replaceChildren(...entries.map(entry => {
    const li = document.createElement('li');
    li.className = 'history-item';

    const title = document.createElement('div');
    title.className = 'history-title';
    title.textContent = `✓ ${entry.name || '已保存 WAV'} · ${entry.recipe.mode === 'mono' ? '单声道' : '立体声'} · ${entry.rate} Hz · ${entry.frames} 帧 · ${formatTime(entry.completedAt)}`;
    li.append(title);

    const stats = document.createElement('div');
    const peak = entry.meters ? Math.max(...entry.meters.map(m => m.peak)) : entry.postPeak;
    const rms = entry.meters
      ? Math.sqrt(entry.meters.reduce((s, m) => s + m.rms * m.rms, 0) / entry.meters.length)
      : entry.postRms;
    stats.textContent = `保护后峰值 ${level(db(peak))} · 均方根 ${level(db(rms))} · 增益 ${level(db(entry.gain))}`;
    stats.className = 'history-stats';
    li.append(stats);

    if (entry.handle) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-download';
      button.textContent = '再次下载';
      button.addEventListener('click', () => {
        downloadHandle(entry.handle, entry.name).catch(error => {
          const status = document.getElementById('status');
          if (status) status.textContent = `无法从已保存文件重新下载：${error.message}`;
        });
      });
      li.append(button);
    }
    return li;
  }));
}
