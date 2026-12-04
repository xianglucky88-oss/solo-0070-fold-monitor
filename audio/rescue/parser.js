import {tag} from '../riff-tag.js';
import {allowsAncillary, padAfter} from './profiles.js';

const PCM16 = {formatTag: 1, bits: 16};

function riffEndOf(view) {
  return 8 + view.getUint32(4, true);
}

function readFormatAt(view, at) {
  if (at + 8 + 16 > view.byteLength) return null;
  const size = view.getUint32(at + 4, true);
  if (size < 16) return null;
  const s = at + 8;
  const u16 = i => view.getUint16(s + i, true);
  const channels = u16(2), rate = view.getUint32(s + 4, true), alignment = u16(12);
  if (u16(0) !== PCM16.formatTag || u16(14) !== PCM16.bits || alignment !== channels * 2 ||
      ![1, 2, 4, 6].includes(channels) || rate < 8000 || rate > 96000 ||
      view.getUint32(s + 8, true) !== rate * alignment) return null;
  return {channels, rate, alignment, size, at};
}

// 从 start 起按 profile 的块语法枚举所有能走到 target 的块切分（含指定 fmt，不含 data）。
function enumerateAncillaryPaths(view, profile, start, target, scanEnd, fmtAt) {
  const results = [];
  const walk = (pos, anchors) => {
    if (pos === target) {
      if (anchors.some(a => a.at === fmtAt)) results.push(anchors);
      return;
    }
    if (pos + 8 > target || pos + 8 > scanEnd) return;
    const name = tag(view, pos);
    if (name === 'data' || name === 'RIFF' || name === 'WAVE') return;
    const size = view.getUint32(pos + 4, true);
    const begin = pos + 8;
    if (name === 'fmt ') {
      if (pos !== fmtAt || begin + size > view.byteLength) return;
    } else if (!allowsAncillary(profile, name, size) || begin + size > view.byteLength) {
      return;
    }
    const next = begin + size + padAfter(profile, size);
    if (next > target) return;
    walk(next, [...anchors, {name, size, at: pos}]);
  };
  walk(start, []);
  return results;
}

// 在 data 锚点之后继续枚举「附加块 + 更多 data」链，只有最后一个 data 允许截断。
function continueAfterData(view, profile, pos, fmt, scanEnd, riffTruncated, anchors, dataChunks) {
  const results = [];
  const walk = (at, extra) => {
    if (at + 8 > scanEnd) return;
    const name = tag(view, at);
    if (name === 'data') {
      for (const chain of dataChainsFrom(view, profile, at, fmt, scanEnd, riffTruncated,
        [...anchors, ...extra])) {
        results.push({anchors: chain.anchors, data: [...dataChunks, ...chain.data]});
      }
      return;
    }
    if (name === 'fmt ' || name === 'RIFF' || name === 'WAVE') return;
    const size = view.getUint32(at + 4, true);
    const begin = at + 8;
    if (begin + size > view.byteLength || !allowsAncillary(profile, name, size)) return;
    const next = begin + size + padAfter(profile, size);
    if (next > scanEnd) return;
    walk(next, [...extra, {name, size, at}]);
  };
  walk(pos, []);
  return results;
}

function dataChainsFrom(view, profile, dataAt, fmt, scanEnd, riffTruncated, beforeAnchors) {
  const results = [];
  if (dataAt + 8 > scanEnd || tag(view, dataAt) !== 'data') return results;
  const declared = view.getUint32(dataAt + 4, true);
  const start = dataAt + 8;
  const remaining = view.byteLength - start;
  if (remaining < 0) return results;
  let actual, truncated = false;
  if (profile.dataDeclared === 'planned') {
    if (declared <= remaining) {
      actual = declared;
      if (!riffTruncated && start + actual + padAfter(profile, actual) > scanEnd) return results;
    } else {
      actual = remaining;
      truncated = true;
      if (!riffTruncated) return results;
    }
  } else {
    actual = Math.min(declared, remaining);
    truncated = declared > remaining;
  }
  const aligned = Math.floor(actual / fmt.alignment) * fmt.alignment;
  if (aligned === 0) return results;
  const chunk = {at: dataAt, start, declared, actual: aligned, truncated};
  const anchors = [...beforeAnchors, {name: 'data', size: declared, at: dataAt}];
  const after = start + aligned + (truncated ? 0 : padAfter(profile, aligned));
  // 单 data 固件：一个声明完整、样点对齐的数据块本身即合法解释，
  // 其后的字节属于另一写入习惯的尾部，不阻断该解释。
  if (!profile.multipleData && !truncated) {
    results.push({anchors, data: [chunk]});
    return results;
  }
  if (after >= scanEnd || (truncated && after >= view.byteLength)) {
    results.push({anchors, data: [chunk]});
    return results;
  }
  if (truncated) return results;
  for (const cont of continueAfterData(view, profile, after, fmt, scanEnd, riffTruncated,
    anchors, [chunk])) results.push(cont);
  return results;
}

function checkLogs(candidate, log) {
  const conflicts = [];
  if (!log) return {conflicts, explained: 0, references: 0};
  let explained = 0, references = 0;
  const read = frame => {
    const at = candidate.dataStart + frame * candidate.format.alignment;
    const ok = at >= 0 && at + 2 <= candidate.view.byteLength;
    return {at, ok, value: ok ? candidate.view.getInt16(at, true) : null};
  };
  for (const mark of log.frameMarks ?? []) {
    const r = read(mark.frame);
    if (!r.ok || r.value !== mark.value) conflicts.push(`已确认帧偏移 ${mark.frame}（文件偏移 ${r.at}）核对失败。`);
  }
  for (const mark of log.headTail ?? []) {
    const at = mark.anchor === 'data-start' ? candidate.dataStart
      : candidate.dataStart + mark.frame * candidate.format.alignment;
    const inRange = at >= 0 && at + 2 <= candidate.view.byteLength;
    const ok = inRange && candidate.view.getInt16(at, true) === mark.value;
    if (!ok) conflicts.push(`首尾核对标记（帧 ${mark.frame}）不匹配。`);
  }
  for (const ref of log.chunkEnds ?? []) {
    references++;
    const hit = candidate.anchors.some(a =>
      a.at + 8 + a.size + padAfter(candidate.profile, a.size) === ref.offset);
    if (hit) explained++;
  }
  return {conflicts, explained, references};
}

function dedupe(candidates) {
  const seen = new Set();
  const out = [];
  for (const candidate of candidates) {
    const key = `${candidate.profile.id}:${candidate.dataStart}:${candidate.dataBytes}:${candidate.frames}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

// 枚举某个写入配置下，单个文件所有合法候选解释。
// RIFF 不强制 fmt 与 data 的先后；候选必须满足唯一 PCM16 格式、样点对齐，且只允许最后 data 块截断。
export function parseCandidates(bytes, profile, log) {
  const view = new DataView(bytes);
  const candidates = [];
  if (view.byteLength < 12 || tag(view, 0) !== 'RIFF' || tag(view, 8) !== 'WAVE') return candidates;
  const riffEnd = riffEndOf(view);
  if (riffEnd < 12) return candidates;
  const riffTruncated = riffEnd > view.byteLength;
  const scanEnd = Math.min(riffEnd, view.byteLength);

  const formats = [];
  const dataTags = [];
  for (let pos = 12; pos + 8 <= scanEnd; pos++) {
    const name = tag(view, pos);
    if (name === 'fmt ') {
      const fmt = readFormatAt(view, pos);
      if (fmt) formats.push(fmt);
    } else if (name === 'data') {
      dataTags.push(pos);
    }
  }
  if (!formats.length) return candidates;

  for (const fmt of formats) {
    for (const dataAt of dataTags) {
      // data 之前必须能按 profile 语法走出一条包含该 fmt 的合法块链。
      const prefixes = enumerateAncillaryPaths(view, profile, 12, dataAt, scanEnd, fmt.at);
      for (const anchors of prefixes) {
        for (const chain of dataChainsFrom(view, profile, dataAt, fmt, scanEnd, riffTruncated, anchors)) {
          const primary = chain.data[chain.data.length - 1];
          const candidate = {
            profile, view,
            format: {channels: fmt.channels, rate: fmt.rate, alignment: fmt.alignment},
            anchors: chain.anchors,
            dataStart: primary.start,
            dataBytes: primary.actual,
            frames: Math.floor(primary.actual / fmt.alignment),
            truncated: primary.truncated,
            dataChunks: chain.data,
          };
          const checks = checkLogs(candidate, log);
          if (!checks.conflicts.length) {
            candidate.explained = checks.explained;
            candidate.references = checks.references;
            candidates.push(candidate);
          }
        }
      }
    }
  }
  return dedupe(candidates);
}
