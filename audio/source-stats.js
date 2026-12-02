import {layouts} from './layouts.js';
import {meter} from './meter.js';
export function sourceStats(source,layout){
  return source.samples.map((channel,index)=>({name:layouts[layout][index],...meter(channel)}));
}
