import {preset} from '../audio/presets.js';
import {renderMix} from '../audio/render.js';
import {resolution,remapSource} from '../audio/roles.js';

// 旧混音按角色保存配方；来料通过角色裁决后按规范槽位接回，矩阵系数/静音/延迟原样保留。
export function monitorSession(initial){
  return {
    input:initial, result:null, pending:null, recipe:preset(initial.layout),
    // 无角色音块的旧 WAV：按原位置直接打开，沿用原有替换行为。
    replace(input){
      this.input=input; this.result=null; this.pending=null;
      this.recipe=preset(input.layout);
      return this.recipe;
    },
    // 带角色标签的来料：先按帧内槽位列出可信角色与疑点，不改动当前在播混音。
    inspect(input){
      const report=resolution(input.layout,input.labels,[],this.recipe);
      this.pending={input,confirmations:[],report};
      return report;
    },
    // 收片员为不明槽位补一处指向已确认角色源帧的试听锚点。
    confirm(confirmation){
      if(!this.pending) throw Error('没有待核验的来料。');
      const {input}=this.pending;
      const confirmations=[...this.pending.confirmations,confirmation];
      const report=resolution(input.layout,input.labels,confirmations,this.recipe);
      this.pending={input,confirmations,report};
      return report;
    },
    clearConfirmations(){
      if(!this.pending) return null;
      const {input}=this.pending;
      const report=resolution(input.layout,input.labels,[],this.recipe);
      this.pending={input,confirmations:[],report};
      return report;
    },
    // 只有所有输出会用到的角色都能唯一指向槽位且无冲突时，才启用替换。
    applyPending(){
      if(!this.pending) throw Error('没有待核验的来料。');
      const {input,report}=this.pending;
      if(!report.ready) throw Error('仍有输出所需角色存在歧义，确认后才能接回旧混音。');
      this.input={source:remapSource(input.source,report),layout:input.layout,label:input.label};
      this.pending=null; this.result=null;
      return this.recipe;
    },
    discardPending(){ this.pending=null; },
    render(values){
      this.recipe={...values,layout:this.input.layout};
      this.result=renderMix(this.input.source,this.recipe);
      return this.result;
    }
  };
}
