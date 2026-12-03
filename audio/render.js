import {renderProgram} from './program.js';
import {meter} from './meter.js';
import {compatibility} from './compatibility.js';
import {correlation} from './correlation.js';
export function renderMix(source, recipe, dialogue){
  const program=renderProgram(source,recipe,dialogue);
  const samples=program.selection;
  return {...program,samples,meters:samples.map(meter),rate:source.rate,profile:recipe.mode,
    compatibility:compatibility(program.pair,program.mono),correlation:correlation(program.pair)};
}
