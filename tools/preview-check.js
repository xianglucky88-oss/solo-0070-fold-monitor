import assert from 'node:assert/strict';
import {decodeWav} from '../audio/decode.js';
import {encodeWav} from '../audio/encode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';
import {solveRide} from '../audio/ride-solve.js';
import {renderRide} from '../audio/ride-render.js';
import {verifyRide} from '../audio/ride-verify.js';
import {rideSession} from '../audio/ride-session.js';
import {rideCoefficients} from '../audio/ride-coeff.js';
const defaults={mode:'stereo',layout:'surround',routes:preset('surround'),ceiling:-1,protect:true};
const scenarios={
  input(){const original=demoSource();const decoded=decodeWav(encodeWav(original.samples,original.rate));assert.equal(decoded.frames,original.frames);assert.equal(decoded.samples.length,6);assert.throws(()=>decodeWav(new ArrayBuffer(8)));assert.equal(sourceStats(decoded,'surround')[2].name,'C');},
  delay(){const routes=preset('mono');routes[0].delay=1;const source={rate:8000,frames:2,samples:[[.25,.5]]};const result=renderMix(source,{...defaults,routes,layout:'mono'});assert.equal(result.samples[0].length,10);assert.equal(result.samples[0][8],.25);assert.equal(result.samples[0][7],0);},
  fold(){const routes=preset('mono');routes[0].gains=[1,-1];const result=renderMix({rate:8000,frames:2,samples:[[.25,.5]]},{...defaults,routes,layout:'mono',mode:'mono'});assert.equal(result.correlation,-1);assert.equal(result.compatibility,-Infinity);assert.equal(result.meters[0].peak,0);},
  protect(){const routes=preset('stereo');routes[0].gains=[2,2];const source={rate:8000,frames:1,samples:[[.8],[0]]};const a=renderMix(source,{...defaults,routes,layout:'stereo'}),b=renderMix(source,{...defaults,routes,layout:'stereo',protect:false});assert(a.gain<1&&a.meters[0].overload===0&&b.meters[0].overload===1);},
  export(){const result=renderMix(demoSource(),defaults);const output=decodeWav(encodeWav(result.samples,result.rate));assert.equal(output.frames,48000);assert.equal(output.samples.length,2);assert.equal(envelope(output.samples[0],128).length,128);},
  ride(){
    // 两支延迟不同的话筒：ch0 无延迟、ch1 延迟 2 毫秒（8 kHz 下 16 样点），中段 140–220 帧同刻叠加。
    const frames=320, rate=8000;
    const burst=(a,b)=>Float32Array.from({length:frames},(_,i)=>i>=a&&i<b?0.9:0);
    const source={rate,frames,samples:[burst(40,220),burst(140,300)]};
    const build=(overrides={})=>({
      maxStep:0.01,
      segments:[{start:140,end:220,limit:overrides.limit??0.2}],
      channels:[
        {muted:overrides.mute0??false,delay:0,points:[
          {frame:40,options:[{gains:[0.8,0.7]}],pinned:true,suggested:0},
          {frame:160,options:overrides.mid0??[{gains:[0.8,0.7]},{gains:[0.9,0.1]}],pinned:overrides.pinMid??false,suggested:0},
          {frame:280,options:[{gains:[0.8,0.7]}],pinned:true,suggested:0},
        ]},
        {muted:false,delay:2,points:[
          {frame:40,options:[{gains:[0.6,0.4]}],pinned:true,suggested:0},
          {frame:160,options:overrides.mid1??[{gains:[0.6,0.4]},{gains:[0.9,0.1]}],pinned:overrides.pinMid??false,suggested:0},
          {frame:280,options:[{gains:[0.6,0.4]}],pinned:true,suggested:0},
        ]},
      ],
    });
    // 1) 一路单听合格：静音 ch0 后只剩 ch1，建议档差值 0.2 恰好满足，走带可行且零调节量。
    const solo=solveRide(source,build({mute0:true}));
    assert.equal(solo.feasible,true); assert.equal(solo.cost,0);
    // 2) 与另一延迟路同刻叠加就失败：两路同时活动时，任何中段档位组合都无法把叠加差值压进 0.2。
    const overlap=solveRide(source,build());
    assert.equal(overlap.feasible,false);
    assert.deepEqual(overlap.conflictSegments,[{start:140,end:220,limit:0.2}]);
    assert.equal(overlap.failedFrame,160);
    // 放宽核验段后同一组档位变得可行，且最优解保留全部建议档（成本为 0）。
    const relaxed=solveRide(source,build({limit:0.5}));
    assert.equal(relaxed.feasible,true); assert.equal(relaxed.cost,0);
    assert.deepEqual(relaxed.key,[0,0,0,0,0,0]);
    // 3) 被钉死后彻底无解：中段控制点钉在极端档，诊断需指出冲突段与全部锁定点。
    const pinned=solveRide(source,build({pinMid:true,
      mid0:[{gains:[0.9,0.1]}],mid1:[{gains:[0.9,0.1]}]}));
    assert.equal(pinned.feasible,false);
    assert.deepEqual(pinned.conflictSegments,[{start:140,end:220,limit:0.2}]);
    assert.deepEqual(pinned.lockedPoints.map(p=>p.channel),[0,1]);
    assert.ok(pinned.lockedPoints.every(p=>p.frame===160&&p.pinned===true));
    // 无解时不产出新制品：renderRide 返回 null samples，由调用方保留旧制品。
    const dead=renderRide(source,build());
    assert.equal(dead.feasible,false); assert.equal(dead.samples,null);
    // 4) 同分按输入档位次序：建议档因每帧变化限额不可达，两个替代档曼哈顿等距（同分）、到端点等距且都可达。
    const tieSrc={rate:8000,frames:200,samples:[Float32Array.from({length:200},()=>0.5)]};
    // 端点 E=[1,0]，跨度 100，maxStep=0.004。建议档 S=[1.5,-0.5] 每帧变化 .005 超限不可达。
    // A=[1.3,0] 偏左系数、B=[1,-0.3] 偏右系数：到 E 单系数变化均 .3（每帧 .003 可达），
    //   相对 S 的曼哈顿偏差均为 .7（同分）。
    const optS={gains:[1.5,-0.5]},optA={gains:[1.3,0]},optB={gains:[1,-0.3]};
    const dev=o=>Math.abs(o.gains[0]-optS.gains[0])+Math.abs(o.gains[1]-optS.gains[1]);
    assert.ok(Math.abs(dev(optA)-0.7)<1e-12); assert.ok(Math.abs(dev(optB)-0.7)<1e-12);
    const tieSpec=order=>({maxStep:0.004,segments:[],channels:[{muted:false,delay:0,points:[
      {frame:0,options:[{gains:[1,0]}],pinned:true,suggested:0},
      {frame:100,options:order,suggested:1},
      {frame:199,options:[{gains:[1,0]}],pinned:true,suggested:0},
    ]}]});
    assert.equal(solveRide(tieSrc,tieSpec([optA,optS,optB])).selection[0][1].option,0);
    const swapped=solveRide(tieSrc,tieSpec([optB,optS,optA]));
    assert.equal(swapped.selection[0][1].option,0);
    assert.deepEqual(swapped.selection[0][1].gains,optB.gains);
    // 5) 同一份走带同时喂给立体声与折叠，试听段与整件成品样点一致；峰值保护取整件实际混音峰。
    const rendered=renderRide(source,build({limit:0.5}),{ceiling:-1,protect:true});
    const check=verifyRide(source,build({limit:0.5}),rendered);
    assert.equal(check.ok,true); assert.deepEqual(check.violations,[]);
    assert.equal(rendered.samples.length,2);
    assert.equal(rendered.monoSamples.length,1);
    assert.equal(rendered.samples[0].length,rendered.monoSamples[0].length);
    // 折叠结果必须等于同走带立体声左右声道的平均，且应用同一全局增益。
    for(let i=0;i<rendered.samples[0].length;i++)
      assert.ok(Math.abs(rendered.monoSamples[0][i]-(rendered.samples[0][i]+rendered.samples[1][i])*0.5)<1e-12);
    // 拖到核验段试听的样点与整件成品完全一致（同一走带、同一份渲染输出）。
    const window=rendered.samples.map(ch=>ch.slice(140,221));
    for(let f=0;f<window[0].length;f++){
      assert.equal(window[0][f],rendered.samples[0][140+f]);
      assert.equal(window[1][f],rendered.samples[1][140+f]);
    }
    // 峰值保护后任何样点都不越过裕量。
    const cap=10**(-1/20);
    assert.ok(Math.max(...rendered.meters.map(m=>m.peak))<=cap+1e-12);
    assert.ok(rendered.gain<1);
    // 延迟路在输出上正确移位：ch1 源从帧 140 起、移位 16 样点，其最早贡献落在输出帧 156。
    // 在 ch0 静音的 solo 走带下可干净隔离 ch1，确认 156 之前无声、156 起有声。
    const soloRender=renderRide(source,build({mute0:true,limit:0.5}),{ceiling:-1,protect:false});
    assert.equal(soloRender.samples[0][155],0); assert.notEqual(soloRender.samples[0][156],0);
    assert.equal(soloRender.samples[0].length,frames+16); // 尾部补出延迟样点
    // 6) 逐帧插值：相邻控制点之间系数均匀换位，每帧增量恒定。
    const rows=rideCoefficients([{frame:0,gains:[0,0]},{frame:10,gains:[1,-1]}],11);
    assert.equal(rows[5][0],0.5); assert.equal(rows[5][1],-0.5);
    assert.equal(rows[0][0],0); assert.equal(rows[10][1],-1);
    // 7) 规格非法时抛出明确错误。
    assert.throws(()=>solveRide(source,{...build(),maxStep:-1}),/每帧最大变化量/);
    assert.throws(()=>solveRide(source,{...build(),channels:[build().channels[0]]}),/声道数一致/);
    // 8) 交付会话：先提交一件合格成品，再用无解改稿提交时必须保留旧制品并指出冲突段与锁定点。
    const session=rideSession();
    const okCommit=session.commit(source,build({limit:0.5}),{ceiling:-1,protect:true});
    assert.equal(okCommit.committed,true);
    const kept=session.artifact;
    const badCommit=session.commit(source,build({pinMid:true,mid0:[{gains:[0.9,0.1]}],mid1:[{gains:[0.9,0.1]}]}));
    assert.equal(badCommit.committed,false);
    assert.equal(badCommit.kept,true);
    assert.equal(session.artifact,kept); // 旧制品引用未被替换
    assert.deepEqual(badCommit.conflictSegments,[{start:140,end:220,limit:0.2}]);
    assert.equal(badCommit.lockedPoints.length,2);
    // 首次就无解时没有旧制品可保留。
    const fresh=rideSession();
    const first=fresh.commit(source,build({pinMid:true,mid0:[{gains:[0.9,0.1]}],mid1:[{gains:[0.9,0.1]}]}));
    assert.equal(first.committed,false); assert.equal(first.kept,false); assert.equal(fresh.artifact,null);
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key))throw Error(`未知的操作检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
