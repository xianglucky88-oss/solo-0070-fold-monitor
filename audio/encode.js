function label(view,offset,text){ for(let i=0;i<text.length;i++) view.setUint8(offset+i,text.charCodeAt(i)); }

// 与 encodeWav 的 44 字节头完全一致，供流式写入在首块输出头部。
export function wavHeaderBytes(channels,rate,frames){
  const bytes=new ArrayBuffer(44), view=new DataView(bytes);
  const u16=(i,n)=>view.setUint16(i,n,true), u32=(i,n)=>view.setUint32(i,n,true);
  const alignment=channels*2;
  label(view,0,'RIFF'); u32(4,44+frames*alignment-8); label(view,8,'WAVEfmt '); u32(16,16);
  u16(20,1); u16(22,channels); u32(24,rate); u32(28,rate*alignment); u16(32,alignment); u16(34,16);
  label(view,36,'data'); u32(40,frames*alignment);
  return new Uint8Array(bytes);
}

export function encodePcm16Sample(view,offset,value){
  view.setInt16(offset, Math.max(-32768,Math.min(32767,Math.round(value*32768))),true);
}

export function encodeWav(samples,rate){
  const count=samples.length, frames=samples[0].length, alignment=count*2;
  const bytes=new ArrayBuffer(44+frames*alignment), view=new DataView(bytes);
  const u16=(i,n)=>view.setUint16(i,n,true), u32=(i,n)=>view.setUint32(i,n,true);
  label(view,0,'RIFF'); u32(4,bytes.byteLength-8); label(view,8,'WAVEfmt '); u32(16,16);
  u16(20,1); u16(22,count); u32(24,rate); u32(28,rate*alignment); u16(32,alignment); u16(34,16);
  label(view,36,'data'); u32(40,frames*alignment);
  for(let i=0;i<frames;i++) for(let c=0;c<count;c++)
    encodePcm16Sample(view,44+i*alignment+2*c,samples[c][i]);
  return bytes;
}
