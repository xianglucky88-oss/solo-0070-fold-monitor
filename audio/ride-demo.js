// 内置走带样例：前两支话筒延迟不同、在中段同刻叠加。
// 默认核验段放宽到 0.5，整件可交付；把 limit 收紧到 0.2 即得到叠加失败、单听合格的对照场景。
// 其余声道静音，不参与左右差值与峰值贡献。
export function demoRideSpec(source,{limit=0.5}={}){
  const frames=source.frames;
  const p=(r)=>Math.min(frames-1,Math.max(0,Math.round(frames*r)));
  return {
    maxStep:0.01,
    segments:[{start:p(7/16),end:p(11/16),limit}],
    channels:source.samples.map((_,ch)=>{
      if(ch>=2) return {muted:true,delay:0,points:[
        {frame:p(1/8),options:[{gains:[0,0]}],pinned:true,suggested:0},
        {frame:p(1/2),options:[{gains:[0,0]}],pinned:true,suggested:0},
        {frame:p(7/8),options:[{gains:[0,0]}],pinned:true,suggested:0},
      ]};
      return {muted:false,delay:ch*2,points:[
        {frame:p(1/8),options:[{gains:ch?[0.6,0.4]:[0.8,0.7]}],pinned:true,suggested:0},
        {frame:p(1/2),options:[{gains:ch?[0.6,0.4]:[0.8,0.7]},{gains:[0.9,0.1]}],suggested:0},
        {frame:p(7/8),options:[{gains:ch?[0.6,0.4]:[0.8,0.7]}],pinned:true,suggested:0},
      ]};
    }),
  };
}
