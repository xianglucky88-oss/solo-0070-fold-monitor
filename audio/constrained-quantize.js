// 受约束的最近整数量化器。
//
// 输入为同一已保护的未量化立体声（理想样点，单位为 PCM16 整数码）。
// 每个立体声样点只允许取理想值向下或向上相邻整数，并且必须落在 PCM16 可表示范围；
// 单声道由左右未量化值的平均按同一取整规则得到；立体声整码按同一折叠（取平均）
// 必须逐帧等于该单声道整码；每侧任意连续 W=32 帧（短于 W 时为全件）的有符号
// 量化误差总和的绝对值不得超过限额。可行方案中取平方误差总和最小者，平局按
// 时间顺序先左后右、每帧选整数较小者。
//
// 算法：折叠耦合使每个自由帧恰有两个候选 (bx,by)=(0,1) 或 (1,0)，强制帧只有一个固定
// 候选。记 p[i] 为前 i+1 帧中 bx=1 的累计数，则 pR 可由自由帧数与强制双向上帧数线性
// 导出，状态退化为一维累计计数；每侧窗口误差约束融合为该窗口 bx 计数的单一整数带
// [LB,UB]。在 (帧, 累计 p) 网格上做最短路径 DP，可达 p 为连续整数区间，宽度 O(W)，
// 配合字典序 BigInt 处理平局。

export const PCM_MIN = -32768;
export const PCM_MAX = 32767;
export const WINDOW = 32;

// 平方误差代价的平局容差：小于该相对差异视为数学相等，交由字典序裁决。
const EPS = 1e-12;
const tieTol = (a, b, n) => EPS * Math.max(1, Math.abs(a), Math.abs(b)) * n + 1e-12;

// 与 audio/encode.js 一致的取整：Math.round（半值向正无穷）。
export const quantizeNearest = (v) => Math.round(v);

// 生成单帧所有满足「相邻整数、PCM16 范围、折叠一致」的 (左整码, 右整码) 候选。
// 每个候选附带左右取整方向（0=向下，1=向上）与该帧平方误差代价。
export function frameCandidates(l, r) {
  if (!Number.isFinite(l) || !Number.isFinite(r)) {
    throw Error('未量化值不是有限数。');
  }
  const lf = Math.floor(l), rf = Math.floor(r);
  if (lf < PCM_MIN - 1 || lf > PCM_MAX || rf < PCM_MIN - 1 || rf > PCM_MAX) {
    throw Error(`未量化值 (${l}, ${r}) 超出 PCM16 邻域可处理范围。`);
  }
  const lChoices = [];
  const rChoices = [];
  // 理想值恰为整数时上下相邻整数重合，只保留一个方向（向下=向上同值），记为向下。
  if (lf >= PCM_MIN && lf <= PCM_MAX) lChoices.push([lf, 0]);
  if (l !== lf && lf + 1 >= PCM_MIN && lf + 1 <= PCM_MAX) lChoices.push([lf + 1, 1]);
  if (rf >= PCM_MIN && rf <= PCM_MAX) rChoices.push([rf, 0]);
  if (r !== rf && rf + 1 >= PCM_MIN && rf + 1 <= PCM_MAX) rChoices.push([rf + 1, 1]);
  if (lChoices.length === 0 || rChoices.length === 0) return [];

  const monoTarget = quantizeNearest((l + r) * 0.5);
  const out = [];
  for (const [x, bx] of lChoices) {
    for (const [y, by] of rChoices) {
      // 立体声整码折叠（平均）必须为整码并逐帧等于单声道整码。
      if (((x + y) & 1) !== 0) continue;
      if ((x + y) / 2 !== monoTarget) continue;
      const el = x - l, er = y - r;
      out.push({ x, y, bx, by, cost: el * el + er * er });
    }
  }
  // 平局先左后右、整数小者优先：方向 0（向下）在前；同侧相同再比右。
  out.sort((a, b) => a.bx - b.bx || a.by - b.by);
  return out;
}

// 主求解器。left/right 为长度相同的理想码数组（单位为 PCM16 码）。
// 返回 {leftInt,rightInt,monoInt,totalCost,worst}，无解时抛出带诊断的错误。
export function solveConstrained(left, right, limit, W = WINDOW) {
  const frames = left.length;
  if (right.length !== frames) throw Error('左右声道帧数不一致。');
  if (!(limit >= 0)) throw Error('限额必须为非负数。');
  if (!(Number.isInteger(W) && W >= 1)) throw Error('窗口长度必须为正整数。');
  if (frames === 0) throw Error('输入为空。');

  // 每帧候选与分类。自由帧两个候选 (0,1)/(1,0)；强制帧一个固定候选。
  const perFrame = new Array(frames);
  for (let i = 0; i < frames; i++) {
    const cands = frameCandidates(left[i], right[i]);
    if (cands.length === 0) {
      throw Object.assign(
        Error(`样点 ${i} 不存在合法候选（相邻整数或折叠约束无解）。`),
        { kind: 'sample', index: i });
    }
    const forced = cands.length === 1;
    const c0 = cands[0];
    perFrame[i] = {
      cands,
      forced,
      // 强制帧若两通道都向上 (1,1)，记为强制双向上（用于自由帧不变量计数）。
      forcedDouble: forced && c0.bx === 1 && c0.by === 1,
      // 自由帧左右共享分数（由折叠耦合保证）；强制帧分数不进入自由位计数。
      fracL: forced ? 0 : left[i] - Math.floor(left[i]),
      fracR: forced ? 0 : right[i] - Math.floor(right[i]),
      // 强制帧的固定有符号误差（双向），逐窗口累加为常数偏移。
      fixedErrL: forced ? c0.x - left[i] : 0,
      fixedErrR: forced ? c0.y - right[i] : 0,
    };
  }

  // 预计算每个窗口（结束于 i）对 bx 计数的融合整数带 [LB,UB]。
  // 窗口有符号误差 = 强制帧固定误差和 + (自由帧 bx 计数 − 自由帧分数和)。
  // 长件：滑动维护最近 W 帧；短件（frames<W）：用全前缀（仅最后一帧施加约束）。
  const LB = new Int32Array(frames);
  const UB = new Int32Array(frames);
  const shortFile = frames < W;
  let winFree = 0, winDbl = 0, sumFL = 0, sumFR = 0, fixL = 0, fixR = 0;
  for (let i = 0; i < frames; i++) {
    const f = perFrame[i];
    if (!f.forced) { winFree++; sumFL += f.fracL; sumFR += f.fracR; }
    else { winDbl += f.forcedDouble ? 1 : 0; fixL += f.fixedErrL; fixR += f.fixedErrR; }
    if (!shortFile && i >= W) {
      const old = perFrame[i - W];
      if (!old.forced) { winFree--; sumFL -= old.fracL; sumFR -= old.fracR; }
      else { winDbl -= old.forcedDouble ? 1 : 0; fixL -= old.fixedErrL; fixR -= old.fixedErrR; }
    }
    // 左通道：固定偏移 fixL + (kL − sumFL) ∈ [−lim,lim]
    //   ⇒ kL ∈ [ceil(sumFL − fixL − lim), floor(sumFL − fixL + lim)]。
    const loL = Math.ceil(sumFL - fixL - limit - 1e-12);
    const hiL = Math.floor(sumFL - fixL + limit + 1e-12);
    // 右通道窗口向上计数 = winFree + 2·winDbl − kL（自由帧不变量），其误差：
    //   fixR + (inv − kL) − sumFR ∈ [−lim,lim]
    //   ⇒ kL ∈ [inv + fixR − sumFR − lim, inv + fixR − sumFR + lim]。
    const inv = winFree + 2 * winDbl;
    const loR = Math.ceil(inv + fixR - sumFR - limit - 1e-12);
    const hiR = Math.floor(inv + fixR - sumFR + limit + 1e-12);
    LB[i] = Math.max(loL, loR);
    UB[i] = Math.min(hiL, hiR);
  }

  // 快速路径：逐帧取最小代价候选（无约束最优），若已满足全部窗口限额则即全局最优。
  // 候选已按 (bx,by) 字典序排序，同代价时取靠前者天然满足平局规则。
  const greedy = new Int32Array(frames);
  let greedyCost = 0;
  for (let i = 0; i < frames; i++) {
    const cands = perFrame[i].cands;
    let pick = 0;
    for (let ci = 1; ci < cands.length; ci++) {
      if (cands[ci].cost < cands[pick].cost - tieTol(cands[ci].cost, cands[pick].cost, 1)) {
        pick = ci;
      }
    }
    greedy[i] = pick;
    greedyCost += cands[pick].cost;
  }
  const gL = new Int32Array(frames), gR = new Int32Array(frames), gM = new Int32Array(frames);
  for (let i = 0; i < frames; i++) {
    const c = perFrame[i].cands[greedy[i]];
    gL[i] = c.x; gR[i] = c.y; gM[i] = (c.x + c.y) / 2;
  }
  if (verify(left, right, gL, gR, gM, limit, W).length === 0) {
    return {
      leftInt: gL, rightInt: gR, monoInt: gM,
      totalCost: greedyCost,
      worst: worstWindows(left, right, gL, gR, W),
    };
  }

  // 约束生效路径：窗口带会把可达宽度压到 O(W)。
  // 前向只保留 W+1 个紧凑层（环形）用于窗口可行性，并每 W 层存一个检查点用于回溯；
  // 回溯时在相邻检查点之间用同一转移函数重放（段长 ≤ W），内存 O(W²)、时间约 2 倍。
  const RING = W + 1;
  const slot = (t) => ((t % RING) + RING) % RING;
  const ring = new Array(RING);
  ring[0] = makeLayer(0, 0);
  ring[0].cost[0] = 0; ring[0].reach[0] = 1; ring[0].parent[0] = -1;
  const checkpoints = new Map([[0, ring[0]]]);

  // 单帧转移：给定第 i 层 prev，计算第 i+1 层（含窗口裁剪与代价/字典序归并）。
  // ringAt 负责提供第 t 层；前向用环形缓冲，重放用段内 Map，二者裁剪规则完全一致。
  const stepWith = (i, prev, ringAt) => {
    const f = perFrame[i];
    let curLo = Infinity, curHi = -Infinity;
    const trials = [];
    const constrain = i >= W - 1 || (shortFile && i === frames - 1);
    const oldLayer = constrain && i >= W ? ringAt(i - W) : null;
    for (let off = 0; off < prev.width; off++) {
      if (!prev.reach[off]) continue;
      const p = prev.lo + off;
      for (let ci = 0; ci < f.cands.length; ci++) {
        const np = p + f.cands[ci].bx;
        let ok = true;
        if (constrain) {
          if (i >= W) {
            const a = np - UB[i], b = np - LB[i];
            ok = b >= oldLayer.lo && a <= oldLayer.hi && reachableOffset(oldLayer, a, b);
          } else ok = np >= LB[i] && np <= UB[i];
        }
        if (!ok) continue;
        trials.push([p, np, ci]);
        if (np < curLo) curLo = np;
        if (np > curHi) curHi = np;
      }
    }
    if (trials.length === 0) {
      throw Object.assign(
        Error(`窗口结束于样点 ${i}（帧 ${Math.max(0, i - W + 1)}..${i}）不存在合法前缀。`),
        { kind: 'window', index: i, start: Math.max(0, i - W + 1), end: i });
    }
    const cur = makeLayer(curLo, curHi);
    for (const [p, np, ci] of trials) {
      const c = f.cands[ci];
      const stOff = p - prev.lo;
      const o = np - curLo;
      const ncost = prev.cost[stOff] + c.cost;
      const nlex = (prev.lex[stOff] << 2n) | (BigInt(c.bx) << 1n) | BigInt(c.by);
      if (!cur.reach[o]) {
        cur.reach[o] = 1; cur.cost[o] = ncost; cur.lex[o] = nlex;
        cur.parent[o] = p; cur.choice[o] = ci;
      } else {
        const tol = tieTol(ncost, cur.cost[o], i + 1);
        if (ncost < cur.cost[o] - tol ||
            (Math.abs(ncost - cur.cost[o]) <= tol && nlex < cur.lex[o])) {
          cur.cost[o] = ncost; cur.lex[o] = nlex; cur.parent[o] = p; cur.choice[o] = ci;
        }
      }
    }
    return cur;
  };
  // 前向时 i-W 层由环提供。
  const ringAt = (t) => ring[slot(t)];

  for (let i = 0; i < frames; i++) {
    const cur = stepWith(i, ring[slot(i)], ringAt);
    ring[slot(i + 1)] = cur;
    if ((i + 1) % W === 0) checkpoints.set(i + 1, cur);
  }

  // 终态：最小代价，平局字典序最小。
  const last = ring[slot(frames)];
  let bestOff = -1;
  for (let o = 0; o < last.width; o++) {
    if (!last.reach[o]) continue;
    if (bestOff === -1) { bestOff = o; continue; }
    const tol = tieTol(last.cost[o], last.cost[bestOff], frames);
    if (last.cost[o] < last.cost[bestOff] - tol ||
        (Math.abs(last.cost[o] - last.cost[bestOff]) <= tol && last.lex[o] < last.lex[bestOff])) {
      bestOff = o;
    }
  }
  const bestCost = last.cost[bestOff];

  // 回溯：从终态沿 parent 回退；被环淘汰的层由检查点重放恢复。
  // 重放启用与前向完全相同的窗口裁剪，并从目标段之前 W 帧的检查点起步，
  // 使段内每个 k 都能取到所需的 k-W 层（不足时按短前缀处理，与前向一致）。
  const chosen = new Int32Array(frames);
  let p = last.lo + bestOff;
  let seg = null; // { top, layers: Map<t,layer> }
  const cpList = [...checkpoints.keys()].sort((a, b) => a - b);
  for (let i = frames - 1; i >= 0; i--) {
    let layer = ring[slot(i + 1)];
    if (!layer || !(p >= layer.lo && p <= layer.hi && layer.reach[p - layer.lo])) {
      // 目标层 i+1 所属段顶 = 不小于 i+1 的最小检查点（即覆盖它的检查点）。
      let top = cpList.find((c) => c >= i + 1);
      if (top === undefined) top = frames;
      if (!seg || seg.top !== top) {
        // 起点检查点：向回退一个检查点（自然早 W 帧），保证段首 W 帧的 k-W 可解析。
        const ti = cpList.indexOf(top);
        const startCp = ti > 0 ? cpList[ti - 1] : 0;
        const built = new Map([[startCp, checkpoints.get(startCp)]]);
        let cur = checkpoints.get(startCp);
        // 段内优先；段首 W 帧引用更早层时回退到全局环（检查点层始终在环中）。
        const replayRing = (t) => built.get(t) ?? ring[slot(t)];
        for (let k = startCp; k < top; k++) {
          cur = stepWith(k, cur, replayRing);
          built.set(k + 1, cur);
        }
        seg = { top, layers: built };
      }
      layer = seg.layers.get(i + 1);
    }
    const o = p - layer.lo;
    chosen[i] = layer.choice[o];
    p = layer.parent[o];
  }

  const leftInt = new Int32Array(frames);
  const rightInt = new Int32Array(frames);
  const monoInt = new Int32Array(frames);
  for (let i = 0; i < frames; i++) {
    const c = perFrame[i].cands[chosen[i]];
    leftInt[i] = c.x;
    rightInt[i] = c.y;
    monoInt[i] = (c.x + c.y) / 2;
  }

  return {
    leftInt, rightInt, monoInt,
    totalCost: bestCost,
    worst: worstWindows(left, right, leftInt, rightInt, W),
  };
}

function makeLayer(lo, hi) {
  const width = hi - lo + 1;
  return {
    lo, hi, width,
    cost: new Float64Array(width),
    parent: new Int32Array(width),
    choice: new Int8Array(width),
    reach: new Uint8Array(width),
    lex: new BigInt64Array(width),
  };
}
// 旧层在绝对计数区间 [a,b] 内是否存在可达状态。
function reachableOffset(layer, a, b) {
  const loOff = Math.max(0, a - layer.lo);
  const hiOff = Math.min(layer.width - 1, b - layer.lo);
  for (let o = loOff; o <= hiOff; o++) if (layer.reach[o]) return true;
  return false;
}

// 回读校验：报告每侧最坏误差窗（含真实有符号总和）。
export function worstWindows(left, right, leftInt, rightInt, W = WINDOW) {
  const frames = left.length;
  const err = [new Float64Array(frames), new Float64Array(frames)];
  for (let i = 0; i < frames; i++) {
    err[0][i] = leftInt[i] - left[i];
    err[1][i] = rightInt[i] - right[i];
  }
  const out = [];
  // 长件评估每个完整 W 窗；短件（frames<W）只评估全件这一个窗口。
  const endsAt = frames < W ? [frames - 1] : range(W - 1, frames - 1);
  for (let c = 0; c < 2; c++) {
    let worstAbs = -1, worstSigned = 0, worstStart = 0, worstEnd = -1;
    for (const i of endsAt) {
      const start = Math.max(0, i - W + 1);
      let windowSum = 0;
      for (let k = start; k <= i; k++) windowSum += err[c][k];
      if (Math.abs(windowSum) > worstAbs) {
        worstAbs = Math.abs(windowSum);
        worstSigned = windowSum;
        worstStart = start;
        worstEnd = i;
      }
    }
    out.push({ abs: worstAbs, signed: worstSigned, start: worstStart, end: worstEnd });
  }
  return out;
}
function range(a, b) { const o = []; for (let i = a; i <= b; i++) o.push(i); return o; }

// 独立回读校验：折叠逐帧相等 + 每侧窗口限额 + 相邻整数/范围。返回违规明细（空数组表示通过）。
export function verify(left, right, leftInt, rightInt, monoInt, limit, W = WINDOW) {
  const frames = left.length;
  const problems = [];
  for (let i = 0; i < frames; i++) {
    const x = leftInt[i], y = rightInt[i];
    if (x < PCM_MIN || x > PCM_MAX || y < PCM_MIN || y > PCM_MAX) {
      problems.push({ type: 'range', index: i });
    }
    if (Math.abs(x - left[i]) > 1 + 1e-9 || Math.abs(y - right[i]) > 1 + 1e-9) {
      problems.push({ type: 'adjacency', index: i });
    }
    const monoTarget = quantizeNearest((left[i] + right[i]) * 0.5);
    if (((x + y) & 1) !== 0 || (x + y) / 2 !== monoTarget || monoInt[i] !== monoTarget) {
      problems.push({ type: 'fold', index: i, expected: monoTarget, got: (x + y) / 2 });
    }
  }
  const worst = worstWindows(left, right, leftInt, rightInt, W);
  worst.forEach((w, c) => {
    if (w.abs > limit + 1e-9) {
      problems.push({ type: 'window', channel: c, ...w, limit });
    }
  });
  return problems;
}
