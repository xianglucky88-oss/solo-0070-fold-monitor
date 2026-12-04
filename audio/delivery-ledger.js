// 交付记录台账：
// - 已完成的交付只追加、不被后续失败尝试清除，保证“之前完成的交付仍可用”；
// - 每次尝试（含取消/截断/保存失败）都有独立状态与原因；
// - 当前配方快照随尝试保存，失败后可按同一配方重新开始。
let sequence = 0;

export function snapshotRecipe(recipe) {
  return {
    layout: recipe.layout,
    mode: recipe.mode,
    ceiling: recipe.ceiling,
    protect: recipe.protect,
    routes: recipe.routes.map(route => ({
      channel: route.channel,
      gains: [...route.gains],
      delay: route.delay,
      muted: route.muted,
    })),
  };
}

export class DeliveryLedger {
  constructor() {
    this.completed = [];
    this.attempts = [];
    this.lastFailure = null;
  }

  start(recipe, meta = {}) {
    const attempt = {
      id: `delivery-${++sequence}-${Date.now().toString(36)}`,
      status: 'running',
      startedAt: Date.now(),
      recipe: snapshotRecipe(recipe),
      meta,
      progress: 0,
    };
    this.attempts.push(attempt);
    return attempt;
  }

  complete(attempt, record) {
    attempt.status = 'completed';
    attempt.finishedAt = Date.now();
    attempt.progress = 1;
    const entry = { id: attempt.id, completedAt: attempt.finishedAt, recipe: attempt.recipe, ...record };
    this.completed.push(entry);
    return entry;
  }

  fail(attempt, error) {
    attempt.status = 'failed';
    attempt.finishedAt = Date.now();
    attempt.error = {
      message: error?.message || String(error),
      code: error?.code || null,
    };
    this.lastFailure = attempt;
    return attempt;
  }

  // 取消的尝试同样明确标记为失败（本次成品未完成）。
  cancel(attempt, error) {
    return this.fail(attempt, error ?? new Error('本次交付已取消。'));
  }
}
