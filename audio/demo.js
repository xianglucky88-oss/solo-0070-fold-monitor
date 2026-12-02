export function demoSource(){
  const rate=16000, frames=rate*3;
  const samples=[220,220,330,60,410,510].map((hz,channel)=>Float32Array.from({length:frames},(_,i)=>{
    const t=i/rate, env=Math.max(0,Math.min(1,t*12,(3-t)*12));
    const pulse=channel===2? (1+Math.cos(t*2*Math.PI))*0.5:1;
    return env*pulse*(channel===4||channel===5?0.18:0.36)*Math.sin(2*Math.PI*hz*t+(channel===1?0.5:0));
  }));
  return {rate,frames,samples};
}
