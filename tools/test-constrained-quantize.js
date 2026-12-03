import assert from 'node:assert/strict';
import {
  solveConstrained, frameCandidates, verify, worstWindows, PCM_MIN, PCM_MAX,
} from '../audio/constrained-quantize.js';

const EXHAUSTIVE_MAX = 14; // 2^14 候选路径，穷举仍快

// 穷举参考实现：枚举每帧候选的笛卡尔积，做完全相同的约束与目标比较。
function brute(left, right, limit, W) {
  const n = left.length;
  const frames = [];
  for (let i = 0; i < n; i++) {
    const c = frameCandidates(left[i], right[i]);
    if (c.length === 0) return { infeasible: 'sample', index: i };
    frames.push(c);
  }
  let best = null;
  const lexLess = (a, b) => {
    for (let i = 0; i < a.length; i++) {
      if (a[i][0] !== b[i][0]) return a[i][0] < b[i][0];
      if (a[i][1] !== b[i][1]) return a[i][1] < b[i][1];
    }
    return false;
  };
  const walk = (i, picks) => {
    if (i === n) {
      const li = picks.map((p, k) => frames[k][p].x);
      const ri = picks.map((p, k) => frames[k][p].y);
      const problems = verify(left, right, Int32Array.from(li), Int32Array.from(ri),
        Int32Array.from(li.map((x, k) => (x + ri[k]) / 2)), limit, W);
      if (problems.length) return;
      let cost = 0;
      for (let k = 0; k < n; k++) cost += frames[k][picks[k]].cost;
      const lex = picks.map((p, k) => [frames[k][p].bx, frames[k][p].by]);
      const tol = 1e-12 * Math.max(1, Math.abs(cost), Math.abs(best?.cost ?? 0)) * n + 1e-12;
      if (best === null || cost < best.cost - tol ||
          (Math.abs(cost - best.cost) <= tol && lexLess(lex, best.lex))) {
        best = { cost, lex, li, ri };
      }
      return;
    }
    for (let p = 0; p < frames[i].length; p++) walk(i + 1, [...picks, p]);
  };
  walk(0, []);
  return best ?? { infeasible: 'window' };
}

function rnd(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// 构造折叠后通常有 2 个候选的帧：左右分数相同，整数部分相差 ±1。
function gen(n, r, spread = 30000) {
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const base = Math.floor(r() * spread - spread / 2);
    const f = r();
    L.push(base + f);
    R.push((base + (r() < 0.5 ? 1 : -1)) + f);
  }
  return [L, R];
}

// 1) 小规模：与穷举逐路径完全一致（含无解、平局）。
let tested = 0;
for (const W of [1, 2, 5, 32]) {
  for (const limit of [0, 0.25, 0.5, 1, 3]) {
    for (let seed = 1; seed <= 50; seed++) {
      const r = rnd(seed * 7 + W * 13 + Math.floor(limit * 100));
      const n = 1 + Math.floor(r() * (Math.min(W, EXHAUSTIVE_MAX) + 2));
      const [L, R] = gen(n, r);
      const ref = brute(L, R, limit, W);
      let got = null, threw = null;
      try { got = solveConstrained(L, R, limit, W); } catch (e) { threw = e; }
      if (ref.infeasible) {
        assert.ok(threw !== null, `穷举判无解但求解器给出解 W=${W} lim=${limit} seed=${seed}`);
        tested++;
        continue;
      }
      assert.ok(threw === null, `穷举有解但求解器抛错: ${threw?.message}`);
      assert.deepEqual([...got.leftInt], ref.li, `L mismatch W=${W} lim=${limit} seed=${seed}`);
      assert.deepEqual([...got.rightInt], ref.ri, `R mismatch W=${W} lim=${limit} seed=${seed}`);
      assert.ok(Math.abs(got.totalCost - ref.cost) < 1e-6 * Math.max(1, Math.abs(ref.cost)));
      assert.equal(verify(L, R, got.leftInt, got.rightInt, got.monoInt, limit, W).length, 0);
      tested++;
    }
  }
}
console.log(`穷举对照通过 ${tested} 组小规模随机实例`);

// 2) 大规模：独立回读校验 + 性能（真实音频上限 20s·96k≈1.92M 帧）。
// 轻底噪（理想值接近整数）+ 紧限额：约束生效，可达宽度 O(W)，线性时间。
function genLight(n, r, amp) {
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const base = Math.floor(r() * 30000 - 15000);
    const f = r() < 0.5 ? r() * amp : 1 - r() * amp;
    L.push(base + f);
    R.push((base + (r() < 0.5 ? 1 : -1)) + f);
  }
  return [L, R];
}
for (const [n, limit] of [[20000, 4], [100000, 8], [500000, 8]]) {
  const r = rnd(n);
  const [L, R] = genLight(n, r, 0.03);
  const t = Date.now();
  let got = null, threw = null;
  try { got = solveConstrained(L, R, limit, 32); } catch (e) { threw = e; }
  const ms = Date.now() - t;
  if (threw) {
    assert.ok(threw.kind === 'window' || threw.kind === 'sample', threw.message);
  } else {
    assert.equal(verify(L, R, got.leftInt, got.rightInt, got.monoInt, limit, 32).length, 0);
  }
  assert.ok(ms < 5000, `n=${n} 耗时 ${ms}ms 超阈值`);
}
// 宽限额快速路径：限额远大于自然窗口误差时，逐帧贪心即全局最优且线性完成。
{
  const n = 200000, r = rnd(99);
  const [L, R] = genLight(n, r, 0.02);
  const t = Date.now();
  const got = solveConstrained(L, R, 32, 32);
  const ms = Date.now() - t;
  assert.equal(verify(L, R, got.leftInt, got.rightInt, got.monoInt, 32, 32).length, 0);
  assert.ok(ms < 3000, `宽限额 n=${n} 耗时 ${ms}ms`);
}
console.log('大规模回读与性能测试通过');

// 4) 边界：PCM16 极值与整数理想值（用宽限额保证可行，重点检查相邻整数与折叠）。
{
  const L = [32767, -32768, 100, 100.5], R = [32767, -32768, 100, 100.5];
  const got = solveConstrained(L, R, 4, 4);
  assert.ok(got.leftInt[0] === 32767 && got.leftInt[1] === -32768 && got.leftInt[2] === 100);
  assert.ok(got.leftInt[3] === 100 || got.leftInt[3] === 101); // 0.5 仅在两相邻整数间选
  assert.deepEqual([...got.monoInt].slice(0, 3), [32767, -32768, 100]);
  assert.equal(verify(L, R, got.leftInt, got.rightInt, got.monoInt, 4, 4).length, 0);
}
// 4b) 半值平局：自由帧两候选等代价时，按先左后右选左整数较小者（bx=0 的候选）。
{
  const got = solveConstrained([10.5], [11.5], 1, 1);
  assert.equal(got.leftInt[0], 10);  // (10,12) 与 (11,11) 等代价，左整数 10 更小
  assert.equal(got.rightInt[0], 12);
  assert.equal(got.monoInt[0], 11);
}
// 越界理想值：需要 32768（上界外）或低于 -32768（下界外）时无合法候选，判样点 0 无解。
assert.throws(() => solveConstrained([32767.6], [32767.6], 1, 1), (e) => e.kind === 'sample' && e.index === 0);
assert.throws(() => solveConstrained([-32769.4], [-32769.4], 1, 1), /PCM16|样点 0/);
// 极值本身合法：-32768 与 32767 可正常量化。
{
  const got = solveConstrained([-32768.4], [-32768.4], 1, 1);
  assert.equal(got.leftInt[0], -32768);
  assert.equal(verify([-32768.4], [-32768.4], got.leftInt, got.rightInt, got.monoInt, 1, 1).length, 0);
}

// 5) 限额为 0 时窗口有符号误差必须为 0：用互补分数 f 与 1-f 配对，向上/向下误差精确抵消。
{
  // 自由帧 (k+f, k+1+f) 两候选：bx=0 时左误差 -f、右误差 +(1-f)；bx=1 时反之。
  // 相邻两帧取 f 与 1-f 并反向选择，可使左右各自的窗口有符号误差和恒为 0。
  const f = 0.3;
  const L = [], R = [];
  for (let i = 0; i < 32; i++) {
    const frac = i % 2 === 0 ? f : 1 - f;
    L.push(100 + frac);
    R.push(102 + frac);
  }
  const got = solveConstrained(L, R, 0, 32);
  const w = worstWindows(L, R, got.leftInt, got.rightInt, 32);
  assert.ok(w.every(x => x.abs <= 1e-9), JSON.stringify(w));
  assert.equal(verify(L, R, got.leftInt, got.rightInt, got.monoInt, 0, 32).length, 0);
}

// 5b) 限额 0 且无法抵消时必须报无解：单个自由帧（短件全件检查）误差不可能为 0。
assert.throws(() => solveConstrained([10.3], [12.3], 0, 32), (e) => e.kind === 'window');

// 6) 无解时给出首个非法窗口位置且不产生输出（由调用方保证不覆盖）。
assert.throws(() => solveConstrained([0.1, 0.1], [0.1, 0.1], 0, 1), (e) => {
  return e.kind === 'window' && e.index === 0;
});
console.log('边界、限额与无解诊断测试通过');
