// 短实数 FIR：从当前节目声源取样，开头无历史的部分补零，尾响完整保留。
export function convolve(input,coefficients){
  const out=new Float64Array(input.length+coefficients.length-1);
  for(let k=0;k<coefficients.length;k++){
    const h=coefficients[k];
    if(!h)continue;
    for(let i=0;i<input.length;i++)out[i+k]+=h*input[i];
  }
  return out;
}
