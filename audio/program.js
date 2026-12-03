import {validateRecipe} from './recipe.js';
import {compileRoutes} from './delay.js';
import {prepared} from './matrix.js';
import {fold} from './fold.js';
import {headroom} from './headroom.js';
// 全件一次合成：成品、对白、干扰共用由全件实际输出峰值产生的同一个保护增益。
// 对白与非对白按各路真实延迟和有符号叠加分别核算；滤波尾响完整保留在信号内。
export function renderProgram(source,recipe,dialogue=[]){
  validateRecipe(recipe,source);
  const routes=compileRoutes(recipe.routes,source.rate);
  const live=routes.map(route=>({route,sig:prepared(route,source.samples[route.index])})).filter(x=>x.sig);
  const tail=Math.max(0,...live.map(({route,sig})=>route.frames+sig.length-source.frames));
  const frames=source.frames+tail;
  const pair=[new Float64Array(frames),new Float64Array(frames)];
  const groups={dialogue:[new Float64Array(frames),new Float64Array(frames)],
                interference:[new Float64Array(frames),new Float64Array(frames)]};
  const marked=new Set(dialogue);
  for(const {route,sig} of live){
    const group=marked.has(route.index)?groups.dialogue:groups.interference;
    for(const [c,coef] of route.gains.entries()){
      if(!coef)continue;
      for(let i=0;i<sig.length;i++){
        const v=coef*sig[i];
        pair[c][i+route.frames]+=v;
        group[c][i+route.frames]+=v;
      }
    }
  }
  const mono=fold(pair);
  const selection=recipe.mode==='mono'?mono:pair;
  const output=headroom(selection,recipe.ceiling,recipe.protect);
  const gain=output.gain;
  const scale=channel=>gain===1?channel:channel.map(x=>x*gain);
  return {rate:source.rate,frames,pair,mono,selection:output.samples,input:output.input,gain,
    dialogue:scale(fold(groups.dialogue)[0]),interference:scale(fold(groups.interference)[0])};
}
