import {decodeWav} from '../audio/decode.js';
import {layouts} from '../audio/layouts.js';
export async function sourceFromFile(file){
  if(!file||file.size>24000000) throw Error('请选择小于 24 MB 的 WAV。');
  const bytes=await file.arrayBuffer();
  const source=decodeWav(bytes);
  const layout=Object.keys(layouts).find(key=>layouts[key].length===source.samples.length);
  return {source,layout,label:file.name,bytes};
}
