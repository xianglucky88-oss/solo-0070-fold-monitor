import { db } from '../audio/meter.js';
const level = n => Number.isFinite(n) ? `${n.toFixed(1)} dB` : '−∞ dB';
export function drawMeters(panel,result){
  const rows=result.meters.map((v,i)=>`${result.profile==='mono'?'单声道':i?'右':'左'} 保护后峰值 ${level(db(v.peak))} · 均方根 ${level(db(v.rms))} · 超限 ${v.overload} 帧`);
  const phase=result.correlation===null?'静音声道':result.correlation.toFixed(3);
  rows.push(`折叠能量变化 ${result.compatibility===null?'无信号':level(result.compatibility)} · 左右相关 ${phase}`);
  rows.push(`全篇保护增益 ${level(db(result.gain))}${result.protect===false?'（保护关闭）':''}`);
  panel.replaceChildren(...rows.map(text=>Object.assign(document.createElement('li'),{textContent:text})));
}
