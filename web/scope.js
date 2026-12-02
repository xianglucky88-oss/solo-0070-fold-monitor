import {envelope} from '../audio/envelope.js';
export function drawScope(canvas,channels){
  const ctx=canvas.getContext('2d'), w=canvas.width, h=canvas.height, slot=h/channels.length;
  ctx.fillStyle='#102c2c';ctx.fillRect(0,0,w,h);
  channels.forEach((channel,c)=>{
    const mid=(c+.5)*slot;
    ctx.fillStyle='#456564';ctx.fillRect(0,mid,w,1);
    ctx.strokeStyle=c?'#ffcf79':'#67ebce';ctx.beginPath();
    const bins=envelope(channel,w);
    bins.forEach(([lo,hi],i)=>{const x=(i+.5)*w/bins.length;ctx.moveTo(x,mid-hi*slot*.36);ctx.lineTo(x,mid-lo*slot*.36);});
    ctx.stroke();
  });
}
