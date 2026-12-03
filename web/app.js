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
import {mountRide} from './ride-panel.js';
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
function replace(input){
  showMatrix($('routes'),session.replace(input));
  showInput($('input-peaks'),input);
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
  setupRide(input);
  render();
}
$('upload').onchange=async e=>{const id=++load;try{const source=await sourceFromFile(e.target.files[0]);if(id===load) replace(source);}catch(error){if(id===load) $('status').textContent=error.message;}};
$('demo').onclick=()=>{++load;replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';};
$('settings').onsubmit=e=>{e.preventDefault();render();};
$('play').onclick=()=>listen(session.result.samples,session.result.rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(session.result);
let ride=null;
function setupRide(input){
  ride=mountRide({source:input.source,status:$('status'),onRendered(rendered){
    drawScope($('scope'),rendered.samples); drawMeters($('meters'),rendered);
    $('ride-listen').disabled=false; $('play').disabled=$('save').disabled=false;
  }});
}
$('ride-run').onclick=()=>ride?.run();
$('ride-strict').onclick=()=>ride?.runStrict();
$('ride-pin').onclick=()=>ride?.pinExtreme();
$('ride-listen').onclick=()=>ride?.artifact&&listen(ride.artifact.samples,ride.artifact.rate).catch(e=>$('status').textContent=e.message);
setupRide(session.input);
replace(session.input);
