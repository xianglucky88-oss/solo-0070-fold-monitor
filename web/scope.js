import {envelope} from '../audio/envelope.js';

function paint(canvas, channelBins, gain = 1) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, slot = h / channelBins.length;
  ctx.fillStyle = '#102c2c'; ctx.fillRect(0, 0, w, h);
  channelBins.forEach((bins, c) => {
    const mid = (c + .5) * slot;
    ctx.fillStyle = '#456564'; ctx.fillRect(0, mid, w, 1);
    ctx.strokeStyle = c ? '#ffcf79' : '#67ebce'; ctx.beginPath();
    const count = bins.length;
    for (let i = 0; i < count; i++) {
      const [lo, hi] = bins[i];
      const x = (i + .5) * w / count;
      ctx.moveTo(x, mid - Math.max(-1, Math.min(1, hi * gain)) * slot * .36);
      ctx.lineTo(x, mid - Math.max(-1, Math.min(1, lo * gain)) * slot * .36);
    }
    ctx.stroke();
  });
}

export function drawScope(canvas, channels){
  paint(canvas, channels.map(channel => envelope(channel, canvas.width).map(([lo, hi]) => [lo, hi])));
}

// 长节目：measureDelivery 已按像素分箱累积整篇包络（原始交付信号），
// 这里叠加全篇保护增益后绘制，内存只占像素箱数量。
export function drawEnvelope(canvas, envelopes, gain = 1) {
  paint(canvas, envelopes.map(box => {
    const bins = new Array(box.width);
    for (let i = 0; i < box.width; i++) {
      bins[i] = [Number.isFinite(box.lo[i]) ? box.lo[i] : 0, Number.isFinite(box.hi[i]) ? box.hi[i] : 0];
    }
    return bins;
  }), gain);
}
