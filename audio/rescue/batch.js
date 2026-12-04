import {writeProfiles} from './profiles.js';
import {parseCandidates} from './parser.js';

// 校验场记提供的每文件日志：已确认帧偏移、首尾核对标记、只作参考的块结束位置。
function normalizeLog(entry) {
  const log = entry.log ?? {};
  const marks = marks => (marks ?? []).map(mark => {
    if (!Number.isInteger(mark.frame) || mark.frame < 0 ||
        !Number.isInteger(mark.value) || mark.value < -32768 || mark.value > 32767) {
      throw Error(`文件 ${entry.name} 的已确认记录需要非负整数帧与 16 位样值。`);
    }
    return {frame: mark.frame, value: mark.value};
  });
  const frameMarks = marks(log.frameMarks);
  const headTail = (log.headTail ?? []).map(mark => {
    if ((mark.anchor ?? 'frame') !== 'data-start' && (mark.anchor !== 'frame')) {
      throw Error(`文件 ${entry.name} 的首尾标记锚点只能是 data-start 或 frame。`);
    }
    const base = marks([{frame: mark.frame ?? 0, value: mark.value}]);
    return {...base[0], anchor: mark.anchor === 'data-start' ? 'data-start' : 'frame'};
  });
  const chunkEnds = (log.chunkEnds ?? []).map(ref => {
    if (!Number.isInteger(ref.offset) || ref.offset < 0) throw Error(`文件 ${entry.name} 的参考块结束位置需为非负整数偏移。`);
    return {offset: ref.offset, note: ref.note ?? ''};
  });
  return {frameMarks, headTail, chunkEnds};
}

// 读取候选解释在某一帧的全部声道确定样值。
function frameValues(candidate, frame) {
  const {view, format, dataStart} = candidate;
  const base = dataStart + frame * format.alignment;
  const values = [];
  for (let ch = 0; ch < format.channels; ch++) values.push(view.getInt16(base + 2 * ch, true));
  return values;
}

function sameValues(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// 并列解释在数据起点、有效样点或前缀长度上有分歧时，只保留样值完全一致的最长连续前缀。
function trustedPrefix(interpretations) {
  const minFrames = Math.min(...interpretations.map(item => item.candidate.frames));
  let common = 0;
  while (common < minFrames) {
    const values = frameValues(interpretations[0].candidate, common);
    if (!interpretations.every(item => sameValues(frameValues(item.candidate, common), values))) break;
    common++;
  }
  const starts = new Set(interpretations.map(item => item.candidate.dataStart));
  return {
    frames: common,
    startAgreed: starts.size === 1,
    dataStart: interpretations[0].candidate.dataStart,
    ambiguous: interpretations.length > 1 ||
      interpretations.some(item => item.candidate.profile.id !== interpretations[0].candidate.profile.id),
  };
}

function extractSamples(candidate, trustedFrames) {
  const {view, format, dataStart} = candidate;
  const samples = Array.from({length: format.channels}, () => new Float32Array(trustedFrames));
  for (let f = 0; f < trustedFrames; f++) {
    for (let ch = 0; ch < format.channels; ch++) {
      samples[ch][f] = view.getInt16(dataStart + f * format.alignment + 2 * ch, true) / 32768;
    }
  }
  return samples;
}

// 整批抢救：同批只可能用一种写入配置，优先采用能解释最多参考记录的解析。
export function rescueBatch(files, config) {
  if (!Array.isArray(files) || !files.length) throw Error('整批抢救至少需要一个录音文件。');
  const allowedIds = new Set((config?.profiles ?? writeProfiles.map(p => p.id)).map(String));
  const profiles = writeProfiles.filter(profile => allowedIds.has(profile.id));
  if (!profiles.length) throw Error('没有可接受的写入配置。');

  const perFile = files.map(entry => {
    const log = normalizeLog(entry);
    const byProfile = new Map();
    for (const profile of profiles) {
      const candidates = parseCandidates(entry.bytes, profile, log);
      if (candidates.length) byProfile.set(profile.id, candidates);
    }
    return {name: entry.name, log, byProfile, conflicts: []};
  });

  // 每个配置必须能合法解释整批的每一件。
  const legalProfiles = profiles.filter(profile =>
    perFile.every(item => item.byProfile.has(profile.id)));

  if (!legalProfiles.length) {
    return {
      ok: false,
      files: perFile.map(item => ({
        name: item.name,
        conflicts: describeConflicts(item, profiles),
      })),
    };
  }

  // 每文件每配置取解释参考记录最多的候选；配置得分对整批求和。
  const bestByFile = new Map();
  const scores = new Map(legalProfiles.map(profile => [profile.id, 0]));
  for (const item of perFile) {
    const row = new Map();
    for (const profile of legalProfiles) {
      const candidates = item.byProfile.get(profile.id);
      candidates.sort((a, b) => b.explained - a.explained || b.frames - a.frames);
      const best = candidates[0];
      row.set(profile.id, best);
      scores.set(profile.id, scores.get(profile.id) + best.explained);
    }
    bestByFile.set(item.name, row);
  }
  const topScore = Math.max(...scores.values());
  const winners = legalProfiles.filter(profile => scores.get(profile.id) === topScore);

  // 同批只允许唯一合法 PCM16 格式：所有最优解释的声道数、采样率与块对齐必须一致。
  const formatKeys = new Set();
  for (const item of perFile) {
    for (const profile of winners) {
      const fmt = bestByFile.get(item.name).get(profile.id).format;
      formatKeys.add(`${fmt.channels}/${fmt.rate}/${fmt.alignment}`);
    }
  }
  if (formatKeys.size > 1) {
    return {
      ok: false,
      files: perFile.map(item => ({
        name: item.name,
        conflicts: ['同批最优解释出现了不止一种合法 PCM16 格式（声道数/采样率/对齐不一致），无法同批交付。'],
      })),
    };
  }

  const outputs = perFile.map(item => {
    const interpretations = winners.map(profile => ({
      profile,
      candidate: bestByFile.get(item.name).get(profile.id),
    }));
    const trusted = trustedPrefix(interpretations);
    const chosen = interpretations[0].candidate;
    const samples = extractSamples(chosen, trusted.frames);
    return {
      name: item.name,
      ok: true,
      ambiguous: trusted.ambiguous || !trusted.startAgreed,
      rate: chosen.format.rate,
      channels: chosen.format.channels,
      samples,
      frames: trusted.frames,
      declaredFrames: Math.max(...interpretations.map(({candidate}) => candidate.frames)),
      truncated: chosen.truncated,
      profiles: interpretations.map(({profile, candidate}) => ({
        id: profile.id,
        dataStart: candidate.dataStart,
        frames: candidate.frames,
        explained: candidate.explained,
        references: candidate.references,
      })),
      pending: chosen.frames - trusted.frames,
      score: topScore,
    };
  });

  if (outputs.some(item => !item.ok)) {
    return {ok: false, files: outputs.map(({name, conflicts}) => ({name, conflicts}))};
  }
  return {
    ok: true,
    profile: winners.length === 1 ? winners[0].id : null,
    score: topScore,
    files: outputs,
  };
}

function describeConflicts(item, profiles) {
  const notes = [];
  if (!item.byProfile.size) {
    notes.push('所有可接受配置都无法在样点对齐与 PCM16 约束下找到合法块结构。');
  }
  for (const profile of profiles) {
    if (item.byProfile.has(profile.id)) continue;
    notes.push(`配置 ${profile.id}：${profileConflict(item, profile)}`);
  }
  return notes.length ? notes : ['存在未满足的已确认帧偏移或首尾核对标记。'];
}

function profileConflict(item, profile) {
  const log = item.log;
  const hardMarks = (log.frameMarks.length + log.headTail.length);
  if (hardMarks) return '候选结构未通过已确认帧偏移/首尾标记核对，或附加块长度、填充约定不符。';
  return '未找到符合该配置附加块长度、填充约定与 data 声明含义的合法解析。';
}
