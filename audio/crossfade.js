export const CROSSFADE_DURATION_MS = 20;

export function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

// 线性交叉淡化：端点严格为 0/1，持续时间由调用方以秒或毫秒给出。
export function linearLevel(from, to, progress) {
  const p = clamp01(progress);
  return from + (to - from) * p;
}

export function evaluateRampLevels(ramp, nowSeconds, durationSeconds) {
  const elapsed = Math.max(0, nowSeconds - ramp.start);
  const progress = durationSeconds > 0 ? elapsed / durationSeconds : 1;
  return {
    confirmed: linearLevel(ramp.from.confirmed, ramp.to.confirmed, progress),
    candidate: linearLevel(ramp.from.candidate, ramp.to.candidate, progress),
  };
}
