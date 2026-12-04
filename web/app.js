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
import {rescueFiles} from './rescue-input.js';
import {rescueSession} from './rescue-session.js';
import {showRescueReport,showRescueFailure,rescueSummary} from './rescue-panel.js';
const $=id=>document.getElementById(id);
const example=()=>({source:demoSource(),layout:'surround',label:'六声道合成样音'});
const session=monitorSession(example());
const rescue=rescueSession();
let load=0;
function render(){
  stop();
  try{
    const result=session.render({routes:readMatrix($('routes')),mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked});
    drawScope($('scope'),result.samples); drawMeters($('meters'),result);
    $('status').textContent='已生成监听结果'; $('play').disabled=$('save').disabled=false;
  }catch(e){$('status').textContent=e.message; $('play').disabled=$('save').disabled=true;}
}
function renderRescue(){
  stop();
  try{
    const result=rescue.render({routes:readMatrix($('routes')),mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked});
    drawScope($('scope'),result.samples); drawMeters($('meters'),result);
    $('status').textContent=`整批抢救结果已生成（共同确认前缀 ${result.confirmedFrames} 帧）`;
    $('play').disabled=$('save').disabled=false;
  }catch(e){$('status').textContent=e.message; $('play').disabled=$('save').disabled=true;}
}
function replace(input){
  rescue.batch=null; rescue.result=null;
  showMatrix($('routes'),session.replace(input));
  showInput($('input-peaks'),input);
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
  render();
}
function useRescue(batch){
  showMatrix($('routes'),rescue.accept(batch));
  const input={source:batch.source,layout:batch.layout,label:batch.label};
  showInput($('input-peaks'),input);
  $('source').textContent=rescueSummary(batch);
  renderRescue();
}
$('upload').onchange=async e=>{const id=++load;try{const source=await sourceFromFile(e.target.files[0]);if(id===load) replace(source);}catch(error){if(id===load) $('status').textContent=error.message;}};
$('demo').onclick=()=>{++load;replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';};
$('settings').onsubmit=e=>{e.preventDefault();rescue.batch?renderRescue():render();};
$('play').onclick=()=>listen((rescue.result??session.result).samples,(rescue.result??session.result).rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(rescue.result??session.result);
$('rescue-run').onclick=async()=>{
  const files=$('rescue-files').files;
  if(!files.length){$('rescue-report').textContent='请先选择同批停电录音。';return;}
  const profiles=[...$('rescue-profiles').querySelectorAll('input:checked')].map(i=>i.value);
  let manifest={};
  if($('rescue-manifest').files.length){
    try{manifest=JSON.parse(await $('rescue-manifest').files[0].text());}
    catch(e){$('rescue-report').textContent=`场记清单不是合法 JSON：${e.message}`;return;}
  }
  try{
    const batch=await rescueFiles(files,manifest,profiles);
    if(!batch.ok){showRescueFailure($('rescue-report'),batch);return;}
    showRescueReport($('rescue-report'),batch);
    useRescue(batch);
  }catch(e){$('rescue-report').textContent=e.message;}
};
replace(session.input);
