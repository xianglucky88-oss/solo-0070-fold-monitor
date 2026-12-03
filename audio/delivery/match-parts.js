// 无编号分件的归属匹配。
//
// 每个批准范围对应获批整件时间轴上的一段 [start,end)。供应商回传的每件 WAV
// 可能：乱序、被重封装、在首尾各加不超过清单上限 cap 的“全声道零帧”。
// 本模块枚举“裁除首尾零填充后与批准分段逐字节相等”的候选对齐，
// 归并为 范围↔分件 的配对，再求完美匹配（每范围恰一件、每件至多用一次），
// 并保留全部可行配对归属以暴露归属歧义。
// 同一对内多种裁齐方式（典型：整段静音 + 零填充）记为 alignments，
// 不重复计作不同归属；所有对齐的核心字节都等于同一批准分段。
import {
  bytesEqual, firstDifference, allZeroFrames, segmentBytes, sha256Hex,
} from './pcm.js';

function pairKey(rangeId, partId) { return `${rangeId}\u0000${partId}`; }

// 计算所有 范围↔分件 配对及可行裁齐方式。
// part 记录：{id,name,pcm:{rate,channels,frameBytes,frames,data}}（解析失败的件不传入）。
// reference：可信获批整件 PCM 的 {data,frameBytes}（归档旧件或当前规则重建结果）。
// 无 reference 时退化为用凭据中每段 sha256 校验（仍为同步哈希）。
export function buildMatches({credential, parts, reference}) {
  const cap = Math.max(0, credential.split?.paddingCapFrames ?? 0);
  const ranges = credential.split.ranges;
  const approved = credential.approved;
  const pairMap = new Map();
  const formatNotes = [];
  const nearMisses = [];
  const getPair = (range, part) => {
    const key = pairKey(range.id, part.id);
    let pair = pairMap.get(key);
    if (!pair) {
      pair = {rangeId: range.id, partId: part.id, partName: part.name, alignments: []};
      pairMap.set(key, pair);
    }
    return pair;
  };

  for (const part of parts) {
    const pcm = part.pcm;
    if (!pcm) continue;
    if (pcm.rate !== approved.rate || pcm.channels !== approved.channels) {
      formatNotes.push({partId: part.id, partName: part.name,
        issue: `格式为 ${pcm.rate} Hz/${pcm.channels} 声道，批准成品为 ${approved.rate} Hz/${approved.channels} 声道`});
      continue;
    }
    const fb = pcm.frameBytes;
    for (const range of ranges) {
      const segFrames = range.end - range.start;
      const extra = pcm.frames - segFrames; // 仅可能来自首尾零填充
      if (extra < 0 || extra > 2 * cap) continue;
      const hLo = Math.max(0, extra - cap);
      const hHi = Math.min(cap, extra);
      for (let headPad = hLo; headPad <= hHi; headPad++) {
        const tailPad = extra - headPad;
        if (tailPad < 0 || tailPad > cap) continue;
        // 被裁掉的必须确实是供应商追加的全声道零帧。
        if (!allZeroFrames(pcm.data, fb, 0, headPad)) continue;
        if (!allZeroFrames(pcm.data, fb, pcm.frames - tailPad, tailPad)) continue;
        const core = pcm.data.subarray(headPad * fb, (headPad + segFrames) * fb);
        let matched = false;
        let diffIndex = -1;
        if (reference && reference.frameBytes === fb) {
          const expected = segmentBytes(reference.data, fb, range.start, range.end);
          matched = bytesEqual(core, expected);
          if (!matched) diffIndex = firstDifference(core, expected);
        } else if (typeof range.sha256 === 'string') {
          matched = sha256Hex(core) === range.sha256;
        }
        if (matched) {
          const pair = getPair(range, part);
          pair.alignments.push({headPad, tailPad, coreFrames: segFrames, coreSha256: sha256Hex(core)});
        } else if (reference?.data && reference.frameBytes === fb && diffIndex >= 0) {
          nearMisses.push({rangeId: range.id, partId: part.id, headPad, tailPad, diffIndex});
        }
      }
    }
  }
  return {matches: [...pairMap.values()], formatNotes, nearMisses};
}

// 枚举全部完美配对归属（范围各一件、件不重复）。
// 每个选中的配对取第一个可行对齐作为代表（重组字节与其它对齐相同）。
export function solveAssignments(matches, rangeIds, partIds, maxAssignments = 256) {
  const byRange = new Map(rangeIds.map(id => [id, []]));
  for (const match of matches) {
    if (!byRange.has(match.rangeId)) byRange.set(match.rangeId, []);
    byRange.get(match.rangeId).push(match);
  }
  const assignments = [];
  const usedParts = new Set();
  const chosen = [];
  let truncated = false;

  function backtrack(index) {
    if (assignments.length >= maxAssignments) { truncated = true; return; }
    if (index === rangeIds.length) {
      assignments.push(chosen.slice());
      return;
    }
    const rangeId = rangeIds[index];
    for (const match of byRange.get(rangeId) ?? []) {
      if (usedParts.has(match.partId)) continue;
      usedParts.add(match.partId);
      chosen.push(match);
      backtrack(index + 1);
      chosen.pop();
      usedParts.delete(match.partId);
      if (assignments.length >= maxAssignments) { truncated = true; return; }
    }
  }
  backtrack(0);

  const provenRangeIds = new Set();
  const usedPartIds = new Set();
  for (const assignment of assignments)
    for (const match of assignment) { provenRangeIds.add(match.rangeId); usedPartIds.add(match.partId); }

  return {assignments, truncated, provenRangeIds, usedPartIds,
    rangeIds: [...rangeIds], partIds: [...partIds]};
}

// 最大基数匹配（Kuhn 增广路）。用于无完美归属时逐范围展示“哪些范围仍可证明”。
// 返回 rangeId -> {partId, match} 的一个最大匹配。
export function maximumMatching(matches, rangeIds) {
  const adjacency = new Map(rangeIds.map(id => [id, []]));
  for (const match of matches) {
    if (!adjacency.has(match.rangeId)) adjacency.set(match.rangeId, []);
    adjacency.get(match.rangeId).push(match);
  }
  const partOwner = new Map(); // partId -> rangeId
  const matchByRange = new Map();
  function augment(rangeId, visitedParts) {
    for (const match of adjacency.get(rangeId) ?? []) {
      if (visitedParts.has(match.partId)) continue;
      visitedParts.add(match.partId);
      const owner = partOwner.get(match.partId);
      if (owner === undefined || augment(owner, visitedParts)) {
        partOwner.set(match.partId, rangeId);
        matchByRange.set(rangeId, match);
        return true;
      }
    }
    return false;
  }
  for (const rangeId of rangeIds) augment(rangeId, new Set());
  return {matchByRange, size: matchByRange.size};
}

// 按范围顺序把归属中各件的核心（代表对齐）拼接回获批整件 PCM data。
export function assembleAssignment(assignment, partById, ranges) {
  const total = ranges.reduce((sum, range) => {
    const match = assignment.find(m => m.rangeId === range.id);
    if (!match) return sum;
    const pcm = partById.get(match.partId).pcm;
    return sum + (match.alignments[0].coreFrames) * pcm.frameBytes;
  }, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const range of ranges) {
    const match = assignment.find(m => m.rangeId === range.id);
    if (!match) continue;
    const part = partById.get(match.partId);
    const pcm = part.pcm;
    const alignment = match.alignments[0];
    const fb = pcm.frameBytes;
    const core = pcm.data.subarray(alignment.headPad * fb,
      (alignment.headPad + alignment.coreFrames) * fb);
    out.set(core, offset);
    offset += core.length;
  }
  return out;
}

function frameEqual(aData, bData, fb, fa, fb2, frameB) {
  const ao = fa * fb, bo = frameB * fb2;
  const width = Math.min(fb, fb2);
  for (let k = 0; k < width; k++) if (aData[ao + k] !== bData[bo + k]) return false;
  return true;
}

// 两件 PCM 之间最长的连续相同帧段（诊断“两件部分相同”）。
// 纯诊断用；规模过大（乘积超阈值）时返回 null，避免在长文件上 O(n*m)。
export function longestCommonFrameRun(pcmA, pcmB, minFrames = 32) {
  if (!pcmA?.data || !pcmB?.data) return null;
  const n = pcmA.frames, m = pcmB.frames, fbA = pcmA.frameBytes, fbB = pcmB.frameBytes;
  if (fbA !== fbB || n * m > 4_000_000) return null;
  const fb = fbA;
  const dp = new Uint32Array(m + 1);
  let best = {frames: 0, aStart: -1, bStart: -1};
  for (let i = 1; i <= n; i++) {
    let diagonal = 0;
    for (let j = 1; j <= m; j++) {
      const previous = dp[j];
      if (frameEqual(pcmA.data, pcmB.data, fb, i - 1, fbB, j - 1)) {
        dp[j] = diagonal + 1;
        if (dp[j] > best.frames) best = {frames: dp[j], aStart: i - dp[j], bStart: j - dp[j]};
      } else dp[j] = 0;
      diagonal = previous;
    }
  }
  return best.frames >= minFrames ? best : {frames: best.frames, aStart: best.aStart, bStart: best.bStart};
}

// 为无法证明的范围寻找最接近的来件对齐，定位被改样点/缺件。
// 优先返回“长度相容但内容有差异”的最近对齐（可定位末样点被改）；
// 只有所有件长度都不相容时才返回长度诊断（缺件/错件）。
export function diagnoseRange(range, partRecords, reference, cap) {
  const segFrames = range.end - range.start;
  let bestContent = null;
  let bestLength = null;
  for (const part of partRecords) {
    const pcm = part.pcm;
    if (!pcm) continue;
    if (reference?.frameBytes !== pcm.frameBytes) continue;
    const fb = pcm.frameBytes;
    const extra = pcm.frames - segFrames;
    if (extra < 0 || extra > 2 * cap) {
      if (!bestLength || Math.abs(extra) < Math.abs(bestLength.lengthDelta))
        bestLength = {partId: part.id, partName: part.name, kind: 'length', lengthDelta: extra};
      continue;
    }
    const hLo = Math.max(0, extra - cap), hHi = Math.min(cap, extra);
    for (let headPad = hLo; headPad <= hHi; headPad++) {
      const tailPad = extra - headPad;
      const core = pcm.data.subarray(headPad * fb, (headPad + segFrames) * fb);
      const expected = segmentBytes(reference.data, fb, range.start, range.end);
      const diff = firstDifference(core, expected);
      const candidate = {
        partId: part.id, partName: part.name, headPad, tailPad,
        kind: diff < 0 ? 'match' : 'modified',
        firstByte: diff,
        firstFrame: diff >= 0 ? Math.floor(diff / fb) : null,
        globalFirstFrame: diff >= 0 ? range.start + Math.floor(diff / fb) : null,
        firstSampleInFrame: diff >= 0 ? Math.floor((diff % fb) / 2) : null,
        diffByteCount: diff < 0 ? 0 : core.length - diff,
      };
      if (!bestContent || candidate.diffByteCount < bestContent.diffByteCount) bestContent = candidate;
    }
  }
  return bestContent ?? bestLength;
}
