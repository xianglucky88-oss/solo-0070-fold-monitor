import {validateRecipe} from './recipe.js';
import {compileRoutes} from './delay.js';
import {downmix} from './matrix.js';
import {fold} from './fold.js';
import {headroom} from './headroom.js';
import {meter} from './meter.js';
import {compatibility} from './compatibility.js';
import {correlation} from './correlation.js';
export function renderMix(source, recipe){
  validateRecipe(recipe,source);
  const pair=downmix(source,compileRoutes(recipe.routes,source.rate));
  const mono=fold(pair), selection=recipe.mode==='mono'?mono:pair;
  const output=headroom(selection,recipe.ceiling,recipe.protect);
  return {...output,raw:selection,meters:output.samples.map(meter),rate:source.rate,profile:recipe.mode,
    compatibility:compatibility(pair,mono),correlation:correlation(pair)};
}
