import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
import {rescueBatch} from '../audio/rescue/batch.js';
import {renderRescue} from '../audio/rescue/render-rescue.js';
import {buildAmbiguousFile, buildJunkFile} from './rescue-fixtures.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};
const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},
  rescue(){
    // 第一件：附加尾部里有像音频头的字节，单件在 A/B 两种配置下都成立但结论不同。
    const f1=buildAmbiguousFile({frames:20,channels:2,rate:16000,junkSize:32,fakeFrames:4});
    // 第二件：奇数 junk 加 RIFF 填充，只有配置 A 能合法解析；其日志再给已确认帧标记与块结束参考。
    const f2=buildJunkFile({frames:10,channels:2,rate:16000,padding:'riff',junkSize:33});
    const v2=new DataView(f2.bytes);
    const mark=v2.getInt16(f2.offsets.dataStart+4*4,true);
    const batch=rescueBatch([
      {name:'F1-歧义.wav',bytes:f1.bytes,log:{}},
      {name:'F2-定锚.wav',bytes:f2.bytes,log:{
        frameMarks:[{frame:4,value:mark}],
        chunkEnds:[{offset:f2.offsets.junkEnd,note:'junk 块结束（含填充）'}],
      }},
    ],{profiles:['A','B']});
    assert.equal(batch.ok,true);
    assert.equal(batch.profile,'A');
    const a=batch.files[0], b=batch.files[1];
    assert.equal(a.frames,20); assert.equal(a.ambiguous,false);
    assert.equal(b.frames,10);
    // 抢救结果仍是严格可导入的 PCM16 WAV。
    const reloaded=decodeWav(encodeWav(a.samples,a.rate));
    assert.equal(reloaded.frames,20); assert.equal(reloaded.samples.length,2);
    assert.deepEqual(Array.from(reloaded.samples[0]),Array.from(a.samples[0]));
    // 停电截断：切掉不足一帧的尾部，只交付样点对齐的整帧，落在缺失帧上的标记拒绝该批。
    const cut=buildJunkFile({frames:10,channels:2,rate:16000,padding:'riff',junkSize:32,cutBytes:4});
    const cv=new DataView(cut.bytes);
    const cutMark=cv.getInt16(cut.offsets.dataStart+2*4,true);
    const cutOk=rescueBatch([{name:'cut.wav',bytes:cut.bytes,log:{frameMarks:[{frame:2,value:cutMark}]}}],{profiles:['A','B']});
    assert.equal(cutOk.ok,true);
    assert.equal(cutOk.files[0].frames,9);
    assert.equal(cutOk.files[0].truncated,true);
    const cutBad=rescueBatch([{name:'cut2.wav',bytes:cut.bytes,log:{frameMarks:[{frame:9,value:1}]}}],{profiles:['A','B']});
    assert.equal(cutBad.ok,false);
  },
  rescueTie(){
    // 并列批次：两种配置解释的参考记录一样多，但数据起点与有效样点分歧，只交付共同前缀。
    const f1=buildAmbiguousFile({frames:20,channels:2,rate:16000,junkSize:32,fakeFrames:4});
    const f2=buildAmbiguousFile({frames:16,channels:2,rate:16000,junkSize:32,fakeFrames:4});
    const batch=rescueBatch([
      {name:'T1.wav',bytes:f1.bytes,log:{chunkEnds:[{offset:f1.offsets.shortDataEnd}]}},
      {name:'T2.wav',bytes:f2.bytes,log:{chunkEnds:[{offset:f2.offsets.shortDataEnd}]}},
    ],{profiles:['A','B']});
    assert.equal(batch.ok,true);
    assert.equal(batch.profile,null);
    assert.equal(batch.files[0].frames,4);
    assert.equal(batch.files[0].declaredFrames,20);
    assert.equal(batch.files[0].pending,16);
    assert.equal(batch.files[1].frames,4);
    assert.equal(batch.files[1].ambiguous,true);
    // 共同前缀的样值在两种解释下确实一致。
    const view=new DataView(f1.bytes);
    const first=view.getInt16(f1.offsets.shortDataStart,true);
    assert.equal(Math.round(batch.files[0].samples[0][0]*32768),first);
  },
  rescueFail(){
    // 无法合法解释的批次：逐件指出冲突，且不产出半成品。
    const bad=new ArrayBuffer(40);
    const r1=rescueBatch([{name:'bad.wav',bytes:bad,log:{}}],{profiles:['A','B']});
    assert.equal(r1.ok,false);
    assert.ok(r1.files[0].conflicts.length);
    const f=buildJunkFile({frames:8,channels:2,rate:16000,padding:'riff',junkSize:32});
    const r2=rescueBatch([{name:'f.wav',bytes:f.bytes,log:{frameMarks:[{frame:2,value:999}]}}],{profiles:['A','B']});
    assert.equal(r2.ok,false);
    assert.ok(r2.files[0].conflicts.some(text=>text.includes('已确认帧偏移')));
  },
  rescueProtect(){
    // 缺失源帧不补静音；延迟产生的确定静音仍属成品；峰值保护只量已确认可交付段。
    const source={rate:8000,frames:4,samples:[Float32Array.from([.9,.9,.9,.9])]};
    const routes=preset('mono'); routes[0].delay=1;
    const r=renderRescue(source,{mode:'mono',layout:'mono',routes,ceiling:-1,protect:true});
    assert.equal(r.confirmedFrames,4);
    assert.equal(r.samples[0].length,12);
    assert.ok(r.samples[0].slice(0,8).every(x=>x===0));
    assert(r.gain<1); assert.equal(r.meters[0].overload,0);
    // 静音路由不限制可信成品长度。
    const muted=preset('mono'); muted[0].muted=true;
    const silent=renderRescue(source,{mode:'mono',layout:'mono',routes:muted,ceiling:-1,protect:true});
    assert.equal(silent.samples[0].length,4);
    assert.ok(silent.samples[0].every(x=>x===0));
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
