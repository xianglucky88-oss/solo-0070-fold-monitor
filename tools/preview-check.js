import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
import {analyzeDiagnosis, buildAuditionPair, PCM16_POS_BOUND} from '../audio/diagnose.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};
const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},
  diagnose(){
    // 三路恒定叠出正向超限：单路移除都不达标；同基数平局按原输入顺序取 [0,1]。
    const qRate=8000,qFrames=8;
    const qSource={rate:qRate,frames:qFrames,samples:[0,1,2,3].map(()=>Float32Array.from({length:qFrames},()=>1))};
    const qRoutes=preset('quad');
    qRoutes[0].gains=[1.2,1.2];qRoutes[1].gains=[0.9,0.9];qRoutes[2].gains=[0.7,0.7];qRoutes[3].muted=true;
    const qRecipe={layout:'quad',mode:'mono',ceiling:-1,protect:false,routes:qRoutes};
    const q=analyzeDiagnosis(qSource,qRecipe,{mode:'mono'});
    assert.equal(q.segments.length,1);
    const qs=q.segments[0];
    assert.equal(qs.startFrame,0);assert.equal(qs.endFrame,8);
    assert.equal(qs.worst.frame,0);assert.ok(Math.abs(qs.worst.value-2.8)<1e-9);
    assert.equal(qs.contributions.map(c=>c.channel).join(','),'L,R,Ls');
    assert.deepEqual(qs.combo.indices,[0,1]);assert.equal(qs.combo.size,2);
    assert.ok(qs.singletons.every(s=>!s.feasible));
    assert.ok(qs.combo.peakAbs<PCM16_POS_BOUND);
    const qPair=buildAuditionPair(qSource,qRecipe,{mode:'mono'},qs,qs.combo.indices,q.signal);
    assert.equal(qPair.all.length,8);assert.equal(qPair.bypass.length,8);
    assert.ok(Math.max(...qPair.all)<=PCM16_POS_BOUND+1e-12);
    assert.ok(Math.max(...qPair.bypass)<PCM16_POS_BOUND);
    assert.ok(Math.abs(qPair.gain-PCM16_POS_BOUND/2.8)<1e-12);
    // 延迟回溯：0.125ms @8kHz 取整 1 样点，输出帧 3 的脉冲回到源帧 2。
    const dSource={rate:8000,frames:4,samples:[Float32Array.from([0,0,1,0]),Float32Array.from([0,0,0,0])]};
    const dRoutes=preset('stereo');dRoutes[0].gains=[2,0];dRoutes[0].delay=0.125;dRoutes[1].gains=[0,2];
    const dRecipe={layout:'stereo',mode:'stereo',ceiling:-1,protect:false,routes:dRoutes};
    const d=analyzeDiagnosis(dSource,dRecipe,{mode:'stereo',channel:0});
    assert.deepEqual(Array.from(d.signal),[0,0,0,2,0]);
    assert.equal(d.segments.length,1);
    const ds=d.segments[0];
    assert.equal(ds.startFrame,3);assert.equal(ds.worst.frame,3);
    const c0=ds.contributions[0];
    assert.equal(c0.routeIndex,0);assert.equal(c0.delayFrames,1);assert.equal(c0.sourceFrame,2);
    assert.equal(c0.sourceValue,1);assert.equal(c0.contribution,2);assert.equal(c0.pcmCode,65536);
    assert.deepEqual(ds.combo.indices,[0]);
    // 单声道按实际折叠：[1,-1] 路折叠系数为 0，不计入贡献与候选。
    const cSource={rate:8000,frames:2,samples:[Float32Array.from([1,1]),Float32Array.from([1,1])]};
    const cRoutes=preset('stereo').map((r,i)=>i===0?{...r,gains:[1,-1]}:{...r,gains:[1,1]});
    const cRecipe={layout:'stereo',mode:'mono',ceiling:0,protect:false,routes:cRoutes};
    const c=analyzeDiagnosis(cSource,cRecipe,{mode:'mono'});
    assert.equal(c.segments.length,1);
    assert.deepEqual(c.segments[0].contributions.map(x=>x.channel),['R']);
    assert.deepEqual(c.segments[0].combo.indices,[1]);
    // 必须多路：两路反相逐帧交替主导；任一路单独关闭都不达标，
    // 单独关 R 会在帧 0 把峰值从约 1.2 放大到约 2.0（反而更糟）。
    const aSource={rate:8000,frames:2,samples:[Float32Array.from([1,-0.4]),Float32Array.from([-0.4,1])]};
    const aRoutes=preset('stereo').map(r=>({...r,gains:[2,2]}));
    const aRecipe={layout:'stereo',mode:'mono',ceiling:-1,protect:false,routes:aRoutes};
    const a=analyzeDiagnosis(aSource,aRecipe,{mode:'mono'});
    assert.equal(a.segments.length,1);
    const as=a.segments[0];
    assert.deepEqual(as.combo.indices,[0,1]);
    assert.ok(as.singletons.every(s=>!s.feasible));
    const rSolo=as.combo.memberSolo.find(m=>m.index===1);
    assert.equal(rSolo.soloFeasible,false);assert.ok(rSolo.soloPeakAbs>1.9);
    const aPair=buildAuditionPair(aSource,aRecipe,{mode:'mono'},as,[0,1],a.signal);
    assert.ok(aPair.bypass.every(x=>x===0));
    assert.ok(Math.max(...aPair.all)<=PCM16_POS_BOUND+1e-12);
    // 与 renderMix 透出的保护前 raw 完全一致；诊断不写回配方。
    const before=JSON.stringify(aRecipe.routes);
    const rendered=renderMix(aSource,aRecipe);
    assert.deepEqual(Array.from(rendered.raw[0]),Array.from(a.signal));
    assert.equal(JSON.stringify(aRecipe.routes),before);
    // 交付时间窗口过滤。
    const w=analyzeDiagnosis(qSource,qRecipe,{mode:'mono'},{startFrame:2,endFrame:4});
    assert.equal(w.segments.length,1);assert.equal(w.segments[0].startFrame,2);assert.equal(w.segments[0].endFrame,4);
    assert.equal(analyzeDiagnosis(qSource,qRecipe,{mode:'mono'},{startFrame:0,endFrame:0}).segments.length,0);
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
