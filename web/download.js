import {encodeWav} from '../audio/encode.js';
function save(blob,name){
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function downloadMix(result){
  save(new Blob([encodeWav(result.samples,result.rate)],{type:'audio/wav'}),`fold-${result.profile}.wav`);
}
export function downloadBackup(backup){
  save(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}),'fold-backup.json');
}
