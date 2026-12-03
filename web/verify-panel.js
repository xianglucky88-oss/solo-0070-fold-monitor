import {db} from '../audio/meter.js';
const level=value=>value===null?'不限':`${value} dB`;
const shown=value=>Number.isFinite(value)?`${value.toFixed(1)} dB`:'−∞ dB';
const field=(name,value,step)=>{
  const input=document.createElement('input');
  input.type='number'; input.name=name; input.step=step??'any'; input.value=value;
  return input;
};
export function showSegments(table,segments){
  table.replaceChildren(...segments.map(seg=>{
    const tr=document.createElement('tr');
    for(const [name,value] of [['start',seg.start],['end',seg.end],
        ['dmin',seg.dialogueMin??''],['imax',seg.interferenceMax??'']]){
      const td=document.createElement('td');
      td.append(field(name,value,name==='start'||name==='end'?0.1:'any'));
      tr.append(td);
    }
    const td=document.createElement('td'), button=document.createElement('button');
    button.type='button'; button.textContent='删除';
    button.onclick=()=>tr.remove();
    td.append(button); tr.append(td);
    return tr;
  }));
}
const number=(row,name)=>{
  const value=row.querySelector(`[name=${name}]`).valueAsNumber;
  return Number.isFinite(value)?value:null;
};
export function readSegments(table){
  return [...table.rows].map(row=>({
    start:number(row,'start'),end:number(row,'end'),
    dialogueMin:number(row,'dmin'),interferenceMax:number(row,'imax')}));
}
export function showVerification(panel,verification){
  const rows=verification.segments.map(seg=>
    `段 ${seg.index+1}（${seg.start}–${seg.end} 秒）对白 ${shown(seg.dialogueDb)} · 干扰 ${shown(seg.interferenceDb)} → ${seg.pass?'过线':'未过线'}`);
  rows.unshift(`保护增益 ${shown(db(verification.gain))} · ${verification.pass?'全部核验段过线':'存在未过线核验段'}`);
  panel.replaceChildren(...rows.map(text=>Object.assign(document.createElement('li'),{textContent:text})));
}
export function showLines(panel,lines){
  panel.replaceChildren(...lines.map(text=>Object.assign(document.createElement('li'),{textContent:text})));
}
export function fillAudition(select,segments){
  select.replaceChildren(...segments.map((seg,i)=>
    Object.assign(document.createElement('option'),{value:i,textContent:`段 ${i+1}（${seg.start}–${seg.end} 秒）`})));
  select.disabled=!segments.length;
}
export function planText(plan){
  const {dialogue,locked,adjust,steps,filters}=plan;
  return JSON.stringify({dialogue,locked,adjust,steps,filters},null,2);
}
