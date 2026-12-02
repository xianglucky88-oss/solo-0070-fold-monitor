export function downmix(source,routes){
  const live=routes.filter(r=>!r.muted&&r.gains.some(g=>g!==0));
  const tail=Math.max(0,...live.map(r=>r.frames));
  const outputs=[new Float64Array(source.frames+tail),new Float64Array(source.frames+tail)];
  for(const route of live){
    const input=source.samples[route.index];
    for(const [c,coef] of route.gains.entries()){
      if(!coef) continue;
      const output=outputs[c];
      for(let i=0;i<input.length;i++) output[i+route.frames]+=coef*input[i];
    }
  }
  return outputs;
}
