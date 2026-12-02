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
  return {rate,samples,frames};
}
