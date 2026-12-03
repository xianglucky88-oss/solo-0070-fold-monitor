import assert from 'node:assert/strict';
import {encodeWav} from '../audio/encode.js';
import {decodeWav} from '../audio/decode.js';
import {preset} from '../audio/presets.js';
import {demoSource} from '../audio/demo.js';
import {renderMix} from '../audio/render.js';
import {resolution,remapSource,slotReports} from '../audio/roles.js';
import {sourceStats} from '../audio/source-stats.js';
import {envelope} from '../audio/envelope.js';

// 六轨例：第二家把中心(C)与低频(LFE)交换了槽位，且两条环绕在核验帧内容相同。
// 标签缺失 + 相互冲突，单独看无法唯一落位；补一个有效确认即可消去全部歧义。
function swappedDelivery(){
  const base=demoSource(); // 规范顺序 L R C LFE Ls Rs
  const order=[0,1,3,2,4,5]; // 帧内实际槽位：L R LFE C Ls Rs
  const samples=order.map(index=>base.samples[index]);
  // Ls/Rs 在核验帧内容相同，无法靠内容区分，只能靠标签/确认。
  const frame=Math.floor(base.frames/2);
  samples[4][frame]=samples[5][frame];
  // 冲突写法：两个槽位都标 C，且没有任何槽位标 LFE。
  const labels=['L','R','C','C','Ls','Rs'];
  return {source:{rate:base.rate,frames:base.frames,samples},labels,frame};
}

const routes=preset('surround');
// 完整接回场景：让 LFE 也参与输出，验证六个角色都能唯一指向各自槽位。
const fullRoutes=preset('surround');
fullRoutes[3].gains=[0.5,0.5];
const scenarios={
  // 角色音块往返：无角色旧 WAV 没有 labels；带角色 WAV 按槽位读回，空槽保留。
  labels(){
    const legacy=decodeWav(encodeWav(demoSource().samples,demoSource().rate));
    assert.equal(legacy.labels,null);
    const {source,labels}=swappedDelivery();
    const decoded=decodeWav(encodeWav(source.samples,source.rate,labels));
    assert.deepEqual(decoded.labels,labels);
    const sparse=decodeWav(encodeWav(source.samples,source.rate,['L','R','','','Ls','Rs']));
    assert.deepEqual(sparse.labels,['L','R','','','Ls','Rs']);
    assert.throws(()=>decodeWav(encodeWav(source.samples,source.rate,['L','R'])));
  },
  // 初始疑点：C 标签冲突无法唯一落位；LFE 默认系数为零不参与输出，故只需 C 唯一即可替换。
  blocked(){
    const {source,labels}=swappedDelivery();
    const report=resolution('surround',labels,[],routes);
    assert.equal(report.ready,false);
    assert.deepEqual(report.unresolved,['C']);
    const statuses=Object.fromEntries(report.slots.map(slot=>[slot.slot,slot.status]));
    assert.equal(statuses[2],'conflict'); assert.equal(statuses[3],'conflict');
    assert.equal(report.roleToSlot.has('C'),false);
    assert.throws(()=>remapSource(source,report));
  },
  // 一个有效确认（槽位 3 确认为 C，锚点指向同标 C 的冲突槽位 2）消除全部歧义。
  confirm(){
    const {source,labels,frame}=swappedDelivery();
    const first=resolution('surround',labels,[],fullRoutes);
    assert.equal(first.ready,false);
    const report=resolution('surround',labels,[{slot:3,role:'C',frame,anchorSlot:2}],fullRoutes);
    assert.equal(report.ready,true);
    assert.equal(report.roleToSlot.get('C'),3);
    assert.equal(report.roleToSlot.get('LFE'),2);
    assert.equal(report.slots[3].status,'confirmed');
    // 与可信标签或已确认锚点冲突的确认必须被拒绝。
    const bad=slotReports('surround',labels,[
      {slot:3,role:'C',frame,anchorSlot:2},
      {slot:1,role:'C',frame,anchorSlot:3},
      {slot:4,role:'R',frame,anchorSlot:1},
    ]);
    assert.equal(bad.confirmations[1].valid,false);
    assert.equal(bad.confirmations[2].valid,false);
    assert.equal(bad.roleToSlot.get('R'),1);
  },
  // 接回旧混音：按角色重排后逐轨峰图、试听缓冲与下载编码与规范源完全一致，
  // 同一角色的矩阵系数、静音、延迟和源时轴保持不变。
  replace(){
    const canonical=demoSource();
    const {source,labels,frame}=swappedDelivery();
    const report=resolution('surround',labels,[{slot:3,role:'C',frame,anchorSlot:2}],fullRoutes);
    const restored=remapSource(source,report);
    assert.equal(restored.frames,canonical.frames);
    // 重排只交换引用，不复制样点：源时轴逐帧保持，C 规范槽位指向来料的实际 C 槽位。
    assert.equal(restored.samples[2],source.samples[3]);
    assert.equal(restored.samples[3],source.samples[2]);
    for(const slot of restored.samples.keys()){
      const a=envelope(restored.samples[slot],128), b=envelope(canonical.samples[slot],128);
      assert.deepEqual(a,b);
    }
    const before=renderMix(canonical,{mode:'stereo',layout:'surround',routes:fullRoutes,ceiling:-1,protect:true});
    const after=renderMix(restored,{mode:'stereo',layout:'surround',routes:fullRoutes,ceiling:-1,protect:true});
    // 同一角色的系数/静音/延迟不变，仅浮点求和次序可能产生末位误差，逐样本容差核对。
    assert.equal(after.samples.length,before.samples.length);
    for(const ch of after.samples.keys()){
      assert.equal(after.samples[ch].length,before.samples[ch].length);
      for(let i=0;i<after.samples[ch].length;i++)
        assert.ok(Math.abs(after.samples[ch][i]-before.samples[ch][i])<1e-12);
    }
    assert.deepEqual(after.meters,before.meters);
    assert.deepEqual(after.correlation,before.correlation);
    // 下载文件回读：声道/帧数一致，交换后不产生分歧。
    const file=decodeWav(encodeWav(after.samples,after.rate));
    assert.equal(file.frames,canonical.frames); assert.equal(file.samples.length,2);
    assert.deepEqual(sourceStats(restored,'surround').map(v=>v.peak),
      sourceStats(canonical,'surround').map(v=>v.peak));
  },
  // 无关空角色的多种次序不能阻拦交付：静音/零系数路由不需要唯一槽位。
  inactive(){
    const muted=preset('surround');
    muted[3].muted=true; muted[5].muted=true; // LFE、Rs 都不参与输出
    // 两个空槽对应 LFE/Rs 两种可能次序，无法唯一落位，但都不是输出所需角色。
    const labels=['L','R','C','','Ls',''];
    const report=resolution('surround',labels,[],muted);
    assert.deepEqual(report.unresolved,[]);
    assert.equal(report.ready,true);
    assert.deepEqual(report.ambiguousSlots.sort(),[3,5]);
    // 同样的标签若让 Rs 参与输出，则必须拦下，等待确认。
    const live=preset('surround'); live[3].muted=true;
    const blocked=resolution('surround',labels,[],live);
    assert.equal(blocked.ready,false);
    assert.deepEqual(blocked.unresolved,['Rs']);
  },
  // 旧无角色 WAV 仍按原位置打开；核验失败时不产生重排，原源与配方可继续用。
  legacy(){
    const decoded=decodeWav(encodeWav(demoSource().samples,demoSource().rate));
    assert.equal(decoded.labels,null);
    assert.equal(sourceStats(decoded,'surround')[2].name,'C');
    const {source,labels}=swappedDelivery();
    const report=resolution('surround',labels,[],routes);
    assert.equal(report.ready,false);
    assert.throws(()=>remapSource(source,report));
    assert.equal(source.samples.length,6); // 原源未被改动
  },
  // 确认的各种非法形式都必须被拒绝，且不能污染可信标签。
  guards(){
    const {labels,frame}=swappedDelivery();
    const rejected=slotReports('surround',labels,[
      {slot:0,role:'R',frame,anchorSlot:1},              // 覆盖可信标签
      {slot:4,role:'L',frame,anchorSlot:0},              // 占用可信角色
      {slot:4,role:'Rs',frame,anchorSlot:5},             // 角色与锚点参考不一致
      {slot:4,role:'Rs',frame:-1,anchorSlot:5},          // 锚点帧非法
      {slot:9,role:'Rs',frame,anchorSlot:5},             // 槽位越界
      {slot:4,role:'X',frame,anchorSlot:5},              // 角色不在布置内
    ]);
    assert.ok(rejected.confirmations.every(c=>c.valid===false));
    assert.equal(rejected.roleToSlot.get('L'),0);
    assert.equal(rejected.roleToSlot.get('R'),1);
    // 外来标签不占有角色；锚点必须指向已确认/可信/同标签冲突的槽位且角色一致。
    // 第一步：冲突标签槽位之间可互为锚点，确认其中一个。
    const step1=slotReports('quad',['L','R','Ls','Ls'],[
      {slot:2,role:'Ls',frame,anchorSlot:3},
    ]);
    assert.equal(step1.confirmations[0].valid,true);
    assert.equal(step1.roleToSlot.get('Ls'),2);
    // 第二步：外来标签槽位引用上一步已确认的 Ls 槽位来确认 Rs 时角色不一致，拒绝；
    // 引用同角色锚点确认 Ls 又因角色已被占用而拒绝。
    const step2=slotReports('quad',['L','R','?','Ls'],[
      {slot:2,role:'Rs',frame,anchorSlot:3},
    ]);
    assert.equal(step2.confirmations[0].valid,false);
    const step3=slotReports('quad',['L','R','?','Ls'],[
      {slot:2,role:'Ls',frame,anchorSlot:3},
    ]);
    assert.equal(step3.confirmations[0].valid,false);
  },
};
const keys=process.argv[2]?[process.argv[2]]:Object.keys(scenarios);
for(const key of keys){
  if(!Object.hasOwn(scenarios,key)) throw Error(`未知的角色检查 ${key}`);
  scenarios[key]();
  console.log(`${key} 通过`);
}
