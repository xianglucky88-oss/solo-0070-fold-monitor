import {preset} from '../audio/presets.js';
import {renderMix} from '../audio/render.js';
export function monitorSession(initial){
  return {input:initial,result:null,
    replace(input){this.input=input;this.result=null;return preset(input.layout);},
    render(values){this.result=renderMix(this.input.source,{...values,layout:this.input.layout});return this.result;}};
}
