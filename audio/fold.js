export function fold(pair){ return [Float64Array.from(pair[0],(left,i)=>(left+pair[1][i])*0.5)]; }
