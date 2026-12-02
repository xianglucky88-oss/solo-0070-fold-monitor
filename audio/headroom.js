import {meter} from './meter.js';
export function headroom(samples,ceiling,enabled){
  const input=samples.map(meter);
  const peak=Math.max(...input.map(channel=>channel.peak));
  const max=Math.min(32767/32768,10**(ceiling/20));
  const gain=enabled&&peak>max ? max/peak : 1;
  return {samples:gain===1?samples:samples.map(ch=>ch.map(x=>x*gain)),gain,input};
}
