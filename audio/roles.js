import {layouts} from './layouts.js';

// 按帧内实际槽位解释供应商交来的角色标签，并合并收片员的已确认锚点。
// 可信标签：槽位上唯一且属于本布置的角色。
// 疑点标签：缺失/空白、不在本布置内、同一标签落在多个槽位（相互冲突）。
// 确认 {slot, role, frame, anchorSlot}：把不明槽位标记到一处已确认角色的源帧试听锚点。

export function slotReports(layoutName, labels, confirmations = []) {
  const layout = layouts[layoutName];
  if (!layout) throw Error('未知声道布置。');
  const count = layout.length;
  if (!Array.isArray(labels) || labels.length !== count) throw Error('角色标签需要与槽位一一对应。');

  const known = new Set(layout);
  const counts = new Map();
  for (const raw of labels) {
    const label = String(raw ?? '').trim();
    if (label && known.has(label)) counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  const records = labels.map((raw, slot) => {
    const label = String(raw ?? '').trim();
    let status = 'unknown';
    let role = null;
    if (!label) status = 'missing';
    else if (!known.has(label)) status = 'foreign';
    else if (counts.get(label) > 1) status = 'conflict';
    else { status = 'trusted'; role = label; }
    return {slot, label, role, status};
  });

  // 可信标签先固定槽位；冲突/缺失/外来标签都不占有角色。
  const fixed = new Map();   // slot -> role
  const owner = new Map();   // role -> slot
  for (const record of records) if (record.status === 'trusted') {
    fixed.set(record.slot, record.role);
    owner.set(record.role, record.slot);
  }
  const accepted = [];
  for (const confirmation of confirmations) {
    const note = checkConfirmation(confirmation, count, known, records, fixed, owner);
    if (note) { accepted.push({...confirmation, valid: false, note}); continue; }
    fixed.set(confirmation.slot, confirmation.role);
    owner.set(confirmation.role, confirmation.slot);
    accepted.push({...confirmation, valid: true, note: null});
  }

  // 消去推断：优先按槽位自身标签证据配对；冲突标签在对手被确认消化后成为唯一可行配对。
  // 没有标签证据时，仅在恰好一个空槽对一个剩余角色的情况下按消去法落位；
  // 多个空槽没有证据则保持歧义，等待收片员确认（无关空角色的次序不阻拦交付）。
  const remainingSlots = [];
  for (let slot = 0; slot < count; slot++) if (!fixed.has(slot)) remainingSlots.push(slot);
  const remainingRoles = layout.filter(role => !owner.has(role));
  const inferred = new Map();
  if (remainingSlots.length === remainingRoles.length && remainingSlots.length > 0) {
    const freeSlots = new Set(remainingSlots);
    for (const role of remainingRoles) {
      const candidates = remainingSlots.filter(slot => {
        if (!freeSlots.has(slot) || records[slot].label !== role) return false;
        if (records[slot].status !== 'conflict') return true;
        return !records.some(other => other.slot !== slot &&
          freeSlots.has(other.slot) && other.label === role);
      });
      if (candidates.length !== 1) { inferred.clear(); break; }
      inferred.set(candidates[0], role);
      freeSlots.delete(candidates[0]);
    }
    if (inferred.size !== remainingSlots.length && remainingSlots.length === 1) {
      inferred.clear();
      inferred.set(remainingSlots[0], remainingRoles[0]);
    } else if (inferred.size !== remainingSlots.length) {
      inferred.clear();
    }
  }

  for (const record of records) {
    if (fixed.has(record.slot)) {
      record.role = fixed.get(record.slot);
      record.status = records[record.slot].status === 'trusted' ? 'trusted'
        : accepted.some(c => c.valid && c.slot === record.slot) ? 'confirmed' : record.status;
    } else if (inferred.has(record.slot)) {
      record.role = inferred.get(record.slot);
      record.status = 'inferred';
    }
  }

  const roleToSlot = new Map();
  for (const [slot, role] of fixed) roleToSlot.set(role, slot);
  for (const [slot, role] of inferred) roleToSlot.set(role, slot);
  return {layout: layoutName, slots: records, roleToSlot, confirmations: accepted,
    ambiguousSlots: remainingSlots.filter(slot => !inferred.has(slot))};
}

function checkConfirmation(confirmation, count, known, records, fixed, owner) {
  if (!confirmation || !Number.isInteger(confirmation.slot) || confirmation.slot < 0 || confirmation.slot >= count)
    return '确认指向的槽位不存在。';
  if (!known.has(confirmation.role)) return '确认的角色不属于本布置。';
  if (!Number.isInteger(confirmation.frame) || confirmation.frame < 0) return '试听锚点帧必须是非负整数。';
  if (records[confirmation.slot].status === 'trusted') return '该槽位已有可信标签，无需确认。';
  if (fixed.has(confirmation.slot)) return '该槽位已有确认角色。';
  if (owner.has(confirmation.role)) return '该角色已由其他槽位确认或可信标签占用。';
  if (!Number.isInteger(confirmation.anchorSlot) || confirmation.anchorSlot < 0 || confirmation.anchorSlot >= count)
    return '试听锚点需要指向一个已确认角色的源帧槽位。';
  const anchorRole = fixed.get(confirmation.anchorSlot) ??
    (records[confirmation.anchorSlot].status === 'conflict' ? records[confirmation.anchorSlot].label : undefined);
  if (anchorRole === undefined) return '试听锚点的参考槽位尚无已确认角色。';
  if (anchorRole !== confirmation.role) return '试听锚点的参考角色与确认角色不一致。';
  return null;
}

// 只有输出会用到的角色（非静音且系数不全为零的路由）都唯一指向各自槽位时才可替换。
export function resolution(layoutName, labels, confirmations, routes) {
  const report = slotReports(layoutName, labels, confirmations);
  const required = new Set((routes ?? [])
    .filter(route => route && !route.muted && route.gains.some(gain => gain !== 0))
    .map(route => route.role ?? route.channel));
  const unresolved = [...required].filter(role => !report.roleToSlot.has(role));
  return {...report, required: [...required], unresolved, ready: unresolved.length === 0};
}

// 按裁决把新源重排回布置的规范槽位顺序；不修改原始采样，源时轴逐帧保持。
export function remapSource(source, report) {
  const layout = layouts[report.layout];
  const samples = layout.map(role => {
    const slot = report.roleToSlot.get(role);
    if (slot === undefined) throw Error(`角色 ${role} 仍有歧义，无法接回旧混音。`);
    return source.samples[slot];
  });
  return {...source, samples};
}
