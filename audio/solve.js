import {convolve} from './filter.js';
import {compileRoutes} from './delay.js';
import {validateRecipe} from './recipe.js';
import {validatePlan} from './plan.js';
import {db} from './meter.js';
import {renderProgram} from './program.js';
import {verifyProgram} from './verify.js';

const lin=dbValue=>10**(dbValue/20);
const MAX_COMBOS=200000;
const MAX_VARIANTS=25;
const fmt=value=>value===-Infinity?'−∞ dB':`${value.toFixed(1)} dB`;

// 找一套全篇恒定、所有核验段都过线的配方。
// 择取次序：与原配方的系数总差升序 → 使用滤波路数升序 → 按给定次序（路线、档位、滤波的列出次序）。
export function solveRecipe(source,baseRecipe,plan){
  validateRecipe(baseRecipe,source);
  validatePlan(plan,baseRecipe,source);
  const rate=source.rate;
  const routes=compileRoutes(baseRecipe.routes,rate);
  const dialogue=new Set(plan.dialogue), locked=new Set(plan.locked);
  const adjustable=plan.adjust.filter(i=>!dialogue.has(i)&&!locked.has(i)&&!routes[i].muted);
  const silent=i=>source.samples[i].every(x=>x===0);
  const active=adjustable.filter(i=>!silent(i));

  // 全件长度：源长 + 各路延迟与（现有或候选）滤波尾响的最大值。
  const candidateTail=Math.max(0,...plan.filters.map(f=>f.coefficients.length-1));
  let frames=source.frames;
  routes.forEach((route,i)=>{
    if(route.muted)return;
    const existing=route.filter?route.filter.coefficients.length-1:0;
    const tail=route.frames+(active.includes(i)?Math.max(existing,candidateTail):existing);
    frames=Math.max(frames,source.frames+tail);
  });
  const segments=plan.segments.map(seg=>[Math.round(seg.start*rate),Math.round(seg.end*rate)]);

  // 路 i 加滤波 filter 的未加权单声道贡献（延迟叠入，尾响保留）。
  const contribution=(i,filter)=>{
    const sig=filter?convolve(source.samples[i],filter.coefficients):Float64Array.from(source.samples[i]);
    const out=new Float64Array(frames);
    const shift=routes[i].frames;
    for(let k=0;k<sig.length;k++)out[k+shift]=sig[k];
    return out;
  };

  // 固定部分：对白路与其余不可调路。
  const mixD=new Float64Array(frames), mixFixed=new Float64Array(frames);
  routes.forEach((route,i)=>{
    if(route.muted||!route.gains.some(g=>g)||active.includes(i))return;
    const sig=contribution(i,route.filter??null);
    const m=(route.gains[0]+route.gains[1])/2;
    const target=dialogue.has(i)?mixD:mixFixed;
    for(let n=0;n<frames;n++)target[n]+=m*sig[n];
  });

  // 对白电平固定，只有保护增益随配方变化：推出全篇所需的最低增益 gLo。
  const rmsD=segments.map(([s,e])=>{
    let sum=0;
    for(let n=s;n<e;n++)sum+=mixD[n]*mixD[n];
    return Math.sqrt(sum/(e-s));
  });
  let gLo=0,dialogueDead=false;
  plan.segments.forEach((seg,s)=>{
    if(seg.dialogueMin===null)return;
    const need=lin(seg.dialogueMin);
    if(rmsD[s]>0)gLo=Math.max(gLo,need/rmsD[s]);
    else if(need>0)dialogueDead=true;
  });

  // 变体信号：固定干扰 + 每条授权路 ×（现有滤波（如有）/不滤波/各候选滤波，按系数去重）。
  const routeFilters=active.map(i=>{
    const current=routes[i].filter??null;
    const seen=new Set();
    return [...(current?[current]:[]),null,...plan.filters].filter(filter=>{
      const key=filter?filter.coefficients.join(','):'';
      if(seen.has(key))return false;
      seen.add(key);return true;
    });
  });
  const variants=[mixFixed];
  const variantBase=active.map((i,pos)=>{
    const base=variants.length;
    for(const filter of routeFilters[pos])variants.push(contribution(i,filter));
    return base;
  });
  if(variants.length>MAX_VARIANTS)throw Error('候选滤波与授权路过多，请精简后再求解。');

  // 每段变体间互能量：组合干扰电平不必重算信号即可求得。
  const energies=segments.map(([s,e])=>{
    const size=variants.length;
    const table=Array.from({length:size},()=>new Float64Array(size));
    for(let v=0;v<size;v++)for(let w=v;w<size;w++){
      let sum=0;
      const a=variants[v],b=variants[w];
      for(let n=s;n<e;n++)sum+=a[n]*b[n];
      table[v][w]=sum;table[w][v]=sum;
    }
    return table;
  });

  // 每路选项：档位成对枚举后按单声道等效合并（保留系数总差最小、同差取给定次序在先者），
  // 原系数总是首选；每个系数选项再分别搭配 不滤波/各候选滤波。
  const routeOptions=active.map((i,pos)=>{
    const original=routes[i].gains;
    const byMono=new Map();
    const consider=(gains,diff,order)=>{
      const m=(gains[0]+gains[1])/2;
      const current=byMono.get(m);
      if(!current||diff<current.diff||(diff===current.diff&&order<current.order))
        byMono.set(m,{gains,diff,order});
    };
    consider(original,0,-1);
    plan.steps.forEach((a,ai)=>plan.steps.forEach((b,bi)=>
      consider([a,b],Math.abs(a-original[0])+Math.abs(b-original[1]),ai*plan.steps.length+bi)));
    const gains=[...byMono.values()].sort((x,y)=>x.order-y.order);
    const options=[];
    for(const g of gains)for(let f=0;f<routeFilters[pos].length;f++)
      options.push({gains:g.gains,mono:(g.gains[0]+g.gains[1])/2,diff:g.diff,
        filter:routeFilters[pos][f],filters:routeFilters[pos][f]?1:0,variant:variantBase[pos]+f});
    return options;
  });

  const total=routeOptions.reduce((n,options)=>n*options.length,1);
  if(total>MAX_COMBOS)throw Error(`组合空间 ${total} 过大，请减少授权路、档位或候选滤波。`);

  // 诊断记录：各段单独可达性、段对共同可达性、各段干扰下限（按最有利估算）。
  const count=segments.length;
  const alone=new Array(count).fill(false);
  const pairOK=Array.from({length:count},()=>new Array(count).fill(false));
  const bestInterference=new Array(count).fill(Infinity);
  const markSolo=pass=>{for(let s=0;s<count;s++)if(pass[s])alone[s]=true;};
  const markJoint=pass=>{
    for(let s=0;s<count;s++){
      if(!pass[s])continue;
      for(let t=0;t<count;t++)if(pass[t])pairOK[s][t]=true;
    }
  };

  const survivors=[];
  const size=variants.length;
  const coefs=new Float64Array(size);
  const indices=new Array(routeOptions.length).fill(0);
  for(;;){
    const chosen=indices.map((option,r)=>routeOptions[r][option]);
    coefs.fill(0);coefs[0]=1;
    let diff=0,filters=0;
    chosen.forEach(option=>{coefs[option.variant]=option.mono;diff+=option.diff;filters+=option.filters;});
    // 第一阶段：用互能量求各段干扰电平，推出该组合可行的增益窗口。
    let gHi=1,windowed=gLo<=1;
    const passSolo=[],passJoint=[];
    for(let s=0;s<count;s++){
      const table=energies[s];
      let energy=0;
      for(let v=0;v<size;v++){
        if(!coefs[v])continue;
        for(let w=0;w<size;w++)if(coefs[w])energy+=coefs[v]*coefs[w]*table[v][w];
      }
      const length=segments[s][1]-segments[s][0];
      const rms=Math.sqrt(Math.max(0,energy)/length);
      const seg=plan.segments[s];
      const needD=seg.dialogueMin===null?0:(rmsD[s]>0?lin(seg.dialogueMin)/rmsD[s]:Infinity);
      if(seg.interferenceMax!==null){
        if(rms>0)gHi=Math.min(gHi,lin(seg.interferenceMax)/rms);
        bestInterference[s]=Math.min(bestInterference[s],db(rms*gLo));
      }
      passSolo.push(needD<=1&&(seg.interferenceMax===null||rms*needD<=lin(seg.interferenceMax)));
      passJoint.push(needD<=1&&(seg.interferenceMax===null||rms*gLo<=lin(seg.interferenceMax)));
    }
    markSolo(passSolo);
    markJoint(passJoint);
    if(windowed&&!dialogueDead&&gLo<=gHi)
      survivors.push({diff:Math.round(diff*1e9)/1e9,filters,rank:[...indices],chosen});
    let p=routeOptions.length-1;
    while(p>=0&&++indices[p]===routeOptions[p].length){indices[p]=0;p--;}
    if(p<0)break;
  }

  // 第二阶段：幸存者按（系数总差、滤波路数、给定次序）排序，逐个精确核算全件峰值与分段电平。
  survivors.sort((a,b)=>a.diff-b.diff||a.filters-b.filters||
    a.rank.reduce((r,x,i)=>r||x-b.rank[i],0));
  const maxAmp=Math.min(32767/32768,10**(baseRecipe.ceiling/20));
  for(const candidate of survivors){
    const mixI=Float64Array.from(mixFixed);
    for(const option of candidate.chosen){
      if(!option.mono)continue;
      const sig=variants[option.variant];
      for(let n=0;n<frames;n++)mixI[n]+=option.mono*sig[n];
    }
    let peak=0;
    for(let n=0;n<frames;n++){
      const value=Math.abs(mixD[n]+mixI[n]);
      if(value>peak)peak=value;
    }
    const gain=baseRecipe.protect&&peak>maxAmp?maxAmp/peak:1;
    if(gain<gLo)continue;
    let pass=true;
    const passExact=[];
    for(let s=0;s<count;s++){
      const [a,b]=segments[s];
      let sumD=0,sumI=0;
      for(let n=a;n<b;n++){sumD+=mixD[n]*mixD[n];sumI+=mixI[n]*mixI[n];}
      const levelD=db(Math.sqrt(sumD/(b-a))*gain), levelI=db(Math.sqrt(sumI/(b-a))*gain);
      const seg=plan.segments[s];
      const okD=seg.dialogueMin===null||levelD>=seg.dialogueMin;
      const okI=seg.interferenceMax===null||levelI<=seg.interferenceMax;
      passExact.push(okD&&okI);
      if(seg.interferenceMax!==null)bestInterference[s]=Math.min(bestInterference[s],levelI);
      pass&&=okD&&okI;
    }
    markSolo(passExact);
    markJoint(passExact);
    if(!pass)continue;
    const recipe={...baseRecipe,routes:baseRecipe.routes.map(route=>({...route,filter:route.filter??null}))};
    const changes=[];
    active.forEach((i,pos)=>{
      const option=candidate.chosen[pos];
      recipe.routes[i]={...recipe.routes[i],gains:[...option.gains],
        filter:option.filter?{name:option.filter.name,coefficients:[...option.filter.coefficients]}:null};
      const before=baseRecipe.routes[i];
      const moved=before.gains[0]!==option.gains[0]||before.gains[1]!==option.gains[1];
      const filtered=(before.filter??null)!==(option.filter??null);
      if(moved||filtered)changes.push({index:i,channel:before.channel,
        from:{gains:[...before.gains],filter:before.filter??null},
        to:{gains:[...option.gains],filter:recipe.routes[i].filter}});
    });
    // 交付路径复验：确保求解引擎与正式渲染判定一致。
    const program=renderProgram(source,recipe,plan.dialogue);
    const verification=verifyProgram(program,plan);
    if(!verification.pass)continue;
    return {found:true,recipe,changes,coefficientDiff:candidate.diff,filterCount:candidate.filters,verification};
  }

  const names=i=>baseRecipe.routes[i].channel;
  const conflict={
    segments:plan.segments.map((seg,s)=>({index:s,alone:alone[s],
      bestDialogueDb:rmsD[s]>0?db(rmsD[s]):-Infinity,
      bestInterferenceDb:bestInterference[s],
      dialogueMin:seg.dialogueMin,interferenceMax:seg.interferenceMax})),
    pairs:[],
    locks:{dialogue:plan.dialogue.map(names),locked:plan.locked.map(names),adjustable:active.map(names)}
  };
  for(let s=0;s<count;s++)for(let t=s+1;t<count;t++)
    if(alone[s]&&alone[t]&&!pairOK[s][t])conflict.pairs.push([s,t]);
  conflict.lines=['没有全篇恒定的配方能让全部核验段过线。'];
  for(const seg of conflict.segments)if(!seg.alone){
    const parts=[];
    if(seg.dialogueMin!==null)parts.push(`对白最好 ${fmt(seg.bestDialogueDb)}（下限 ${seg.dialogueMin} dB）`);
    if(seg.interferenceMax!==null)parts.push(`干扰最低约 ${fmt(seg.bestInterferenceDb)}（上限 ${seg.interferenceMax} dB）`);
    conflict.lines.push(`段 ${seg.index+1} 单独也无法达标：${parts.join('，')}。`);
  }
  for(const [s,t] of conflict.pairs)conflict.lines.push(`段 ${s+1} 与段 ${t+1} 不能同时达标。`);
  conflict.lines.push(`锁定条件：对白路 ${conflict.locks.dialogue.join('、')||'无'} 不改；`+
    `锁定路 ${conflict.locks.locked.join('、')||'无'} 不改；授权路 ${conflict.locks.adjustable.join('、')||'无'}。`);
  return {found:false,conflict};
}
