export function meter(samples){
  let peak=0, sum=0, overload=0;
  for(const x of samples){
    peak=Math.max(peak,Math.abs(x)); sum+=x*x;
    if(x>32767/32768||x< -1) overload++;
  }
  return {peak,rms:Math.sqrt(sum/samples.length),overload};
}
export function db(amp){return amp>0 ? 20*Math.log10(amp) : -Infinity;}
