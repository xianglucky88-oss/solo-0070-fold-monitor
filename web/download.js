import {encodeWav} from '../audio/encode.js';
export function downloadMix(result, fileBaseName = result.profile) {
  const url = URL.createObjectURL(new Blob([encodeWav(result.samples, result.rate)], {type: 'audio/wav'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = `fold-${fileBaseName}.wav`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
