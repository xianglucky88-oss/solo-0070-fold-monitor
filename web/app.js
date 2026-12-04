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
import {createDiagnosticPanel} from './diagnostic-panel.js';
const $=id=>document.getElementById(id);
const example=()=>({source:demoSource(),layout:'surround',label:'六声道合成样音'});
const session=monitorSession(example());
const diagnostics=createDiagnosticPanel({
  channelSelect:$('diag-channel'),startInput:$('diag-start'),endInput:$('diag-end'),
  analyzeButton:$('diag-analyze'),fullButton:$('diag-full'),statusNode:$('diag-status'),
  canvas:$('diag-scope'),listNode:$('diag-segments'),badge:$('diag-revision'),
});
let load=0;
function render(){
  stop();
  try{
    const result=session.render({routes:readMatrix($('routes')),mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked});
    drawScope($('scope'),result.samples); drawMeters($('meters'),result);
    $('status').textContent='已生成监听结果'; $('play').disabled=$('save').disabled=false;
    diagnostics.sync(session);
  }catch(e){$('status').textContent=e.message; $('play').disabled=$('save').disabled=true;
    diagnostics.invalidate(`配方无效或未通过校验：${e.message}；旧诊断已作废。`);}
}
function replace(input){
  showMatrix($('routes'),session.replace(input));
  showInput($('input-peaks'),input);
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
  render();
}
$('upload').onchange=async e=>{const id=++load;try{const source=await sourceFromFile(e.target.files[0]);if(id===load) replace(source);}catch(error){if(id===load) $('status').textContent=error.message;}};
$('demo').onclick=()=>{++load;replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';
  diagnostics.invalidate('配方已修改：当前诊断对应上一次生成的配方，旧诊断已明确作废；请点击「生成监听结果」重新分析。');};
$('settings').onsubmit=e=>{e.preventDefault();render();};
$('play').onclick=()=>listen(session.result.samples,session.result.rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(session.result);
replace(session.input);
