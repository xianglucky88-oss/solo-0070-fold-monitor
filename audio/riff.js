export function tag(view,offset){
  return String.fromCharCode(...Array.from({length:4},(_,i)=>view.getUint8(offset+i)));
}
export function chunks(bytes){
  const view=new DataView(bytes);
  if(view.byteLength<12 || tag(view,0)!=='RIFF' || tag(view,8)!=='WAVE') throw Error('需要 RIFF/WAVE 文件。');
  const end=8+view.getUint32(4,true);
  if(end>view.byteLength || end<12) throw Error('WAV 文件长度无效。');
  const result=new Map();
  let pos=12;
  for(;pos+8<=end;){
    const name=tag(view,pos), size=view.getUint32(pos+4,true), start=pos+8;
    if(start+size+(size&1)>end) throw Error('WAV 音块不完整。');
    if((name==='fmt '||name==='data') && result.has(name)) throw Error('WAV 关键音块重复。');
    result.set(name,{start,size}); pos=start+size+(size&1);
  }
  if(pos!==end) throw Error('WAV 音块结尾无效。');
  return {view,result};
}
