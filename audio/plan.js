import {layouts} from './layouts.js';
import {compileRoutes} from './delay.js';
import {tailFrames} from './matrix.js';
// 核验方案：混音师标出的核验段、各段对白/干扰电平限值，以及求解授权。
// dialogue 为对白路（中心对白，求解不改）；locked 为锁定路；adjust 为授权路。
export function defaultPlan(layout){
  const names=layouts[layout];
  const center=names.indexOf('C');
  const adjust=names.map((_,i)=>i).filter(i=>i!==center&&names[i]!=='L'&&names[i]!=='R'&&names[i]!=='LFE');
  return {
    dialogue:center<0?[]:[center],
    locked:[],
    adjust,
    steps:[-2,-1.5,-1,-0.5,0,0.5,1,1.5,2],
    filters:[
      {name:'近讲柔化',coefficients:[0.7,0.3]},
      {name:'厅堂尾音',coefficients:[1,0.3,0.1]},
      {name:'轮廓收紧',coefficients:[-0.2,1,-0.2]}],
    segments:[
      {start:0.4,end:1.4,dialogueMin:-20,interferenceMax:-12},
      {start:1.6,end:2.6,dialogueMin:-20,interferenceMax:-12}]
  };
}
function indexList(value,label,count){
  if(!Array.isArray(value)||value.some(i=>!Number.isInteger(i)||i<0||i>=count))
    throw Error(`${label}需要 0–${count-1} 内的路线序号。`);
  if(new Set(value).size!==value.length)throw Error(`${label}的路线序号重复。`);
  return value;
}
export function validatePlan(plan,recipe,source){
  const count=recipe.routes.length;
  if(!plan||typeof plan!=='object')throw Error('需要核验方案。');
  indexList(plan.dialogue,'对白路',count);
  indexList(plan.locked,'锁定路',count);
  indexList(plan.adjust,'授权路',count);
  if(!Array.isArray(plan.steps)||plan.steps.some(s=>!Number.isFinite(s)||Math.abs(s)>2))
    throw Error('档位需要 ±2 内的实数。');
  if(!Array.isArray(plan.filters)||plan.filters.some(f=>!f||typeof f.name!=='string'||
      !Array.isArray(f.coefficients)||!f.coefficients.length||f.coefficients.length>64||
      f.coefficients.some(c=>!Number.isFinite(c))))
    throw Error('候选滤波需要显示名和 1–64 个有限实数系数。');
  if(!Array.isArray(plan.segments))throw Error('需要核验段列表。');
  const level=v=>v===null||Number.isFinite(v);
  const routes=compileRoutes(recipe.routes,source.rate);
  const tail=Math.max(0,...plan.filters.map(f=>f.coefficients.length-1));
  let frames=source.frames;
  routes.forEach((route,i)=>{
    if(route.muted)return;
    let reach=tailFrames(route);
    if(plan.adjust.includes(i))reach=Math.max(reach,route.frames+tail);
    frames=Math.max(frames,source.frames+reach);
  });
  for(const seg of plan.segments){
    if(!seg||!Number.isFinite(seg.start)||!Number.isFinite(seg.end)||seg.start<0||seg.start>=seg.end)
      throw Error('核验段需要 0 ≤ 起点 < 终点（秒）。');
    if(!level(seg.dialogueMin)||!level(seg.interferenceMax))
      throw Error('电平限值需要实数或 null（不限）。');
    if(Math.round(seg.end*source.rate)>frames)
      throw Error('核验段超出节目范围（含尾响）。');
  }
}
