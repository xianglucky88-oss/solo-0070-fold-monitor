import {rescueBatch} from '../audio/rescue/batch.js';
import {layouts} from '../audio/layouts.js';

// 场记清单：每个文件一条，可给已确认帧偏移、首尾核对标记和只作参考的块结束位置。
export async function rescueFiles(fileList, manifest, profiles) {
  const entries = await Promise.all(Array.from(fileList).map(async file => {
    if (!file.name.toLowerCase().endsWith('.wav')) throw Error(`仅接受 WAV 录音：${file.name}`);
    const logged = manifest.files?.find(item => item.name === file.name);
    return {name: file.name, bytes: await file.arrayBuffer(), log: logged?.log ?? {}};
  }));
  const result = rescueBatch(entries, {profiles});
  if (!result.ok) return result;
  // 同批格式必须一致，取第一件作为监听台源。
  const first = result.files[0];
  const layout = Object.keys(layouts).find(key => layouts[key].length === first.channels);
  if (!layout) throw Error('抢救结果的声道数不在支持布置内。');
  const source = {rate: first.rate, frames: first.frames, samples: first.samples};
  return {...result, source, layout, label: `整批抢救 · ${result.files.length} 件 · ${first.name}`};
}
