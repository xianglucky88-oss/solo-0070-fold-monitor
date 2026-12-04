import {preset} from '../audio/presets.js';
import {renderRescue} from '../audio/rescue/render-rescue.js';

// 整批抢救会话：新批次无法合法解释时保留上一批可用制品，不覆盖当前监听结果。
export function rescueSession() {
  return {
    batch: null,
    result: null,
    accept(batch) {
      this.batch = batch;
      this.result = null;
      return preset(batch.layout);
    },
    render(values) {
      this.result = renderRescue(this.batch.source, {...values, layout: this.batch.layout});
      return this.result;
    },
  };
}
