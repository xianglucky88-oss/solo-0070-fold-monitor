import {chunks} from './riff.js';
import {format} from './wave-format.js';
export function decodeWav(bytes){
  const {view,result}=chunks(bytes);
  const {channels,rate,alignment}=format(view,result.get('fmt '));
  const data=result.get('data');
  if(!data || data.size%alignment || !data.size || data.size/alignment>rate*20)
    throw Error('需要完整的音频采样，且时长最多 20 秒。');
  const frames=data.size/alignment;
  const samples=Array.from({length:channels},()=>new Float32Array(frames));
  for(let f=0;f<frames;f++) for(let ch=0;ch<channels;ch++)
    samples[ch][f]=view.getInt16(data.start+f*alignment+2*ch,true)/32768;
  return {rate,samples,frames,labels:readRoles(view,result.get('role'),channels)};
}
function readRoles(view,chunk,channels){
  if(!chunk) return null;
  const raw=new TextDecoder().decode(new Uint8Array(view.buffer,view.byteOffset+chunk.start,chunk.size));
  const text=raw.replace(/\0+$/,'');
  // 保留空槽位：N 个槽位有 N-1 个分隔符，全空时文本为空串。
  const labels=text.length?text.split('\0').map(item=>item.trim()):Array.from({length:channels},()=>'');
  if(labels.length!==channels || labels.some(label=>label.includes(' ')))
    throw Error('角色音块需要为每个声道槽位提供一个标签。');
  return labels;
}
