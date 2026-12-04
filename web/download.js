import {encodeWav} from '../audio/encode.js';
export function downloadMix(result){
  const url=URL.createObjectURL(new Blob([encodeWav(result.samples,result.rate)],{type:'audio/wav'}));
  const a=document.createElement('a');a.href=url;a.download=`fold-${result.profile}.wav`;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

// 已通过本地写入入口保存的交付：用磁盘上的 File 句柄重新触发下载，
// 不把成品读入内存。
export async function downloadHandle(handle, name) {
  const file = await handle.getFile();
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name || file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
