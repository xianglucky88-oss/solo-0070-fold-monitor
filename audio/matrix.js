import {convolve} from './filter.js';
// 每路先按指定滤波从该路当前节目声源取样（开头补零、尾响保留），再按延迟叠入。
export function prepared(route,input){
  if(route.muted||!route.gains.some(g=>g!==0))return null;
  return route.filter?convolve(input,route.filter.coefficients):input;
}
export function tailFrames(route){
  return route.frames+(route.filter?route.filter.coefficients.length-1:0);
}
export function downmix(source,routes){
  const live=routes.map(route=>({route,sig:prepared(route,source.samples[route.index])})).filter(x=>x.sig);
  const tail=Math.max(0,...live.map(({route,sig})=>route.frames+sig.length-source.frames));
  const outputs=[new Float64Array(source.frames+tail),new Float64Array(source.frames+tail)];
  for(const {route,sig} of live)for(const [c,coef] of route.gains.entries()){
    if(!coef)continue;
    const output=outputs[c];
    for(let i=0;i<sig.length;i++)output[i+route.frames]+=coef*sig[i];
  }
  return outputs;
}
