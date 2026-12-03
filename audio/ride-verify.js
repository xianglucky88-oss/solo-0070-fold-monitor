import {rideCoefficients} from './ride-coeff.js';

// 对一份已选走带逐输出帧复核全部交付约束；静音路不作贡献。
export function verifyRide(source,spec,rendered){
  const violations=[];
  if(!rendered || !rendered.feasible)
    return {ok:false,violations:[{kind:'infeasible',message:rendered?.reason??'走带无解。'}]};
  const channels=spec.channels;
  const rows=channels.map((channel,ch)=>channel.muted?null:
    rideCoefficients(rendered.selection[ch].map(p=>({frame:p.frame,gains:p.gains})),source.frames));
  // 1) 每帧系数变化不超过给定限额。
  for(let ch=0;ch<channels.length;ch++){
    if(!rows[ch]) continue;
    for(let frame=1;frame<source.frames;frame++) for(let c=0;c<2;c++){
      const delta=Math.abs(rows[ch][frame][c]-rows[ch][frame-1][c]);
      if(delta>spec.maxStep+1e-12) violations.push({kind:'maxStep',channel:ch,frame,coefficient:c,delta});
    }
  }
  // 2) 核验段左右未经峰值保护的差值上限。
  for(const seg of spec.segments??[]){
    for(let frame=seg.start;frame<=seg.end;frame++){
      let left=0,right=0;
      for(let ch=0;ch<channels.length;ch++){
        if(!rows[ch]) continue;
        left+=rows[ch][frame][0]; right+=rows[ch][frame][1];
      }
      const diff=Math.abs(left-right);
      if(diff>seg.limit+1e-12) violations.push({kind:'segment',frame,start:seg.start,end:seg.end,limit:seg.limit,diff});
    }
  }
  // 3) 峰值保护后的样点峰不得越过裕量；折叠与立体声取自同一走带。
  const peak=Math.max(...rendered.meters.map(m=>m.peak));
  const max=Math.min(32767/32768,10**((rendered.ceiling??-1)/20));
  if(rendered.gain!==1 && peak>max+1e-12) violations.push({kind:'peak',peak,limit:max});
  return {ok:violations.length===0,violations};
}
