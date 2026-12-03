import {listen} from './audition.js';
import {layouts} from '../audio/layouts.js';

const statusText={trusted:'可信标签',confirmed:'已确认锚点',inferred:'消去推断',missing:'标签缺失',conflict:'标签冲突',foreign:'非本布置',unknown:'待确认'};

// 按帧内实际槽位展示可信角色与疑点，并让收片员为不明槽位标记已确认角色的试听锚点。
export function showRoles(panel,pending,onChange){
  const {input,report}=pending;
  panel.replaceChildren();
  const heading=document.createElement('h2');
  heading.textContent=`来料角色核验 · ${input.label}`;
  panel.append(heading);

  const list=document.createElement('ul');
  list.className='role-slots';
  for(const record of report.slots){
    const item=document.createElement('li');
    item.dataset.status=record.status;
    const title=document.createElement('span');
    title.className='slot-title';
    title.textContent=`槽位 ${record.slot + 1} · ${record.label || '（空）'} · ${statusText[record.status]}`;
    item.append(title);
    if(record.role){
      const role=document.createElement('span');
      role.className='slot-role'; role.textContent=`指向角色 ${record.role}`; item.append(role);
    }
    if(!['trusted','confirmed','inferred'].includes(record.status)){
      item.append(buildControls(pending,record,onChange));
    }
    list.append(item);
  }
  panel.append(list);

  const note=document.createElement('p');
  note.className=report.ready?'role-ready':'role-blocked';
  if(report.ready){
    note.textContent=`所有输出所需角色（${report.required.join('、') || '无'}）均已唯一指向槽位，可以接回旧混音。`;
  }else{
    note.textContent=`仍有角色无法唯一指向槽位：${report.unresolved.join('、')}。无关空角色的次序不阻拦交付。`;
  }
  panel.append(note);

  const actions=document.createElement('div');
  actions.className='role-actions';
  const apply=document.createElement('button');
  apply.type='button'; apply.textContent='接回旧混音并替换'; apply.disabled=!report.ready;
  apply.onclick=()=>onChange('apply');
  const discard=document.createElement('button');
  discard.type='button'; discard.textContent='放弃来料';
  discard.onclick=()=>onChange('discard');
  actions.append(apply,discard);
  panel.append(actions);
}

function buildControls(pending,record,onChange){
  const {input,report}=pending;
  const wrap=document.createElement('span');
  wrap.className='slot-controls';

  const select=document.createElement('select');
  select.setAttribute('aria-label',`槽位 ${record.slot + 1} 确认角色`);
  const empty=document.createElement('option'); empty.value=''; empty.textContent='选择角色…'; select.append(empty);
  for(const role of layouts[report.layout]){
    const option=document.createElement('option'); option.value=role; option.textContent=role; select.append(option);
  }

  const frame=document.createElement('input');
  frame.type='number'; frame.min=0; frame.max=input.source.frames-1; frame.value=Math.floor(input.source.frames/2);
  frame.setAttribute('aria-label',`槽位 ${record.slot + 1} 试听锚点帧`);

  const anchor=document.createElement('button');
  anchor.type='button'; anchor.textContent='试听锚点';
  anchor.onclick=()=>{
    const role=select.value;
    const ref=findAnchor(report,role);
    if(!ref){ onChange('error',new Error('请先选择一个有可信标签、已确认或同标签冲突槽位的角色作为锚点。')); return; }
    auditionAt(input.source,ref.slot,frame.valueAsNumber);
  };

  const candidate=document.createElement('button');
  candidate.type='button'; candidate.textContent='试听本槽';
  candidate.onclick=()=>auditionAt(input.source,record.slot,frame.valueAsNumber);

  const confirm=document.createElement('button');
  confirm.type='button'; confirm.textContent='标记确认';
  confirm.onclick=()=>{
    const role=select.value;
    if(!role){ onChange('error',new Error('请选择要确认的角色。')); return; }
    const ref=findAnchor(report,role);
    if(!ref){ onChange('error',new Error('锚点角色尚无已确认或同标签的参考槽位。')); return; }
    onChange('confirm',{slot:record.slot,role,frame:frame.valueAsNumber,anchorSlot:ref.slot});
  };

  wrap.append(select,frame,anchor,candidate,confirm);
  return wrap;
}

// 锚点参考槽位：已固定的可信/确认槽位，或标签与角色一致的冲突槽位（与 roles.js 裁决规则同步）。
function findAnchor(report,role){
  return report.slots.find(slot=>
    (slot.status==='trusted'||slot.status==='confirmed') && slot.role===role) ||
    report.slots.find(slot=>slot.status==='conflict' && slot.label===role);
}

// 试听锚点：从指定源帧开始播放该槽位，便于收片员比对同一角色内容。
function auditionAt(source,slot,frame){
  const start=Number.isInteger(frame)&&frame>=0?frame:0;
  const clip=source.samples[slot].slice(start,Math.min(source.frames,start+Math.floor(source.rate/2)));
  listen([clip],source.rate).catch(()=>{});
}
