import {sourceStats} from '../audio/source-stats.js';
import {db} from '../audio/meter.js';
export function showInput(node,{source,layout}){
  node.replaceChildren(...sourceStats(source,layout).map(({name,peak})=>{
    const item=document.createElement('li');
    const level=db(peak);
    item.textContent=`${name} ${Number.isFinite(level)?level.toFixed(1):'−∞'} dB`;
    return item;
  }));
}
