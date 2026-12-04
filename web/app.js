import {demoSource} from '../audio/demo.js';
import {layoutTitles} from '../audio/layouts.js';
import {db} from '../audio/meter.js';
import {sourceFromFile, formatMiB} from './source.js';
import {showInput, showStreamInput, showSourcePeaks} from './input-summary.js';
import {showMatrix} from './matrix-grid.js';
import {readMatrix} from './read-matrix.js';
import {drawMeters} from './meter-panel.js';
import {drawScope, drawEnvelope} from './scope.js';
import {listen,stop} from './audition.js';
import {downloadMix} from './download.js';
import {monitorSession} from './session.js';
import {measureDelivery, encodeDelivery} from '../audio/stream-render.js';
import {renderAuditionClip} from '../audio/clip.js';
import {DeliveryLedger} from '../audio/delivery-ledger.js';
import {failureReason} from '../audio/delivery-errors.js';
import {pickDeliveryFile, fileSink, wrapSaveError} from './write-entry.js';
import {renderHistory} from './history.js';

const $=id=>document.getElementById(id);
const level=n=>Number.isFinite(n)?`${n.toFixed(1)} dB`:'−∞ dB';

const example=()=>({kind:'memory',source:demoSource(),layout:'surround',label:'六声道合成样音'});
const session=monitorSession(example());
const ledger=new DeliveryLedger();

let loadSeq=0;          // 导入文件的竞态序号
let runToken=0;        // 切换源/重新开始时使旧异步流程的 UI 失效
let analysis=null;     // 长节目：{recipe, info, summary}
let activeJob=null;     // {controller, kind, token}
let lastProgressPaint=0;

function setStatus(text,failed=false){
  const node=$('status');
  node.textContent=text;
  node.classList.toggle('status-failed',!!failed);
}
function clearFailure(){ $('failure-banner').hidden=true; $('failure-text').textContent=''; }
function showFailure(reason){
  const clean=String(reason||'未知错误').replace(/[。.\s]+$/,'');
  $('failure-text').textContent=`本次成品交付失败：${clean}。之前完成的交付仍可在下方记录中使用，可按当前配方重新开始。`;
  $('failure-banner').hidden=false;
}
function showProgress(){ $('progress-wrap').hidden=false; $('progress').value=0; }
function hideProgress(){ $('progress-wrap').hidden=true; }
function paintProgress(p){
  const now=performance.now();
  const fraction=p.fraction??0;
  if(fraction<1 && now-lastProgressPaint<90) return;
  lastProgressPaint=now;
  $('progress').value=fraction;
  const phase=p.phase==='measure'?'整篇测量':'分段编码写入';
  $('progress-text').textContent=`${phase} ${(fraction*100).toFixed(1)}% · ${p.done}/${p.total} 帧`;
}
function refreshActions(){
  const busy=!!activeJob;
  if(session.input?.kind==='stream'){
    $('play').disabled=busy||!analysis;
    $('save').disabled=busy||!analysis;
  }else{
    $('play').disabled=busy||!session.result;
    $('save').disabled=busy||!session.result;
  }
  $('cancel-job').disabled=!busy;
  const submit=$('settings').querySelector('button[type=submit]');
  if(submit) submit.disabled=busy;
}
function readRecipe(){
  return {routes:readMatrix($('routes')),mode:$('mode').value,
    ceiling:$('ceiling').valueAsNumber,protect:$('protect').checked,layout:session.input.layout};
}

// ---- 小文件：原整文件路径 -------------------------------------------------
function renderMemory(recipe){
  stop();
  const result=session.render(recipe);
  drawScope($('scope'),result.samples);
  drawMeters($('meters'),result);
  analysis=null;
  setStatus('已生成监听结果（整文件）');
  clearFailure();
  refreshActions();
}

// ---- 长节目：第一遍整篇测量（含全篇唯一增益） ------------------------------
async function analyzeLong(recipe,token){
  stop();
  clearFailure();
  const controller=new AbortController();
  const job={controller,kind:'analyze',token};
  activeJob=job; showProgress();
  $('progress-text').textContent='第一遍测量：整篇峰值、均方根与折叠兼容…';
  refreshActions();
  try{
    const summary=await measureDelivery(session.input.byteSource,recipe,session.input.info,{
      blockFrames:4096,envelopeBins:$('scope').width,signal:controller.signal,
      onProgress:p=>paintProgress(p),
    });
    if(token!==runToken) return;
    analysis={recipe,info:session.input.info,summary};
    drawEnvelope($('scope'),summary.envelopes,summary.gain);
    drawMeters($('meters'),summary);
    showSourcePeaks($('input-peaks'),summary.sourcePeaks,session.input.layout);
    renderHistory($('delivery-history'),ledger);
    hideProgress();
    setStatus(`整篇分析完成：${summary.frames} 输出帧；保护后峰值 ${level(db(summary.postPeak))} · 均方根 ${level(db(summary.postRms))}。可试听短片段或保存完整 WAV。`);
  }catch(error){
    if(token===runToken){
      hideProgress();
      const reason=failureReason(error);
      showFailure(reason);
      setStatus(`生成监听结果失败：${reason}`,true);
    }
  }finally{
    if(activeJob===job) activeJob=null;
    if(token===runToken) refreshActions();
  }
}

async function render(){
  const token=++runToken;
  stop();
  clearFailure();
  const recipe=readRecipe();
  try{
    if(session.input?.kind==='stream') await analyzeLong(recipe,token);
    else renderMemory(recipe);
  }catch(error){
    if(token===runToken){
      setStatus(error.message,true);
      showFailure(failureReason(error));
      refreshActions();
    }
  }
}

// ---- 长节目：保存（本地写入入口 + 第二遍流式编码） ------------------------
async function saveLong(){
  if(!analysis){ setStatus('请先点击「生成监听结果」完成整篇分析。',true); return; }
  const token=runToken; // 保存期间不允许切换源使 token 失效；切换源会主动 abort
  const recipe=analysis.recipe;
  clearFailure();

  let picked;
  try{
    picked=await pickDeliveryFile(session.input,recipe);
  }catch(error){
    const attempt=ledger.start(recipe,{phase:'pick'});
    ledger.fail(attempt,error);
    renderHistory($('delivery-history'),ledger);
    const reason=failureReason(error);
    showFailure(reason);
    setStatus(`本次成品交付失败：${reason}`,true);
    return;
  }

  const controller=new AbortController();
  const attempt=ledger.start(recipe,{name:picked.name});
  const job={controller,kind:'encode',token};
  activeJob=job; showProgress();
  $('progress-text').textContent='正在分段渲染并写入交付文件…';
  $('progress').value=0;
  refreshActions();
  const sink=fileSink(picked.writable);

  try{
    const encoded=await encodeDelivery(session.input.byteSource,recipe,analysis.info,analysis.summary,sink,{
      signal:controller.signal,
      onProgress:p=>paintProgress(p),
    });
    await sink.close();
    if(token!==runToken) return;
    const entry=ledger.complete(attempt,{
      name:picked.name,handle:picked.handle,
      profile:recipe.mode,rate:analysis.info.rate,
      frames:encoded.frames,gain:encoded.gain,meters:encoded.meters,bytes:encoded.bytesWritten,
    });
    renderHistory($('delivery-history'),ledger);
    drawMeters($('meters'),{...analysis.summary,meters:encoded.meters});
    hideProgress();
    const peak=Math.max(...encoded.meters.map(m=>m.peak));
    const rms=Math.sqrt(encoded.meters.reduce((s,m)=>s+m.rms*m.rms,0)/encoded.meters.length);
    setStatus(`交付完成：${entry.name} · ${entry.frames} 帧 · 保护后峰值 ${level(db(peak))} · 均方根 ${level(db(rms))}；已加入下方交付记录。`);
    clearFailure();
  }catch(error){
    try{ await sink.abort(); }catch{ /* 忽略中止写入的二次错误 */ }
    const cancelled=error?.code==='DELIVERY_CANCELLED';
    if(cancelled) ledger.cancel(attempt,error);
    else if(error?.code==='WAV_TRUNCATED') ledger.fail(attempt,error);
    else ledger.fail(attempt,wrapSaveError(error));
    renderHistory($('delivery-history'),ledger);
    if(token===runToken){
      hideProgress();
      const reason=failureReason(error);
      showFailure(reason);
      setStatus(`本次成品交付失败：${reason}。之前完成的交付仍可用，可用当前配方重新开始。`,true);
    }
  }finally{
    if(activeJob===job) activeJob=null;
    if(token===runToken) refreshActions();
  }
}

// ---- 源切换 ---------------------------------------------------------------
function replaceInput(input){
  runToken++; // 使任何旧流程的 UI 回写失效
  if(activeJob){ try{ activeJob.controller.abort(); }catch{} activeJob=null; }
  analysis=null;
  hideProgress(); clearFailure(); stop();
  showMatrix($('routes'),session.replace(input));
  const rate=input.info?input.info.rate:input.source.rate;
  const sizeNote=input.kind==='stream'?` · ${formatMiB(input.file.size)} · 分段流式` : '';
  $('source').textContent=`${input.label} · ${layoutTitles[input.layout]} · ${rate} Hz${sizeNote}`;
  if(input.kind==='stream') showStreamInput($('input-peaks'),input);
  else showInput($('input-peaks'),input);
  render();
}

$('upload').onchange=async e=>{
  const id=++loadSeq;
  const file=e.target.files&&e.target.files[0];
  e.target.value='';
  if(!file) return;
  try{
    const input=await sourceFromFile(file);
    if(id!==loadSeq) return;
    replaceInput(input);
  }catch(error){
    if(id===loadSeq) setStatus(error.message,true);
  }
};
$('demo').onclick=()=>{ ++loadSeq; replaceInput(example()); };

$('settings').oninput=()=>{
  stop();
  analysis=null;
  clearFailure();
  refreshActions();
  $('status').textContent='设置已修改，生成监听结果后可试听或交付。';
  $('status').classList.remove('status-failed');
};
$('settings').onsubmit=e=>{ e.preventDefault(); render(); };

$('play').onclick=async()=>{
  try{
    if(session.input?.kind==='stream'){
      if(!analysis) throw Error('请先点击「生成监听结果」完成整篇分析。');
      const clip=await renderAuditionClip(session.input.byteSource,analysis.recipe,analysis.info,{
        gain:analysis.summary.gain,peakFrame:analysis.summary.peakFrame,
      });
      await listen(clip.channels,clip.rate);
    }else{
      if(!session.result) throw Error('请先生成监听结果。');
      await listen(session.result.samples,session.result.rate);
    }
  }catch(e){ setStatus(e.message,true); }
};
$('stop').onclick=stop;
$('save').onclick=()=>{
  if(session.input?.kind==='stream') saveLong().catch(error=>setStatus(failureReason(error),true));
  else if(session.result) downloadMix(session.result);
  else setStatus('请先生成监听结果。',true);
};
$('cancel-job').onclick=()=>{
  if(activeJob){ activeJob.controller.abort(); $('cancel-job').disabled=true; $('progress-text').textContent='正在取消…'; }
};
$('retry-job').onclick=()=>{
  clearFailure();
  if(session.input?.kind==='stream' && analysis) saveLong().catch(error=>setStatus(failureReason(error),true));
  else render();
};

renderHistory($('delivery-history'),ledger);
replaceInput(session.input);
