import {demoSource} from '../audio/demo.js';
import {encodeWav} from '../audio/encode.js';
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
import {initDeliveryPanel,registerDeliveryIssuer} from './delivery-panel.js';
const $=id=>document.getElementById(id);
const example=()=>{const source=demoSource();return {source,layout:'surround',label:'六声道合成样音',bytes:encodeWav(source.samples,source.rate)};};
const session=monitorSession(example());
registerDeliveryIssuer(()=>({
  sourceBytes:session.input.bytes ?? encodeWav(session.input.source.samples,session.input.source.rate),
  recipe:{routes:readMatrix($('routes')),mode:$('mode').value,ceiling:$('ceiling').valueAsNumber,
    protect:$('protect').checked,layout:session.input.layout},
}));
initDeliveryPanel();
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
  render();
}
$('upload').onchange=async e=>{const id=++load;try{const source=await sourceFromFile(e.target.files[0]);if(id===load) replace(source);}catch(error){if(id===load) $('status').textContent=error.message;}};
$('demo').onclick=()=>{++load;replace(example());};
$('settings').oninput=()=>{$('play').disabled=$('save').disabled=true;stop();$('status').textContent='设置已修改，生成监听结果后可交付。';};
$('settings').onsubmit=e=>{e.preventDefault();render();};
$('play').onclick=()=>listen(session.result.samples,session.result.rate).catch(e=>$('status').textContent=e.message);
$('stop').onclick=stop;
$('save').onclick=()=>downloadMix(session.result);
replace(session.input);
