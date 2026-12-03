import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
import {renderProgram} from '../audio/program.js';
import {verifyProgram,segmentRms} from '../audio/verify.js';
import {solveRecipe} from '../audio/solve.js';
import {signBackup,restoreBackup} from '../audio/backup.js';
import {canonical,digestText} from '../audio/digest.js';
import {db} from '../audio/meter.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};
const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},
  // 素材甲：前段尾响进入后一核验段；单听切片与全件同位置过滤结果、保护电平相符。
  verify(){
    const rate=8000,frames=8000;
    const left=Float32Array.from({length:frames},(_,n)=>0.1*Math.sin(2*Math.PI*440*n/rate));
    const right=new Float32Array(frames); right[3999]=0.8;
    const source={rate,frames,samples:[left,right]};
    const tail={name:'尾音',coefficients:[1,0.5,0.25,0.125]};
    const recipe={layout:'stereo',mode:'mono',ceiling:-1,protect:true,routes:[
      {channel:'L',gains:[1,0],delay:0,muted:false,filter:null},
      {channel:'R',gains:[0,1],delay:0,muted:false,filter:tail}]};
    const plan={dialogue:[0],locked:[],adjust:[1],steps:[1],filters:[tail],
      segments:[{start:0,end:0.5,dialogueMin:-30,interferenceMax:null},
                {start:0.5,end:1,dialogueMin:null,interferenceMax:-40}]};
    const program=renderProgram(source,recipe,[0]);
    assert.equal(program.frames,8003);                       // 尾响保留
    assert(Math.abs(program.interference[4000]-0.2)<1e-8);   // 前段脉冲的尾响进入后一核验段
    assert(Math.abs(program.interference[4002]-0.05)<1e-8);
    const result=verifyProgram(program,plan);
    const expected=db(Math.sqrt((0.2**2+0.1**2+0.05**2)/4000));
    assert(Math.abs(result.segments[1].interferenceDb-expected)<1e-6);
    // 孤立渲染后段源料不含前段尾响：证明核算按全件同位置进行
    const isolated=renderProgram({rate,frames:4000,samples:[left.slice(4000),right.slice(4000)]},recipe,[0]);
    assert.equal(segmentRms(isolated.interference,0,4000),0);
    // 单听切片 = 全件渲染同位置切片（同一保护电平）
    const slice=program.interference.subarray(4000,8000);
    assert.equal(db(segmentRms(slice,0,4000)),result.segments[1].interferenceDb);
    assert(result.pass);
  },
  // 素材乙：原对白勉强够响，节目末尾尾响触发全篇保护而不合格；求解按 系数总差→少用滤波→给定次序 择取。
  solve(){
    const rate=8000,frames=8000,min=-24;
    const amp=10**((min+0.2)/20)*Math.SQRT2;                 // 对白余量仅 0.2 dB
    const left=Float32Array.from({length:frames},(_,n)=>n<4000?amp*Math.sin(2*Math.PI*440*n/rate):0);
    const right=new Float32Array(frames); right[7999]=0.95;  // 节目末尾尾响尖峰
    const source={rate,frames,samples:[left,right]};
    const base={layout:'stereo',mode:'mono',ceiling:-1,protect:true,routes:[
      {channel:'L',gains:[1,1],delay:0,muted:false,filter:null},
      {channel:'R',gains:[1,1],delay:0,muted:false,filter:null}]};
    const plan={dialogue:[0],locked:[],adjust:[1],steps:[1,0.5,0],
      filters:[{name:'尾音甲',coefficients:[1,0.5]},{name:'尾音乙',coefficients:[1,-0.3]}],
      segments:[{start:0,end:0.5,dialogueMin:min,interferenceMax:null}]};
    const on=renderProgram(source,base,[0]), off=renderProgram(source,{...base,protect:false},[0]);
    assert(on.gain<1&&off.gain===1);                         // 末尾尾响触发全篇保护
    const at=1234;                                           // 两类试听与成品共用同一个保护增益
    assert.equal(on.dialogue[at],off.dialogue[at]*on.gain);
    assert.equal(on.interference[at],off.interference[at]*on.gain);
    assert.equal(on.selection[0][at],off.selection[0][at]*on.gain);
    const before=verifyProgram(on,plan);
    assert(!before.pass&&before.segments[0].dialogueDb<min); // 勉强够响的对白被保护增益压到限值下
    const outcome=solveRecipe(source,base,plan);
    assert(outcome.found);
    assert.equal(outcome.coefficientDiff,0.5);               // 先比较系数总差
    assert.equal(outcome.filterCount,0);                     // 再优先少用滤波
    assert.deepEqual(outcome.recipe.routes[1].gains,[1,0.5]);
    assert.equal(outcome.recipe.routes[0].filter,null);
    assert(outcome.verification.pass);                       // 交付路径复验过线
    const delivered=renderMix(source,outcome.recipe,[0]);
    assert(verifyProgram(delivered,plan).pass);
    // 授权路已有滤波时，保留现状也是选项：过线即不改（系数总差 0、滤波照原样计 1 路）。
    const keep={...base,routes:[base.routes[0],
      {channel:'R',gains:[0,1],delay:0,muted:false,filter:{name:'既有',coefficients:[0.5,0.25]}}]};
    const src2={rate,frames,samples:[left,right.map((x,n)=>n===4000?0.9:0)]};
    const plan2={dialogue:[0],locked:[],adjust:[1],steps:[1],
      filters:[{name:'候选',coefficients:[0.9]}],
      segments:[{start:0,end:0.5,dialogueMin:null,interferenceMax:null},
                {start:0.5,end:1,dialogueMin:null,interferenceMax:-46}]};
    const kept=solveRecipe(src2,keep,plan2);
    assert(kept.found&&kept.coefficientDiff===0&&kept.filterCount===1&&kept.changes.length===0);
    assert.deepEqual(kept.recipe.routes[1].filter,{name:'既有',coefficients:[0.5,0.25]});
  },
  // 素材丙：段 1 需高保护增益、段 2 需低保护增益，无解时指出不能同时达标的段与锁定条件。
  conflict(){
    const rate=8000,frames=8000;
    const ampL=10**((-20+0.175)/20)*Math.SQRT2, ampR=10**(-28/20)*Math.SQRT2;
    const left=Float32Array.from({length:frames},(_,n)=>n<4000?ampL*Math.sin(2*Math.PI*440*n/rate):0);
    const right=Float32Array.from({length:frames},(_,n)=>n>=4000?ampR*Math.sin(2*Math.PI*330*n/rate):0);
    const ls=new Float32Array(frames); ls[1000]=0.6;
    const source={rate,frames,samples:[left,right,ls,new Float32Array(frames)]};
    const base={layout:'quad',mode:'mono',ceiling:-1,protect:true,routes:[
      {channel:'L',gains:[1,1],delay:0,muted:false,filter:null},
      {channel:'R',gains:[1,1],delay:0,muted:false,filter:null},
      {channel:'Ls',gains:[0,0],delay:0,muted:false,filter:null},
      {channel:'Rs',gains:[0,0],delay:0,muted:false,filter:null}]};
    const plan={dialogue:[0],locked:[1],adjust:[2,3],steps:[0,1,2],filters:[],
      segments:[{start:0,end:0.5,dialogueMin:-20,interferenceMax:-20},
                {start:0.5,end:1,dialogueMin:null,interferenceMax:-30}]};
    const outcome=solveRecipe(source,base,plan);
    assert(!outcome.found);
    assert.deepEqual(outcome.conflict.pairs,[[0,1]]);        // 不能同时达标的段
    assert(outcome.conflict.segments.every(seg=>seg.alone)); // 各自单独可达
    assert(outcome.conflict.locks.dialogue.includes('L'));   // 中心对白不改
    assert(outcome.conflict.locks.locked.includes('R'));
    assert(outcome.conflict.lines.some(line=>line.includes('段 1 与段 2 不能同时达标')));
    assert(outcome.conflict.lines.some(line=>line.includes('锁定条件')));
  },
  // 备用配方：签认往返一致；显示名重复按实际系数识别；缺系数或延迟拒绝重出。
  backup(){
    const rate=8000,frames=800;
    const left=Float32Array.from({length:frames},(_,n)=>0.2*Math.sin(2*Math.PI*440*n/rate));
    const right=Float32Array.from({length:frames},(_,n)=>0.1*Math.sin(2*Math.PI*553*n/rate));
    const source={rate,frames,samples:[left,right]};
    const recipe={layout:'stereo',mode:'mono',ceiling:-1,protect:true,routes:[
      {channel:'L',gains:[1,0.5],delay:0.5,muted:false,filter:{name:'柔化',coefficients:[0.7,0.3]}},
      {channel:'R',gains:[0.5,1],delay:0,muted:false,filter:{name:'柔化',coefficients:[0.9,0.1]}}]};
    const result=renderMix(source,recipe);
    const text=JSON.stringify(signBackup(recipe,source,result));
    const restored=restoreBackup(text,source);               // 换机器重出同样的样点及峰值
    assert.deepEqual([...restored.result.samples[0]],[...result.samples[0]]);
    assert.equal(restored.result.meters[0].peak,result.meters[0].peak);
    const resign=body=>JSON.stringify({...body,signature:digestText(canonical(body))});
    const tampered=JSON.parse(text); tampered.recipe.routes[0].gains=[2,2];
    assert.throws(()=>restoreBackup(JSON.stringify(tampered),source),/签认不符/);
    const noCoef=JSON.parse(text); delete noCoef.signature; noCoef.recipe.routes[0].filter={name:'柔化'};
    assert.throws(()=>restoreBackup(resign(noCoef),source),/实际系数/);
    const noDelay=JSON.parse(text); delete noDelay.signature; delete noDelay.recipe.routes[1].delay;
    assert.throws(()=>restoreBackup(resign(noDelay),source),/延迟/);
    assert.throws(()=>restoreBackup(text,{rate,frames,samples:[left,left]}),/素材/);
    assert.equal(digestText('abc'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
