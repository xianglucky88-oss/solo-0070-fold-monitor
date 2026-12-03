import {solveRide} from './ride-solve.js';
import {rideCoefficients} from './ride-coeff.js';
import {fold} from './fold.js';
import {headroom} from './headroom.js';
import {meter} from './meter.js';
import {compatibility} from './compatibility.js';
import {correlation} from './correlation.js';

// 按每帧系数矩阵下混；静音路不作贡献，延迟按整数样点移位。
function downmixRide(source,channels,frames,selection){
  const tail=Math.max(0,...channels.map((channel,ch)=>
    channel.muted?0:Math.round(channel.delay*source.rate/1000)));
  const length=source.frames+tail;
  const outputs=[new Float64Array(length),new Float64Array(length)];
  channels.forEach((channel,ch)=>{
    if(channel.muted) return;
    const shift=Math.round(channel.delay*source.rate/1000);
    const rows=rideCoefficients(selection[ch].map(p=>({frame:p.frame,gains:p.gains})),source.frames);
    const input=source.samples[ch];
    for(let frame=0;frame<input.length;frame++){
      const sample=input[frame];
      outputs[0][frame+shift]+=rows[frame][0]*sample;
      outputs[1][frame+shift]+=rows[frame][1]*sample;
    }
  });
  return outputs;
}

// 走带交付：无解时不产出新制品（由调用方保留旧制品）；有解时立体声和折叠取自同一走带。
export function renderRide(source,spec,options={}){
  const solved=solveRide(source,spec);
  if(!solved.feasible) return {...solved,samples:null};
  const channels=spec.channels.map(channel=>({muted:channel.muted,delay:channel.delay??0}));
  const pair=downmixRide(source,channels,solved.frames,solved.selection);
  const mono=fold(pair);
  // 峰值保护以整件实际混音的样点峰值为准，立体声与折叠使用同一全局增益。
  const ceiling=options.ceiling??-1, protect=options.protect??true;
  const stereo=headroom(pair,ceiling,protect);
  const gain=stereo.gain;
  const monoSamples=gain===1?mono:mono.map(ch=>ch.map(x=>x*gain));
  return {
    ...solved, samples:stereo.samples, monoSamples, gain, ceiling, rate:source.rate,
    meters:stereo.samples.map(meter), monoMeters:monoSamples.map(meter),
    compatibility:compatibility(pair,mono), correlation:correlation(pair),
  };
}
