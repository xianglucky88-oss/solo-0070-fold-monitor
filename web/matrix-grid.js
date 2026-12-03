export function showMatrix(table,routes){
  table.replaceChildren(...routes.map(route=>{
    const tr=document.createElement('tr'); tr.dataset.channel=route.channel;
    const th=document.createElement('th'); th.scope='row'; th.textContent=route.channel; tr.append(th);
    for(const [field,val,min,max,step] of [['left',route.gains[0],-2,2,.001],['right',route.gains[1],-2,2,.001],['delay',route.delay,0,100,.1],['muted',route.muted]]){
      const td=document.createElement('td'), input=document.createElement('input');
      input.name=field; input.setAttribute('aria-label',`${route.channel} ${ {left:'左系数',right:'右系数',delay:'延迟',muted:'静音'}[field]}`);
      if(field==='muted'){input.type='checkbox';input.checked=val;}
      else {input.type='number';input.min=min;input.max=max;input.step='any';input.value=val;input.dataset.increment=step;}
      td.append(input);tr.append(td);
    }
    const td=document.createElement('td');
    td.name='filter'; td.textContent=route.filter?route.filter.name||'（未命名滤波）':'—';
    tr.append(td);
    return tr;
  }));
}
