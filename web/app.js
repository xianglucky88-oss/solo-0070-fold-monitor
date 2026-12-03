import {demoSource} from '../audio/demo.js';
import {layoutTitles} from '../audio/layouts.js';
import {sourceFromFile} from './source.js';
import {showMatrix} from './matrix-grid.js';
import {readMatrix} from './read-matrix.js';
import {drawMeters} from './meter-panel.js';
import {drawScope} from './scope.js';
import {listen,stop} from './audition.js';
import {downloadMix,downloadBackup} from './download.js';
import {monitorSession} from './session.js';
import {showInput} from './input-summary.js';
import {defaultPlan} from '../audio/plan.js';
import {verifyProgram} from '../audio/verify.js';
import {solveRecipe} from '../audio/solve.js';
import {signBackup,restoreBackup} from '../audio/backup.js';
import {showSegments,readSegments,showVerification,showLines,fillAudition,planText} from './verify-panel.js';
const $=id=>document.getElementById(id);
const example=()=>({source:demoSource(),layout:'surround',label:'六声道合成样音'});
const session=monitorSession(example());
let load=0, filters=[], plan=defaultPlan('surround'), pending=null, acceptedBackup=null;
function currentRecipe(){
  const routes=readMatrix($('routes')).map((route,i)=>({...route,filter:filters[i]??null}));
  return {layout:session.input.layout,routes,mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked};
}
function syncPlan(){
  const rest=JSON.parse($('plan').value);
  plan={...rest,segments:readSegments($('segments'))};
  return plan;
}
function verify(){
  try{
    const verification=verifyProgram(session.result,plan);
    showVerification($('verify-result'),verification);
    fillAudition($('aud-segment'),plan.segments);
  }catch(e){showLines($('verify-result'),[e.message]);}
}
function render(){
  stop();
  try{
    syncPlan();
    const result=session.render(currentRecipe(),plan.dialogue);
    drawScope($('scope'),result.samples); drawMeters($('meters'),result);
    $('status').textContent='已生成监听结果';
    $('play').disabled=$('save').disabled=$('backup-save').disabled=$('aud-play').disabled=false;
    verify();
  }catch(e){$('status').textContent=e.message; $('play').disabled=$('save').disabled=$('backup-save').disabled=$('aud-play').disabled=true;}
}
function applyRecipe(recipe){
  $('mode').value=recipe.mode; $('ceiling').value=recipe.ceiling; $('protect').checked=recipe.protect;
  filters=recipe.routes.map(route=>route.filter??null);
  showMatrix($('routes'),recipe.routes);
}
function replace(input){
  const routes=session.replace(input);
  filters=routes.map(()=>null);
  plan=defaultPlan(input.layout);
  $('plan').value=planText(plan);
  showSegments($('segments'),plan.segments);
  showMatrix($('routes'),routes);
  showInput($('input-peaks'),input);
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
  render();
}
$('upload').onchange=async e=>{const id=++load;try{const source=await sourceFromFile(e.target.files[0]);if(id===load) replace(source);}catch(error){if(id===load) $('status').textContent=error.message;}};
$('demo').onclick=()=>{++load;replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=$('backup-save').disabled=$('aud-play').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';};
$('settings').onsubmit=e=>{e.preventDefault();render();};
$('play').onclick=()=>listen(session.result.samples,session.result.rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(session.result);
$('add-segment').onclick=()=>{showSegments($('segments'),[...readSegments($('segments')),{start:0,end:1,dialogueMin:-20,interferenceMax:-20}]);};
$('check').onclick=()=>render();
$('solve').onclick=()=>{
  pending=null; $('apply-solve').disabled=true;
  try{
    const outcome=solveRecipe(session.input.source,currentRecipe(),syncPlan());
    if(outcome.found){
      pending=outcome;
      const lines=[`找到全篇恒定配方：系数总差 ${outcome.coefficientDiff}，滤波 ${outcome.filterCount} 路。`];
      for(const change of outcome.changes){
        const parts=[];
        if(change.from.gains.join()!==change.to.gains.join())
          parts.push(`系数 [${change.from.gains}] → [${change.to.gains}]`);
        if((change.from.filter??null)!==(change.to.filter??null))
          parts.push(change.to.filter?`加滤波 ${change.to.filter.name||'（未命名）'}`:'去掉滤波');
        lines.push(`${change.channel} 路：${parts.join('；')}`);
      }
      if(!outcome.changes.length)lines.push('无需调整，原配方即过线。');
      showLines($('solve-result'),lines);
      $('apply-solve').disabled=false;
    }else showLines($('solve-result'),outcome.conflict.lines);
  }catch(e){showLines($('solve-result'),[e.message]);}
};
$('apply-solve').onclick=()=>{if(!pending)return;applyRecipe(pending.recipe);render();};
$('aud-play').onclick=()=>{
  const result=session.result;
  if(!result)return;
  const seg=plan.segments[Number($('aud-segment').value)];
  if(!seg)return;
  const start=Math.round(seg.start*result.rate), end=Math.round(seg.end*result.rate);
  const type=document.querySelector('[name=aud-type]:checked').value;
  const channels=type==='product'?result.samples:type==='dialogue'?[result.dialogue]:[result.interference];
  listen(channels.map(ch=>ch.subarray(start,end)),result.rate).catch(e=>$('status').textContent=e.message);
};
$('backup-save').onclick=()=>{
  try{
    acceptedBackup=signBackup(currentRecipe(),session.input.source,session.result);
    downloadBackup(acceptedBackup);
    $('backup-status').textContent='备用配方已签认并随 WAV 一并交付。';
  }catch(e){$('backup-status').textContent=e.message;}
};
$('backup-load').onchange=async e=>{
  try{
    const text=await e.target.files[0].text();
    const {recipe}=restoreBackup(text,session.input.source);
    applyRecipe(recipe); render();
    $('backup-status').textContent='备用配方签认通过，样点与峰值重出一致。';
  }catch(error){
    $('backup-status').textContent=`${error.message} 已保留上次的备用版。`;
  }finally{e.target.value='';}
};
replace(session.input);
