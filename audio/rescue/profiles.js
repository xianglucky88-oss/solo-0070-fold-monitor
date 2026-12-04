// 录机两种已知固件的整批尾部写入配置。
// 同一批停电录音只可能使用其中一种；场记按批次给出可接受的有限配置。
function sizeRule(rule, size) {
  if (Array.isArray(rule)) return rule.includes(size);
  if (typeof rule === 'function') return rule(size);
  if (rule && typeof rule === 'object') {
    if (Array.isArray(rule.sizes)) return rule.sizes.includes(size);
    const step = rule.step ?? 1;
    return size >= rule.min && size <= rule.max && (size - rule.min) % step === 0;
  }
  return false;
}

export const writeProfiles = [
  {
    id: 'A',
    title: '固件 A：RIFF 标准填充，尾部追加 LIST/INFO',
    // 奇数长度块后补一个 0x00 填充字节。
    padding: 'riff',
    // 各附加块允许的实际载荷长度（不含块头与填充）。
    ancillary: {
      junk: {min: 0, max: 4096, step: 1},
      LIST: {min: 4, max: 4096, step: 1},
      'id3 ': {min: 0, max: 4096, step: 1},
    },
    // data 块声明长度是计划整段长度；停电后实际字节可能更短，允许仅末尾 data 块截断。
    dataDeclared: 'planned',
    // 固件 A 可能分多次写数据：允许 data 之后再出现附加块、fmt 与更多 data。
    multipleData: true,
  },
  {
    id: 'B',
    title: '固件 B：无填充，junk 仅固定长度，LIST 长度受限',
    // 奇数长度块后不补字节，下一块直接跟在奇偏移上。
    padding: 'none',
    ancillary: {
      junk: [16, 32, 64, 128, 256],
      LIST: {min: 8, max: 4096, step: 4},
    },
    dataDeclared: 'planned',
    // 固件 B 一次成型：只允许唯一一个 data 块，其后即文件/RIFF 末端。
    multipleData: false,
  },
];

export function profileById(id) {
  const profile = writeProfiles.find(item => item.id === id);
  if (!profile) throw Error(`未知写入配置 ${String(id)}。`);
  return profile;
}

export function allowsAncillary(profile, name, size) {
  const rule = profile.ancillary[name];
  return rule !== undefined && sizeRule(rule, size);
}

export function padAfter(profile, size) {
  return profile.padding === 'riff' ? (size & 1) : 0;
}
