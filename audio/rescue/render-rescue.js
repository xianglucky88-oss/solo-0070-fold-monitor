import {validateRecipe} from '../recipe.js';
import {compileRoutes} from '../delay.js';
import {downmix} from '../matrix.js';
import {fold} from '../fold.js';
import {headroom} from '../headroom.js';
import {meter} from '../meter.js';
import {compatibility} from '../compatibility.js';
import {correlation} from '../correlation.js';

// 抢救件的 source.samples 只含所有最优解释共同确认的前缀：
//  - 缺失源帧从未进入样点数组，不会被当成静音补出；
//  - 已静音路由在 downmix 中直接排除，不限制可信成品长度；
//  - 路由延迟在输出前端/尾端产生的确定静音仍是成品的一部分；
//  - 因此峰值保护（headroom）量到的每一个非零样点都来自已确认可交付段。
export function renderRescue(source, recipe) {
  validateRecipe(recipe, source);
  const routes = compileRoutes(recipe.routes, source.rate);
  const pair = downmix(source, routes);
  const mono = fold(pair);
  const selection = recipe.mode === 'mono' ? mono : pair;
  const output = headroom(selection, recipe.ceiling, recipe.protect);
  const confirmedFrames = source.frames;
  return {
    ...output,
    meters: output.samples.map(meter),
    rate: source.rate,
    profile: recipe.mode,
    confirmedFrames,
    compatibility: compatibility(pair, mono),
    correlation: correlation(pair),
  };
}
