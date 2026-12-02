import {encodeWav} from '../audio/encode.js';
export function downloadMix(result){
  const url=URL.createObjectURL(new Blob([encodeWav(result.samples,result.rate)],{type:'audio/wav'}));
  const a=document.createElement('a');a.href=url;a.download=`fold-${result.profile}.wav`;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
