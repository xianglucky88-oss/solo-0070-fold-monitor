// 仅供 tools/preview-check.js 在内存中构造停电批次；不写入工作区。
let seed = 9070;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

export function putTag(view, offset, text) {
  for (let i = 0; i < 4; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

export function pcm16(frames, channels = 2, rate = 16000) {
  const alignment = channels * 2;
  const bytes = new ArrayBuffer(44 + frames * alignment);
  const view = new DataView(bytes);
  putTag(view, 0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  putTag(view, 8, 'WAVE');
  putTag(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * alignment, true);
  view.setUint16(32, alignment, true);
  view.setUint16(34, 16, true);
  putTag(view, 36, 'data');
  view.setUint32(40, frames * alignment, true);
  for (let f = 0; f < frames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const value = Math.round((rnd() * 2 - 1) * 24000);
      view.setInt16(44 + f * alignment + 2 * ch, value, true);
    }
  }
  return {bytes, view, rate, channels, alignment, dataStart: 44};
}

function concat(parts) {
  const total = parts.reduce((n, part) => n + part.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(new Uint8Array(part), pos);
    pos += part.byteLength;
  }
  return out.buffer;
}

function riffWrap(body, declaredExtra = 0) {
  const bytes = new ArrayBuffer(12 + body.byteLength);
  const view = new DataView(bytes);
  putTag(view, 0, 'RIFF');
  view.setUint32(4, body.byteLength + 4 + declaredExtra, true);
  putTag(view, 8, 'WAVE');
  new Uint8Array(bytes).set(new Uint8Array(body), 12);
  return bytes;
}

// 按填充习惯把块清单组装成 WAVE 体，并记录每个块的起点与块结束位置。
function assemble(items, padding) {
  const parts = [];
  const layout = [];
  let pos = 12;
  for (const item of items) {
    const declared = item.declared ?? item.payload.byteLength;
    const head = new ArrayBuffer(8);
    const hv = new DataView(head);
    putTag(hv, 0, item.name);
    hv.setUint32(4, declared, true);
    parts.push(head, item.payload);
    const entry = {...item, at: pos, end: pos + 8 + item.payload.byteLength, declared};
    pos = entry.end;
    const pad = padding === 'riff' ? (item.payload.byteLength & 1) : 0;
    if (pad) {
      parts.push(new ArrayBuffer(1));
      pos += 1;
    }
    entry.next = pos;
    layout.push(entry);
  }
  return {body: concat(parts), layout};
}

export function junkPayload(size) {
  return new ArrayBuffer(size);
}

export function fmtPayload(channels = 2, rate = 16000) {
  const payload = new ArrayBuffer(16);
  const view = new DataView(payload);
  const alignment = channels * 2;
  view.setUint16(0, 1, true);
  view.setUint16(2, channels, true);
  view.setUint32(4, rate, true);
  view.setUint32(8, rate * alignment, true);
  view.setUint16(12, alignment, true);
  view.setUint16(14, 16, true);
  return payload;
}

// 顶层歧义：junk + fmt + data(短且完整) + data(真实长段)。
// 固件 A 允许多 data，把短 data 当中间块，最终交付从第二个 data 起、长度更长；
// 固件 B 单 data 习惯，第一个 data 声明完整即收尾，交付更短。两种解释都样点对齐且合法。
export function buildAmbiguousFile({frames, channels, rate, junkSize, fakeFrames}) {
  const base = pcm16(frames, channels, rate);
  const alignment = channels * 2;
  const realAudio = base.bytes.slice(44);
  const fakeAudio = realAudio.slice(0, fakeFrames * alignment);
  const items = [
    {name: 'junk', payload: junkPayload(junkSize)},
    {name: 'fmt ', payload: fmtPayload(channels, rate)},
    {name: 'data', payload: fakeAudio, declared: fakeAudio.byteLength},
    {name: 'data', payload: realAudio, declared: realAudio.byteLength},
  ];
  const {body, layout} = assemble(items, 'riff');
  const bytes = riffWrap(body, 0);
  const dataLayout = layout.filter(item => item.name === 'data');
  return {
    bytes,
    offsets: {
      junkEnd: layout[0].next,
      shortDataStart: dataLayout[0].at + 8,
      realDataStart: dataLayout[1].at + 8,
      shortDataEnd: dataLayout[0].next,
      realDataEnd: dataLayout[1].next,
    },
    base,
  };
}

// 构造仅「junk + fmt + data」的文件（固件 B 风格，可无填充）。
export function buildJunkFile({frames, channels, rate, padding, junkSize, cutBytes = 0}) {
  const base = pcm16(frames, channels, rate);
  const fullAudio = base.bytes.slice(44);
  const presentAudio = cutBytes ? fullAudio.slice(0, fullAudio.byteLength - cutBytes) : fullAudio;
  const items = [
    {name: 'junk', payload: junkPayload(junkSize)},
    {name: 'fmt ', payload: fmtPayload(channels, rate)},
    {name: 'data', payload: presentAudio, declared: fullAudio.byteLength},
  ];
  const {body, layout} = assemble(items, padding);
  const bytes = riffWrap(body, cutBytes);
  const find = name => layout.find(item => item.name === name);
  const data = find('data');
  return {
    bytes,
    offsets: {
      junkEnd: find('junk').next,
      fmtEnd: find('fmt ').next,
      dataStart: data.at + 8,
    },
    base,
  };
}
