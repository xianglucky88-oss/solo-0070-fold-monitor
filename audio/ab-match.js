// A/B 电平匹配：只计算试听增益，绝不修改交付波形或下载结果。
export function normalizeReferenceRange(range, frameCount) {
  if (!range || typeof range !== 'object') throw new Error('请圈选电平匹配参照段。');
  const startFrame = Number.isInteger(range.startFrame) ? range.startFrame : Number(range.start);
  const endFrame = Number.isInteger(range.endFrame) ? range.endFrame : Number(range.end);
  if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame)) {
    throw new Error('参照段起止样点必须是整数。');
  }
  if (!Number.isInteger(frameCount) || frameCount <= 0) throw new Error('源素材帧数无效。');
  if (startFrame < 0 || endFrame > frameCount || startFrame >= endFrame) {
    throw new Error('参照段必须在源素材范围内，且起点早于终点。');
  }
  return {startFrame, endFrame, frames: endFrame - startFrame};
}

//  pooled mean square：参照段内每个交付声道、每个样点都参与，
// 因而单声道与立体声版本可以按各自交付声道数统一比较。
export function referenceEnergy(channels, range, frameCountHint) {
  const frameCount = frameCountHint ?? channels?.[0]?.length;
  const selection = normalizeReferenceRange(range, frameCount);
  if (!Array.isArray(channels) || channels.length === 0) throw new Error('缺少可计算电平的交付声道。');

  let squareSum = 0;
  let sampleCount = 0;
  for (const channel of channels) {
    if (!ArrayBuffer.isView(channel) || typeof channel.length !== 'number') {
      throw new Error('交付声道数据无效。');
    }
    if (channel.length < selection.endFrame) {
      throw new Error('交付版本长度不足以覆盖用户圈选的源素材参照段。');
    }
    for (let frame = selection.startFrame; frame < selection.endFrame; frame++) {
      const sample = channel[frame];
      if (!Number.isFinite(sample)) throw new Error('参照段包含无效样点。');
      squareSum += sample * sample;
    }
    sampleCount += selection.frames;
  }
  const meanSquare = squareSum / sampleCount;
  return {meanSquare, rms: Math.sqrt(meanSquare), ...selection};
}

export function planLevelMatch(confirmedVersion, candidateVersion, range) {
  if (!confirmedVersion?.samples || !candidateVersion?.samples) {
    throw new Error('确认版和候选版都必须先渲染。');
  }
  const sourceFrameCount = Math.min(
    ...confirmedVersion.samples.map(ch => ch.length),
    ...candidateVersion.samples.map(ch => ch.length),
  );
  const selection = normalizeReferenceRange(range, sourceFrameCount);
  const confirmed = referenceEnergy(confirmedVersion.samples, selection);
  const candidate = referenceEnergy(candidateVersion.samples, selection);

  const gains = {confirmed: 1, candidate: 1};
  let action = 'equal';
  let message = '两版参照段有效电平一致，无需衰减；电平匹配只作用于试听。';

  const confirmedSilent = confirmed.meanSquare === 0;
  const candidateSilent = candidate.meanSquare === 0;
  if (confirmedSilent || candidateSilent) {
    action = 'unmatched-silent';
    if (confirmedSilent && candidateSilent) {
      message = '参照段中确认版与候选版均为全静音，无法计算电平匹配；两版均按原电平试听。';
    } else if (confirmedSilent) {
      message = '参照段中确认版一侧全静音，无法匹配；两版均按原电平试听。';
    } else {
      message = '参照段中候选版一侧全静音，无法匹配；两版均按原电平试听。';
    }
  } else if (confirmed.meanSquare > candidate.meanSquare) {
    gains.confirmed = Math.sqrt(candidate.meanSquare / confirmed.meanSquare);
    action = 'attenuate-confirmed';
    message = `参照段确认版有效电平较高，仅将确认版试听衰减至候选版电平（${(20 * Math.log10(gains.confirmed)).toFixed(1)} dB）；候选版保持原电平。匹配不改变下载文件。`;
  } else if (candidate.meanSquare > confirmed.meanSquare) {
    gains.candidate = Math.sqrt(confirmed.meanSquare / candidate.meanSquare);
    action = 'attenuate-candidate';
    message = `参照段候选版有效电平较高，仅将候选版试听衰减至确认版电平（${(20 * Math.log10(gains.candidate)).toFixed(1)} dB）；确认版保持原电平。匹配不改变下载文件。`;
  }

  return {
    range: selection,
    energies: {confirmed, candidate},
    gains,
    action,
    message,
    // 便于 UI 和检查判断是否真的施加了匹配衰减。
    auditionOnly: true,
  };
}
