export function envelope(samples,bins){
  const count=Math.min(bins,samples.length);
  return Array.from({length:count},(_,i)=>{
    let low=Infinity, high=-Infinity;
    for(let j=Math.floor(i*samples.length/count);j<Math.floor((i+1)*samples.length/count);j++){
      low=Math.min(low,samples[j]); high=Math.max(high,samples[j]);
    }
    return [low,high];
  });
}
