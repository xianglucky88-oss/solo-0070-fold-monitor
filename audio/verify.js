import {db} from './meter.js';
export function segmentRms(samples,start,end){
  let sum=0;
  for(let i=start;i<end;i++)sum+=samples[i]*samples[i];
  return Math.sqrt(sum/(end-start));
}
// 逐段核算：对白、干扰取全件渲染（含保护增益）后同位置的切片电平。
export function verifyProgram(program,plan){
  const rate=program.rate;
  const segments=plan.segments.map((seg,index)=>{
    const start=Math.round(seg.start*rate), end=Math.round(seg.end*rate);
    if(start<0||end>program.frames||start>=end)throw Error('核验段超出节目范围（含尾响）。');
    const dialogueDb=db(segmentRms(program.dialogue,start,end));
    const interferenceDb=db(segmentRms(program.interference,start,end));
    const dialoguePass=seg.dialogueMin===null||dialogueDb>=seg.dialogueMin;
    const interferencePass=seg.interferenceMax===null||interferenceDb<=seg.interferenceMax;
    return {index,start:seg.start,end:seg.end,dialogueDb,interferenceDb,
      dialoguePass,interferencePass,pass:dialoguePass&&interferencePass};
  });
  return {gain:program.gain,pass:segments.every(seg=>seg.pass),segments};
}
