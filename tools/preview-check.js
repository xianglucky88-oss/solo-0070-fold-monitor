import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {planLevelMatch} from '../audio/ab-match.js';
import {linearLevel} from '../audio/crossfade.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};
const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},
  ab(){
    const range={startFrame:2,endFrame:6};
    const confirmed={rate:8000,samples:[
      Float64Array.of(9,9,1,1,1,1,0,0),
      Float64Array.of(9,9,1,1,1,1,0,0),
    ]};
    const candidate={rate:8000,samples:[Float64Array.of(9,9,.5,.5,.5,.5,0,0)]};
    const plan=planLevelMatch(confirmed,candidate,range);
    assert.equal(plan.action,'attenuate-confirmed');
    assert.ok(Math.abs(plan.gains.confirmed-0.5)<1e-12);
    assert.equal(plan.gains.candidate,1);
    const matchedA=confirmed.samples.flatMap(ch=>Array.from(ch.slice(2,6),x=>x*plan.gains.confirmed));
    const energyA=matchedA.reduce((sum,x)=>sum+x*x,0)/matchedA.length;
    const energyB=Array.from(candidate.samples[0].slice(2,6)).reduce((sum,x)=>sum+x*x,0)/4;
    assert.ok(Math.abs(energyA-energyB)<1e-12);

    const silentA=planLevelMatch(
      {rate:8000,samples:[Float64Array.of(1,1,0,0,0,0)]},
      {rate:8000,samples:[Float64Array.of(1,1,2,2,2,2)]},
      {startFrame:2,endFrame:6},
    );
    assert.equal(silentA.action,'unmatched-silent');
    assert.equal(silentA.gains.confirmed,1);
    assert.equal(silentA.gains.candidate,1);
    assert.match(silentA.message,/无法匹配/);
    assert.throws(()=>planLevelMatch(confirmed,candidate,{startFrame:5,endFrame:9}),/源素材范围内/);

    assert.equal(linearLevel(1,0,0),1);
    assert.equal(linearLevel(1,0,1),0);
    assert.ok(Math.abs(linearLevel(.4,.6,.25)-.45)<1e-12);
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
