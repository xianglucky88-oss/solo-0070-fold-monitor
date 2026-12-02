import {layouts} from './layouts.js';
const mid=Math.SQRT1_2;
const routes={L:[1,0],R:[0,1],C:[mid,mid],M:[1,1],LFE:[0,0],Ls:[mid,0],Rs:[0,mid]};
export function preset(layout){
  return layouts[layout].map(channel=>({channel,gains:[...routes[channel]],delay:0,muted:false}));
}
