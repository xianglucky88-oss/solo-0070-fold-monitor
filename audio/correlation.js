export function correlation([left,right]){
  let cross=0,a=0,b=0;
  for(let i=0;i<left.length;i++){cross+=left[i]*right[i];a+=left[i]**2;b+=right[i]**2;}
  return a&&b ? Math.max(-1,Math.min(1,cross/Math.sqrt(a*b))) : null;
}
