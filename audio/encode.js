function label(view,offset,text){ for(let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i)); }
export function encodeWav(samples,rate,labels){
  const count=samples.length, frames=samples[0].length, alignment=count*2;
  const role=Array.isArray(labels)?encodeRoles(labels,count):null;
  const header=44+(role?role.length+8:0);
  const bytes=new ArrayBuffer(header+frames*alignment), view=new DataView(bytes);
  const u16=(i,n)=>view.setUint16(i,n,true), u32=(i,n)=>view.setUint32(i,n,true);
  label(view,0,'RIFF'); u32(4,bytes.byteLength-8); label(view,8,'WAVEfmt '); u32(16,16);
  u16(20,1); u16(22,count); u32(24,rate); u32(28,rate*alignment); u16(32,alignment); u16(34,16);
  let offset=36;
  if(role){
    label(view,offset,'role'); u32(offset+4,role.length);
    for(let i=0;i<role.length;i++) view.setUint8(offset+8+i,role[i]);
    offset+=8+role.length;
  }
  label(view,offset,'data'); u32(offset+4,frames*alignment);
  const dataStart=offset+8;
  for(let i=0;i<frames;i++) for(let c=0;c<count;c++)
    view.setInt16(dataStart+i*alignment+2*c, Math.max(-32768,Math.min(32767,Math.round(samples[c][i]*32768))),true);
  return bytes;
}
// 每槽位一个标签，NUL 分隔；空标签表示该槽位缺失。整体按字节补齐到偶数。
function encodeRoles(labels,count){
  if(labels.length!==count) throw Error('角色标签数量需要与声道数一致。');
  const text=labels.map(value=>String(value??'').trim()).join('\0');
  const bytes=new TextEncoder().encode(text);
  const padded=bytes.length+(bytes.length&1);
  const out=new Uint8Array(padded); out.set(bytes); return out;
}
