let context, current, audible=0;
export function stop(){++audible;if(current){current.stop();current=null;}}
export async function listen(channels,rate){
  stop(); const id=audible;
  context ??= new AudioContext(); await context.resume();
  if(id!==audible)return;
  const buffer=context.createBuffer(channels.length,channels[0].length,rate);
  channels.forEach((ch,i)=>buffer.copyToChannel(Float32Array.from(ch,x=>Math.max(-1,Math.min(1,x))),i));
  const node=context.createBufferSource(); node.buffer=buffer; node.connect(context.destination); current=node;
  node.onended=()=>{if(current===node) current=null;}; node.start();
}
