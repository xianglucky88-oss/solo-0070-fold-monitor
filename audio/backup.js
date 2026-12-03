import {renderMix} from './render.js';
import {canonical,digestSamples,digestText} from './digest.js';

const FORMAT='fold-monitor-backup';
function cleanRecipe(recipe){
  return {layout:recipe.layout,mode:recipe.mode,ceiling:recipe.ceiling,protect:recipe.protect,
    routes:recipe.routes.map(route=>({channel:route.channel,gains:[...route.gains],
      delay:route.delay,muted:route.muted,
      filter:route.filter?{name:route.filter.name??'',coefficients:[...route.filter.coefficients]}:null}))};
}
function materialOf(source){
  return {rate:source.rate,frames:source.frames,channels:source.samples.length,
    sha256:digestSamples(source.samples)};
}
function deliveryOf(recipe,result){
  return {mode:recipe.mode,frames:result.samples[0].length,
    peak:Math.max(...result.meters.map(m=>m.peak)),gain:result.gain,
    sha256:digestSamples(result.samples)};
}
// 签认备用配方：配方、素材指纹、交付指纹一并摘要签名。
export function signBackup(recipe,source,result){
  const body={format:FORMAT,version:1,recipe:cleanRecipe(recipe),
    material:materialOf(source),delivery:deliveryOf(recipe,result)};
  return {...body,signature:digestText(canonical(body))};
}
// 重出校验：签认不符、缺少识别滤波所需的实际系数或绑定的延迟、
// 素材不符、样点或峰值不一致，都拒绝重出（调用方保留上次的备用版）。
export function restoreBackup(text,source){
  let data;
  try{data=JSON.parse(text);}catch{throw Error('备用配方不是有效的 JSON。');}
  if(!data||data.format!==FORMAT||data.version!==1||typeof data.signature!=='string')
    throw Error('备用配方格式不受支持。');
  const {signature,...body}=data;
  if(digestText(canonical(body))!==signature)throw Error('备用配方签认不符，可能被改动。');
  const recipe=body.recipe;
  if(!recipe||!Array.isArray(recipe.routes))throw Error('备用配方缺少路由。');
  for(const route of recipe.routes){
    if(!route||!Number.isFinite(route.delay))
      throw Error('备用配方缺少绑定的延迟，已拒绝重出。');
    if(route.filter!=null&&(!route.filter||!Array.isArray(route.filter.coefficients)||
        !route.filter.coefficients.length||route.filter.coefficients.some(c=>!Number.isFinite(c))))
      throw Error('备用配方缺少识别滤波所需的实际系数，已拒绝重出。');
  }
  if(canonical(materialOf(source))!==canonical(body.material))
    throw Error('打开的素材与备用配方记录不符。');
  const result=renderMix(source,recipe);
  if(canonical(deliveryOf(recipe,result))!==canonical(body.delivery))
    throw Error('重出的样点或峰值与备用配方记录不一致。');
  return {recipe,result};
}
