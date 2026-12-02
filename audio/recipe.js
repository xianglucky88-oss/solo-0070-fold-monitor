import {layouts} from './layouts.js';
export function validateRecipe(preset,source){
  const layout=Object.hasOwn(layouts,preset?.layout)?layouts[preset.layout]:null;
  if(!layout || layout.length!==source.samples.length || !Array.isArray(preset.routes) ||
      preset.routes.length!==layout.length || !['mono','stereo'].includes(preset.mode) ||
      !Number.isFinite(preset.ceiling) || preset.ceiling < -30 || preset.ceiling > 0 || typeof preset.protect!=='boolean')
    throw Error('输出模式、裕量或声道布置无效。');
  for(const [i,route] of preset.routes.entries()) if(!route || route.channel!==layout[i] ||
    !Array.isArray(route.gains) || route.gains.length!==2 || route.gains.some(g=>!Number.isFinite(g)||Math.abs(g)>2)||
    !Number.isFinite(route.delay) || route.delay<0 || route.delay>100 || typeof route.muted!=='boolean')
    throw Error('每条路由需要 ±2 内的系数、0–100 毫秒延迟及静音状态。');
}
