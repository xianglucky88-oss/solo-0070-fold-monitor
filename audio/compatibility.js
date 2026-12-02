import {meter,db} from './meter.js';
export function compatibility(pair,mono){
  const rms=pair.map(ch=>meter(ch).rms);
  const stereo=Math.hypot(...rms)/Math.SQRT2;
  return stereo ? db(meter(mono[0]).rms/stereo) : null;
}
