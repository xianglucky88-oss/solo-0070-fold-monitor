export function format(view,chunk){
  if(!chunk || chunk.size<16) throw Error('WAV 缺少格式块。');
  const s=chunk.start, get=i=>view.getUint16(s+i,true);
  const channels=get(2), rate=view.getUint32(s+4,true), alignment=get(12);
  if(get(0)!==1 || ![1,2,4,6].includes(channels) || get(14)!==16 || alignment!==channels*2 ||
     rate<8000 || rate>96000 || view.getUint32(s+8,true)!==rate*alignment)
    throw Error('需要 8–96 kHz 的 1、2、4 或 6 声道 PCM16 WAV。');
  return {channels,rate,alignment};
}
