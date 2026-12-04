import {preset} from '../audio/presets.js';
import {renderMix} from '../audio/render.js';
export function monitorSession(initial){
  return {input:initial,result:null,recipe:null,
    replace(input){this.input=input;this.result=null;this.recipe=null;return preset(input.layout);},
    render(values){
      this.recipe={...values,layout:this.input.layout};
      this.result=renderMix(this.input.source,this.recipe);
      return this.result;
    }};
}
