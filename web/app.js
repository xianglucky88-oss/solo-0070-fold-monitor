import {demoSource} from '../audio/demo.js';
import {layoutTitles} from '../audio/layouts.js';
import {sourceFromFile} from './source.js';
import {showMatrix} from './matrix-grid.js';
import {readMatrix} from './read-matrix.js';
import {drawMeters} from './meter-panel.js';
import {drawScope} from './scope.js';
import {listen,stop} from './audition.js';
import {downloadMix} from './download.js';
import {monitorSession} from './session.js';
import {showInput} from './input-summary.js';
import {showRoles} from './role-panel.js';
const $=id=>document.getElementById(id);
const example=()=>({source:demoSource(),layout:'surround',label:'六声道合成样音'});
const session=monitorSession(example());
let load=0;
function render(){
  stop();
  try{
    const result=session.render({routes:readMatrix($('routes')),mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked});
    drawScope($('scope'),result.samples); drawMeters($('meters'),result);
    $('status').textContent='已生成监听结果'; $('play').disabled=$('save').disabled=false;
  }catch(e){$('status').textContent=e.message; $('play').disabled=$('save').disabled=true;}
}
function showSource(input){
  showInput($('input-peaks'),input);
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
}
function replace(input){
  showMatrix($('routes'),session.replace(input));
  showSource(input); hideRoles(); render();
}
function hideRoles(){ const panel=$('role-panel'); panel.hidden=true; panel.replaceChildren(); }
function refreshRoles(){
  showRoles($('role-panel'),session.pending,handleRoleAction);
  $('role-panel').hidden=false;
}
function handleRoleAction(action,payload){
  try{
    if(action==='confirm'){ session.confirm(payload); refreshRoles(); $('status').textContent='已记录确认锚点，已重新核验角色槽位。'; }
    else if(action==='error') throw payload;
    else if(action==='apply'){
      const routes=session.applyPending();
      showMatrix($('routes'),routes); showSource(session.input); hideRoles(); render();
      $('status').textContent='来料已按角色接回旧混音，矩阵系数、静音、延迟和源时轴保持不变。';
    }else if(action==='discard'){ session.discardPending(); hideRoles(); $('status').textContent='已放弃来料，原源与配方继续可用。'; }
  }catch(e){ $('status').textContent=e.message; }
}
$('upload').onchange=async e=>{
  const id=++load;
  try{
    const input=await sourceFromFile(e.target.files[0]);
    if(id!==load) return;
    stop();
    if(input.labels){
      const report=session.inspect(input);
      refreshRoles();
      $('status').textContent=report.ready?'来料角色无歧义，可直接接回旧混音。':'来料存在不明槽位，请在核验面板确认试听锚点。';
    }else{
      replace(input);
    }
  }catch(error){ if(id===load) $('status').textContent=error.message; }
  finally{ e.target.value=''; }
};
$('demo').onclick=()=>{++load;stop();session.discardPending();replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';};
$('settings').onsubmit=e=>{e.preventDefault();render();};
$('play').onclick=()=>listen(session.result.samples,session.result.rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(session.result);
replace(session.input);
