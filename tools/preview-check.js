import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
import {readWavInfo, bufferByteSource} from '../audio/stream-wav.js';
import {deliverWav, measureDelivery, estimateWorkingSetBytes, RESIDENT_AUDIO_BUDGET} from '../audio/stream-render.js';
import {DeliveryLedger} from '../audio/delivery-ledger.js';
import {WavTruncatedError} from '../audio/delivery-errors.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};

function collectingSink(){
  const chunks=[];
  return {chunks,write:async chunk=>chunks.push(chunk),async close(){},async abort(){}};
}
function concatChunks(chunks,total){
  const all=new Uint8Array(total); let offset=0;
  for(const chunk of chunks){ all.set(chunk,offset); offset+=chunk.byteLength; }
  return all;
}
function wavBytesOf(samples,rate){ return new Uint8Array(encodeWav(samples,rate)); }

const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},

  // 任意分段大小/读取边界都必须与小文件整路径逐 PCM 字节一致。
  async long(){
    const demo=demoSource();
    const wav=wavBytesOf(demo.samples,demo.rate);
    const recipe={...defaults,routes:preset('surround')};
    recipe.routes[0].delay=13; recipe.routes[0].gains=[1,-1]; // 负系数 + 延迟
    recipe.routes[2].muted=true;                              // 静音路由
    recipe.routes[3].delay=5;                                 // 多路由不同延迟
    recipe.routes[4].gains=[.5,0];
    const reference=renderMix(decodeWav(wav.buffer),recipe);
    const referenceBytes=Buffer.from(encodeWav(reference.samples,reference.rate));

    for(const mode of ['stereo','mono']){
      const modeRecipe={...recipe,mode};
      const ref=mode==='stereo'?reference:renderMix(decodeWav(wav.buffer),modeRecipe);
      const refBytes=Buffer.from(encodeWav(ref.samples,ref.rate));
      for(const blockFrames of [64,1024,4096]){
        for(const readChunk of [64,4096]){
          const source=bufferByteSource(wav);
          const info=await readWavInfo(source);
          const sink=collectingSink();
          const out=await deliverWav(source,modeRecipe,info,sink,{blockFrames,readChunk});
          const all=concatChunks(sink.chunks,out.bytesWritten);
          assert.equal(all.byteLength,refBytes.length,`${mode} b=${blockFrames} r=${readChunk} 长度`);
          assert.ok(Buffer.from(all).equals(refBytes),`${mode} b=${blockFrames} r=${readChunk} PCM 字节不一致`);
          // 折叠兼容性/相关性必须保持小文件路径的同一计算口径与数值。
          assert.equal(out.gain,ref.gain,`${mode} b=${blockFrames} 增益`);
          assert.equal(out.compatibility,ref.compatibility,`${mode} b=${blockFrames} 兼容性`);
          assert.equal(out.correlation,ref.correlation,`${mode} b=${blockFrames} 相关性`);
          const decoded=decodeWav(all.buffer);
          assert.equal(decoded.frames,ref.samples[0].length);
          assert.equal(decoded.samples.length,mode==='mono'?1:2);
        }
      }
    }

    // 小 fixture 上用 1 帧块 + 1 字节读取分片，覆盖跨读取边界样点位置。
    const tiny=wavBytesOf([Float32Array.from([.25,.5])],8000);
    const tinyRecipe={...defaults,layout:'mono',mode:'mono',routes:preset('mono')};
    tinyRecipe.routes[0].delay=1;
    const tinyRef=renderMix(decodeWav(tiny.buffer),tinyRecipe);
    const tinyRefBytes=Buffer.from(encodeWav(tinyRef.samples,tinyRef.rate));
    const fragmented=bufferByteSource(tiny,1);
    const tinyInfo=await readWavInfo(fragmented);
    const sink=collectingSink();
    const out=await deliverWav(fragmented,tinyRecipe,tinyInfo,sink,{blockFrames:1,readChunk:1});
    const all=concatChunks(sink.chunks,out.bytesWritten);
    assert.ok(Buffer.from(all).equals(tinyRefBytes),'1 帧块 + 1 字节分片必须与小文件路径逐字节相同');
    const decoded=decodeWav(all.buffer);
    assert.equal(decoded.frames,10);
    assert.equal(decoded.samples[0][8],.25);
    assert.equal(decoded.samples[0][7],0);
  },

  // 全篇单一增益（末尾大峰影响开头）、单声道按折叠峰、尾部帧数、截断与台账。
  async 'long-policy'(){
    // 末尾才出现的大峰：L 路系数 2，最后一帧满幅 -> 交付峰约 2，保护增益恰为 0.5。
    const endPeakWav=wavBytesOf([Float32Array.from([.5,1]),new Float32Array(2)],8000);
    const endDecoded=decodeWav(endPeakWav.buffer);
    const endRecipe={...defaults,layout:'stereo',mode:'stereo',ceiling:0,protect:true,routes:preset('stereo')};
    endRecipe.routes[0].gains=[2,0];
    const endRef=renderMix(endDecoded,endRecipe);
    const info=await readWavInfo(bufferByteSource(endPeakWav));
    const measured=await measureDelivery(bufferByteSource(endPeakWav),endRecipe,info,{blockFrames:1});
    assert.equal(measured.gain,endRef.gain);
    assert.equal(measured.gain,.5);
    const sink=collectingSink();
    const delivered=await deliverWav(bufferByteSource(endPeakWav),endRecipe,info,sink,{blockFrames:1});
    const all=concatChunks(sink.chunks,delivered.bytesWritten);
    assert.ok(Buffer.from(all).equals(Buffer.from(encodeWav(endRef.samples,endRef.rate))));
    const outDecoded=decodeWav(all.buffer);
    assert.equal(outDecoded.frames,2);
    assert.equal(outDecoded.samples[0][0],.5); // 开头样点也被末尾峰决定的增益压下

    // 单声道按折叠之后的峰：L=+满幅、R=-满幅，折叠近零 -> 不保护；
    // 同配方立体声模式下 pair 峰为 1 -> 保护生效。
    const foldWav=wavBytesOf([Float32Array.of(1),Float32Array.of(-1)],8000);
    const foldInfo=await readWavInfo(bufferByteSource(foldWav));
    const monoRecipe={...defaults,layout:'stereo',mode:'mono',ceiling:-1,protect:true,routes:preset('stereo')};
    const monoMeasured=await measureDelivery(bufferByteSource(foldWav),monoRecipe,foldInfo,{blockFrames:1});
    assert.equal(monoMeasured.gain,1,'单声道应按折叠后近零的峰计算，不触发增益');
    const stereoRecipe={...monoRecipe,mode:'stereo'};
    const stereoRef=renderMix(decodeWav(foldWav.buffer),stereoRecipe);
    const stereoMeasured=await measureDelivery(bufferByteSource(foldWav),stereoRecipe,foldInfo,{blockFrames:1});
    assert.ok(stereoMeasured.gain<1);
    assert.equal(stereoMeasured.gain,stereoRef.gain);

    // 多路由不同延迟：尾部只延伸到最大延迟帧；静音全部路由时无尾部。
    const tailWav=wavBytesOf([Float32Array.from([.25,.5]),Float32Array.from([.1,.2])],8000);
    const tailInfo=await readWavInfo(bufferByteSource(tailWav));
    const tailRecipe={...defaults,layout:'stereo',mode:'stereo',routes:preset('stereo')};
    tailRecipe.routes[0].delay=1;  // 8 帧
    tailRecipe.routes[1].delay=3;  // 24 帧
    const tailSink=collectingSink();
    const tailOut=await deliverWav(bufferByteSource(tailWav),tailRecipe,tailInfo,tailSink,{blockFrames:1,readChunk:1});
    const tailAll=concatChunks(tailSink.chunks,tailOut.bytesWritten);
    const tailDecoded=decodeWav(tailAll.buffer);
    assert.equal(tailDecoded.frames,26);
    assert.equal(tailDecoded.samples[0][8],.25);
    assert.ok(Math.abs(tailDecoded.samples[1][24]-3277/32768)<1e-6);

    const mutedRecipe={...tailRecipe,routes:tailRecipe.routes.map(r=>({...r,muted:true}))};
    const mutedMeasured=await measureDelivery(bufferByteSource(tailWav),mutedRecipe,tailInfo,{});
    assert.equal(mutedMeasured.frames,2);

    // 源文件音频数据尾部截断必须报 WAV_TRUNCATED。
    const demoWav=wavBytesOf(demoSource().samples,demoSource().rate);
    const cut=demoWav.subarray(0,Math.floor(demoWav.length*0.55));
    await assert.rejects(()=>readWavInfo(bufferByteSource(cut)),e=>e.code==='WAV_TRUNCATED');

    // 台账：失败尝试不清除已完成交付，可用当前配方再次开始。
    const ledger=new DeliveryLedger();
    const recipe={...defaults,routes:preset('surround')};
    const first=ledger.start(recipe);
    ledger.complete(first,{name:'already-delivered.wav',frames:48000});
    const failed=ledger.start(recipe);
    ledger.fail(failed,new WavTruncatedError('cut'));
    assert.equal(ledger.completed.length,1);
    assert.equal(ledger.completed[0].name,'already-delivered.wav');
    assert.equal(ledger.lastFailure.status,'failed');
    const restarted=ledger.start(recipe);
    ledger.complete(restarted,{name:'restarted.wav',frames:48000});
    assert.equal(ledger.completed.length,2);

    // 16 MiB 驻留预算：默认及更大块参数下的单周期估计都在预算内。
    assert.ok(estimateWorkingSetBytes({channels:6,rate:96000},4096)<RESIDENT_AUDIO_BUDGET);
    assert.ok(estimateWorkingSetBytes({channels:6,rate:96000},65536)<RESIDENT_AUDIO_BUDGET);
  },
};

const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
const main=async()=>{
  for(const key of keys){
    if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
    await scenarios[key]();
    console.log(`${key} 通过`);
  }
};
main().catch(error=>{ console.error(error); process.exit(1); });
