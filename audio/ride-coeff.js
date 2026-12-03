// 走带逐帧系数：控制点档位在相邻点之间按帧均匀换位（线性插值）。
// 每路在每个控制点拥有一个档位 [左系数, 右系数]，控制点之外沿用最近端点。
export function rideCoefficients(points, frames){
  const ordered=[...points].sort((a,b)=>a.frame-b.frame);
  const first=ordered[0], last=ordered[ordered.length-1];
  const rows=new Array(frames);
  for(let frame=0; frame<frames; frame++){
    let a=first, b=last;
    if(frame<=first.frame){ a=b=first; }
    else if(frame>=last.frame){ a=b=last; }
    else for(let k=0;k<ordered.length-1;k++){
      if(frame>=ordered[k].frame && frame<=ordered[k+1].frame){ a=ordered[k]; b=ordered[k+1]; break; }
    }
    const span=b.frame-a.frame;
    const t=span===0 ? 0 : (frame-a.frame)/span;
    rows[frame]=a.gains.map((coef,c)=>coef+(b.gains[c]-coef)*t);
  }
  return rows;
}
