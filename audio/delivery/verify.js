// 交件核验主入口。
//
// 输入（均为可空）：
//   credential   交件凭据对象
//   sourceBytes  对方回传的原录音 WAV（ArrayBuffer）——整件模式必交
//   wholeBytes   对方回传的整件混音 WAV（ArrayBuffer）
//   parts        无编号分件 [{id?,name?,bytes:ArrayBuffer}]，可乱序
//   referenceBytes 混音师归档的批准旧件 WAV（可信参考，可选）
//
// 输出结构化报告：源锁、当前规则重建、整件身份、分件覆盖与全部归属；
// verdict==='verified' 时附带 verifiedWav（可直接试听/存档的标准 WAV）。
import {decodeWav} from '../decode.js';
import {encodeWav} from '../encode.js';
import {renderMix} from '../render.js';
import {
  CREDENTIAL_SCHEMA, REASON, REASON_LABELS, readWavPcm, pcmIdentityOf, sha256Hex,
  bytesEqual, firstDifference, wrapPcmWav, pcmPeakFromData,
} from './pcm.js';
import {validateCredential} from './credential.js';
import {buildMatches, solveAssignments, maximumMatching, assembleAssignment, longestCommonFrameRun, diagnoseRange} from './match-parts.js';

function fieldDiff(actual, lock) {
  const mismatches = [];
  if (!actual || typeof actual !== 'object') return [{field: 'identity', expected: lock, actual: null}];
  for (const field of ['rate', 'channels', 'frames', 'sha256']) {
    if (lock[field] !== undefined && actual[field] !== lock[field])
      mismatches.push({field, expected: lock[field], actual: actual[field]});
  }
  if (Array.isArray(lock.channelOrder) &&
      (!Array.isArray(actual.channelOrder) || !bytesEqual(
        new TextEncoder().encode(actual.channelOrder.join('|')),
        new TextEncoder().encode(lock.channelOrder.join('|')))))
    mismatches.push({field: 'channelOrder', expected: lock.channelOrder, actual: actual.channelOrder});
  return mismatches;
}

function describeByteLocation(diffIndex, frameBytes) {
  if (diffIndex < 0) return null;
  return {
    byte: diffIndex,
    frame: Math.floor(diffIndex / frameBytes),
    channelSample: Math.floor((diffIndex % frameBytes) / 2),
    byteInSample: diffIndex % 2,
  };
}

export function verifyDelivery(input = {}) {
  const {credential, sourceBytes, wholeBytes, parts = [], referenceBytes, detectShared = true} = input;
  const report = {
    schema: 'fold-monitor/delivery-report',
    verdict: REASON.EVIDENCE_INCOMPLETE,
    verified: false,
    diagnosis: REASON.EVIDENCE_INCOMPLETE,
    reasons: [],
    labels: REASON_LABELS,
    credentialId: credential?.id ?? null,
    approved: credential?.approved ?? null,
    credential: {status: 'invalid', errors: []},
    source: {status: 'absent'},
    rebuild: {status: 'skipped'},
    reference: {status: 'absent'},
    whole: {status: 'absent'},
    parts: {status: 'absent', ranges: [], parts: [], assignments: [], attribution: 'none'},
    sharedRuns: [],
    rangeFindings: [],
    store: null,
    summary: '',
  };
  const fail = (code, extra = {}) => {
    report.verdict = 'failed';
    if (!report.reasons.includes(code)) report.reasons.push(code);
    report.diagnosis = report.reasons[0] ?? code;
    Object.assign(report, extra);
    return report;
  };

  // 1) 凭据自身有效性 -------------------------------------------------------
  const credErrors = validateCredential(credential);
  if (credErrors.length) {
    report.credential = {status: 'invalid', errors: credErrors};
    return fail(REASON.CREDENTIAL_INVALID, {
      summary: `凭据无效：${credErrors.join('；')}`,
    });
  }
  report.credential = {status: 'valid', errors: []};
  const ranges = credential.split.ranges;
  const cap = credential.split.paddingCapFrames;

  // 2) 原录音锁（采样率/声道顺序/PCM 帧/实际 PCM 身份）----------------------
  let sourcePcm = null;
  if (sourceBytes) {
    try {
      sourcePcm = readWavPcm(sourceBytes);
      const identity = pcmIdentityOf(sourceBytes);
      const mismatches = fieldDiff(identity, credential.source);
      report.source = mismatches.length
        ? {status: 'mismatch', identity, mismatches}
        : {status: 'match', identity};
    } catch (error) {
      report.source = {status: 'unparseable', error: error.message};
    }
  }

  // 3) 用当前规则 + 锁定配方重建获批 PCM ------------------------------------
  let rebuiltBytes = null;
  if (report.source.status === 'match') {
    try {
      const decoded = decodeWav(sourceBytes);
      const rendered = renderMix(decoded, credential.recipe);
      rebuiltBytes = encodeWav(rendered.samples, rendered.rate);
      const rebuiltIdentity = pcmIdentityOf(rebuiltBytes);
      const identityOk = rebuiltIdentity.sha256 === credential.approved.sha256 &&
        rebuiltIdentity.rate === credential.approved.rate &&
        rebuiltIdentity.frames === credential.approved.frames &&
        rebuiltIdentity.channels === credential.approved.channels;
      report.rebuild = identityOk
        ? {status: 'ok', gain: rendered.gain, identity: rebuiltIdentity}
        : {status: 'failed', gain: rendered.gain,
           expectedSha256: credential.approved.sha256, actualSha256: rebuiltIdentity.sha256};
      if (!identityOk) {
        const approvedRef = referenceBytes ? safePcm(referenceBytes) : null;
        if (approvedRef) {
          const diff = firstDifference(new Uint8Array(rebuiltBytes, 44), approvedRef.data);
          report.rebuild.firstDifference = describeByteLocation(diff, credential.approved.channels * 2);
        }
      }
    } catch (error) {
      report.rebuild = {status: 'failed', error: error.message};
    }
  } else if (sourceBytes) {
    report.rebuild = {status: 'skipped', reason: 'source_lock_not_matched'};
  }

  // 4) 可信参考 PCM：归档批准旧件优先，其次重建结果 --------------------------
  let reference = null;
  if (referenceBytes) {
    const ref = safePcm(referenceBytes);
    if (ref && sha256Hex(ref.data) === credential.approved.sha256) {
      reference = {data: ref.data, frameBytes: ref.frameBytes, source: 'archive'};
      report.reference = {status: 'trusted', source: 'archive'};
    } else {
      report.reference = {status: 'mismatch',
        error: ref ? '归档旧件 PCM 身份与凭据批准身份不一致' : '归档旧件无法解析'};
    }
  }
  if (!reference && report.rebuild.status === 'ok' && rebuiltBytes) {
    const ref = readWavPcm(rebuiltBytes);
    reference = {data: ref.data, frameBytes: ref.frameBytes, source: 'rebuild'};
    report.reference = {status: 'trusted', source: 'rebuild'};
  }

  // 5) 整件来件 -------------------------------------------------------------
  let wholePcm = null;
  if (wholeBytes) {
    try {
      wholePcm = readWavPcm(wholeBytes);
      const identity = pcmIdentityOf(wholeBytes);
      const match = identity.sha256 === credential.approved.sha256 &&
        identity.rate === credential.approved.rate && identity.frames === credential.approved.frames &&
        identity.channels === credential.approved.channels;
      report.whole = {status: match ? 'match' : 'mismatch', identity};
      if (!match && reference) {
        const diff = firstDifference(wholePcm.data, reference.data);
        report.whole.firstDifference = describeByteLocation(diff, wholePcm.frameBytes);
      }
    } catch (error) {
      report.whole = {status: 'unparseable', error: error.message};
    }
  }

  // 6) 无编号分件：解析 → 候选边 → 完美归属枚举 → 闭合重组 ------------------
  const partRecords = parts.map((p, i) => {
    const id = p.id ?? `P${i + 1}`;
    const name = p.name ?? p.fileName ?? id;
    try {
      return {id, name, bytes: p.bytes, pcm: readWavPcm(p.bytes)};
    } catch (error) {
      return {id, name, bytes: p.bytes, parseError: error.message};
    }
  });
  const partById = new Map(partRecords.map(p => [p.id, p]));

  if (partRecords.length) {
    const {matches, formatNotes} = buildMatches({credential, parts: partRecords, reference});
    const rangeIds = ranges.map(r => r.id);
    const partIds = partRecords.map(p => p.id);
    const solved = solveAssignments(matches, rangeIds, partIds);

    // 每个完整归属都重组一次并核对批准整体身份（歧义时各归属应殊途同归）。
    const closures = solved.assignments.map(assignment => {
      const data = assembleAssignment(assignment, partById, ranges);
      const assembledSha256 = sha256Hex(data);
      return {assignment, assembledSha256, closes: assembledSha256 === credential.approved.sha256, data};
    });
    const validClosures = closures.filter(c => c.closes);
    const attribution = validClosures.length > 1 ? 'ambiguous'
      : validClosures.length === 1 ? 'unique' : 'none';
    // 无完美归属时，用最大匹配标出仍可逐范围证明的健康范围。
    const maxMatch = maximumMatching(matches, rangeIds);
    const perfect = validClosures.length > 0;

    report.parts = {
      status: validClosures.length ? 'verified' : 'mismatch',
      partCount: partRecords.length,
      paddingCapFrames: cap,
      formatNotes,
      matches: matches.map(m => ({rangeId: m.rangeId, partId: m.partId, partName: m.partName,
        alignmentCount: m.alignments.length,
        alignments: m.alignments.map(a => ({headPad: a.headPad, tailPad: a.tailPad}))})),
      assignments: validClosures.map(c => ({
        pairs: c.assignment.map(m => ({rangeId: m.rangeId, partId: m.partId, partName: m.partName,
          headPad: m.alignments[0].headPad, tailPad: m.alignments[0].tailPad,
          alignmentCount: m.alignments.length})),
        assembledSha256: c.assembledSha256,
      })),
      attribution,
      perfect,
      maxMatchingSize: maxMatch.size,
      rangeCount: ranges.length,
      assignmentCount: solved.assignments.length,
      truncated: solved.truncated,
      assembledSha256: validClosures[0]?.assembledSha256 ?? null,
    };

    // 逐范围结论与无法证明时的就近诊断。
    report.parts.ranges = ranges.map(range => {
      const rangeMatches = matches.filter(m => m.rangeId === range.id);
      const inPerfect = perfect && validClosures.some(c => c.assignment.some(m => m.rangeId === range.id));
      const maxCovered = !perfect && maxMatch.matchByRange.has(range.id);
      const proven = inPerfect || maxCovered;
      const row = {
        id: range.id, start: range.start, end: range.end, frames: range.end - range.start,
        status: proven ? 'proven' : 'unproven',
        proofBasis: inPerfect ? (attribution === 'ambiguous' ? 'perfect-assignment-ambiguous' : 'perfect-assignment')
          : maxCovered ? 'maximum-matching' : null,
        candidates: rangeMatches.map(m => ({partId: m.partId, partName: m.partName,
          alignmentCount: m.alignments.length,
          alignments: m.alignments.map(a => ({headPad: a.headPad, tailPad: a.tailPad}))})),
        assigned: null,
        diagnosis: null,
      };
      const chosen = validClosures[0]?.assignment.find(m => m.rangeId === range.id)
        ?? maxMatch.matchByRange.get(range.id) ?? null;
      if (chosen) row.assigned = {partId: chosen.partId, partName: chosen.partName,
        headPad: chosen.alignments[0].headPad, tailPad: chosen.alignments[0].tailPad,
        alignmentCount: chosen.alignments.length};
      if (!proven) {
        row.diagnosis = diagnoseRange(range, partRecords, reference, cap);
      }
      return row;
    });

    // 两件部分相同：在可解析分件之间找最长连续相同帧段。
    if (detectShared) {
      const parsed = partRecords.filter(p => p.pcm);
      for (let i = 0; i < parsed.length; i++) {
        for (let j = i + 1; j < parsed.length; j++) {
          const run = longestCommonFrameRun(parsed[i].pcm, parsed[j].pcm);
          if (run && run.frames >= 32)
            report.sharedRuns.push({partA: parsed[i].id, nameA: parsed[i].name,
              partB: parsed[j].id, nameB: parsed[j].name, ...run});
        }
      }
      report.sharedRuns.sort((a, b) => b.frames - a.frames);
    }

    if (validClosures.length) {
      report.verifiedWav = wrapPcmWav({
        rate: credential.approved.rate, channels: credential.approved.channels,
        data: validClosures[0].data,
      });
    }
  }

  // 7) 峰值限额复测（信息项；PCM 身份一致即意味着与批准成品同峰）。
  const peakCheck = {
    limitAmplitude: credential.limits?.ceilingAmplitude ?? null,
    protect: credential.limits?.protect ?? null,
    approvedPeak: credential.approved.peak ?? null,
    incomingPeak: null,
    withinLimit: null,
  };
  if (wholePcm) peakCheck.incomingPeak = pcmPeakFromData(wholePcm.data, wholePcm.frameBytes);
  else if (report.verifiedWav) {
    const verifiedPcm = readWavPcm(report.verifiedWav);
    peakCheck.incomingPeak = pcmPeakFromData(verifiedPcm.data, verifiedPcm.frameBytes);
  }
  if (peakCheck.limitAmplitude != null && peakCheck.incomingPeak)
    peakCheck.withinLimit = peakCheck.incomingPeak.peakAmplitude <= peakCheck.limitAmplitude + 1e-9;
  report.peakCheck = peakCheck;

  // 8) 汇总结论与三级分类 ---------------------------------------------------
  const hasWhole = !!wholeBytes;
  const hasParts = partRecords.length > 0;
  const sourceProblem = sourceBytes && report.source.status !== 'match';
  const rebuildProblem = report.source.status === 'match' && report.rebuild.status === 'failed';

  const rangeFindings = report.parts.ranges
    .filter(r => r.status === 'unproven')
    .map(r => ({rangeId: r.id, start: r.start, end: r.end, frames: r.frames,
      reason: REASON.INCOMING_MISMATCH, detail: r.diagnosis}));
  report.rangeFindings = rangeFindings;

  if (!hasWhole && !hasParts) {
    return fail(REASON.EVIDENCE_INCOMPLETE, {
      summary: '未提交整件 WAV 或分件，无法核验。',
    });
  }

  // 源锁问题优先：源被换时，配方链与参考重建都不可信。
  if (sourceProblem) {
    const code = REASON.SOURCE_MISMATCH;
    report.reasons.push(code);
    report.diagnosis = code;
    report.verdict = 'failed';
    const sourceDetail = report.source.status === 'unparseable'
      ? `原录音无法解析（${report.source.error}）`
      : `${report.source.mismatches.length} 项锁字段不一致（${report.source.mismatches.map(m => m.field).join('、')}）`;
    report.summary = `源不符：${sourceDetail}。需换回凭据锁定的原录音。`;
    // 即使源有问题，也保留来件层面的观察供混音师判断成品是否恰好仍为批准件。
    if (hasWhole && report.whole.status === 'match')
      report.summary += '（注：整件 PCM 本身与批准身份一致，但源锁未通过，不能完成完整核验。）';
    if (hasParts && report.parts.status === 'verified')
      report.summary += '（注：分件重组仍可还原批准 PCM，但源锁未通过。）';
    return report;
  }

  // 源一致但当前规则重建不出获批 PCM：配方落错/规则漂移。
  if (rebuildProblem) {
    const code = REASON.RECIPE_UNBUILDABLE;
    report.reasons.push(code);
    report.diagnosis = code;
    report.verdict = 'failed';
    report.summary = `当前规则不能用锁定配方重建获批 PCM：${report.rebuild.error ??
      `重建指纹 ${report.rebuild.actualSha256?.slice(0, 12)}… 与批准 ${report.rebuild.expectedSha256?.slice(0, 12)}… 不一致`}。应核对凭据锁定的矩阵/延迟/静音/折叠/峰值限额是否落错。`;
    if (hasWhole && report.whole.status === 'match')
      report.summary += '（来件与批准身份一致，问题在配方/规则链。）';
    return report;
  }

  // 来件层面的核验。
  const wholeOk = hasWhole && report.whole.status === 'match';
  const wholeBad = hasWhole && report.whole.status !== 'match';
  const partsOk = hasParts && report.parts.status === 'verified';
  const partsBad = hasParts && !partsOk;

  const deliveryOk = (!hasWhole || wholeOk) && (!hasParts || partsOk);
  // 整件模式按契约必须同时交原录音；分件模式允许只交分件（凭据身份为信任锚）。
  const chainComplete = hasWhole
    ? report.source.status === 'match' && report.rebuild.status === 'ok'
    : (!sourceBytes || (report.source.status === 'match' && report.rebuild.status === 'ok'));

  if (deliveryOk && chainComplete) {
    report.verdict = 'verified';
    report.verified = true;
    report.diagnosis = REASON.VERIFIED;
    report.reasons = [REASON.VERIFIED];
    if (hasWhole && !report.verifiedWav) report.verifiedWav = wholeBytes;
    const mode = hasWhole ? '原录音 + 整件 WAV' : '无编号分件';
    const ambiguity = hasParts && report.parts.attribution === 'ambiguous'
      ? `；归属存在 ${report.parts.assignments.length} 种可行对应（歧义已保留，各归属均还原同一获批成品）` : '';
    report.summary = `完整核验通过（${mode}）：源锁、锁定配方重建与批准 PCM 身份一致${ambiguity}，成品可进入当前试听。`;
    return report;
  }

  // 来件 PCM 本身与批准一致，但证据链缺环（典型：整件模式未交原录音）。
  if (deliveryOk && !chainComplete) {
    return fail(REASON.EVIDENCE_INCOMPLETE, {
      summary: hasWhole
        ? '整件 PCM 与批准身份一致，但整件模式还需提交凭据锁定的原录音以完成源锁与配方重建链核验，证据不完整。'
        : '来件可还原批准成品，但随附原录音未通过锁定或配方重建未完成，证据链不完整。',
    });
  }

  // 来件不符（或证据链不完整）。
  const code = REASON.INCOMING_MISMATCH;
  report.reasons.push(code);
  report.diagnosis = code;
  report.verdict = 'failed';
  const details = [];
  if (wholeBad) {
    if (report.whole.status === 'unparseable') details.push(`整件 WAV 无法解析（${report.whole.error}）`);
    else {
      const loc = report.whole.firstDifference ? `，首个差异在第 ${report.whole.firstDifference.frame} 帧第 ${report.whole.firstDifference.channelSample} 样点` : '';
      details.push(`整件 PCM 与批准身份不一致${loc}`);
    }
  }
  if (partsBad) {
    const unproven = report.parts.ranges.filter(r => r.status === 'unproven').map(r => r.id).join('、');
    details.push(`${report.parts.ranges.length - report.parts.ranges.filter(r => r.status === 'unproven').length}/${report.parts.ranges.length} 个范围获证明` +
      (unproven ? `，无法证明：${unproven}` : ''));
  }
  if (!chainComplete && !sourceProblem && !rebuildProblem)
    details.push('配方重建链未完成');
  report.summary = `来件不符：${details.join('；') || '来件未通过身份核验'}。失败件不得进入当前试听，保留旧件。`;
  return report;
}

function safePcm(bytes) {
  try { return readWavPcm(bytes); } catch { return null; }
}

// 供浏览器/CLI 取得某次通过核验的可试听 WAV（report.verifiedWav 已由主流程附带）。
export function verifiedWavFromReport(report) {
  return report?.verifiedWav ?? null;
}

export {CREDENTIAL_SCHEMA};
