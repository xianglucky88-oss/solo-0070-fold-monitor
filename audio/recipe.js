import {layouts} from './layouts.js';
export function validFilter(filter){
  return filter==null ||
    (typeof filter==='object' &&
      (filter.name===undefined||typeof filter.name==='string') &&
      Array.isArray(filter.coefficients) && filter.coefficients.length>=1 &&
      filter.coefficients.length<=64 && filter.coefficients.every(Number.isFinite));
}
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
  for(const route of preset.routes) if(!validFilter(route.filter ?? null))
    throw Error('滤波需要 1–64 个有限实数系数，显示名可省略且允许重复。');
}
