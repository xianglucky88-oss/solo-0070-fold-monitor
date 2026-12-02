function label(view,offset,text){ for(let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i)); }
export function encodeWav(samples,rate){
  const count=samples.length, frames=samples[0].length, alignment=count*2;
  const bytes=new ArrayBuffer(44+frames*alignment), view=new DataView(bytes);
  const u16=(i,n)=>view.setUint16(i,n,true), u32=(i,n)=>view.setUint32(i,n,true);
  label(view,0,'RIFF'); u32(4,bytes.byteLength-8); label(view,8,'WAVEfmt '); u32(16,16);
  u16(20,1); u16(22,count); u32(24,rate); u32(28,rate*alignment); u16(32,alignment); u16(34,16);
  label(view,36,'data'); u32(40,frames*alignment);
  for(let i=0;i<frames;i++) for(let c=0;c<count;c++)
    view.setInt16(44+i*alignment+2*c, Math.max(-32768,Math.min(32767,Math.round(samples[c][i]*32768))),true);
  return bytes;
}
