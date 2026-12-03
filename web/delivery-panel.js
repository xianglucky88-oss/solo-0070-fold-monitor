// 浏览器端交件凭据核验面板：读取凭据与来件，调用与 Node CLI 相同的核心核验，
// 展示三级分类、逐范围证明、归属歧义与部分相同证据；只有完整核验通过的成品
// 才启用试听并更新“当前试听槽”，失败时保留上一件。
import {verifyDelivery} from '../audio/delivery/verify.js';
import {REASON_LABELS} from '../audio/delivery/pcm.js';
import {createCredential, buildApprovedWav} from '../audio/delivery/credential.js';
import {decodeWav} from '../audio/decode.js';
import {listen} from './audition.js';

const $ = id => document.getElementById(id);
let registeredIssuer = null;
let lastVerified = null; // {label, wav}
let currentSlotLabel = '尚无核验通过的交件';

export function registerDeliveryIssuer(fn) { registeredIssuer = fn; }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function shortHash(hash) { return typeof hash === 'string' ? `${hash.slice(0, 12)}…` : '—'; }

function badge(status) {
  const map = {
    match: ['ok', '一致'], ok: ['ok', '可重建'], trusted: ['ok', '可信参考'], valid: ['ok', '有效'],
    verified: ['ok', '通过'], proven: ['ok', '已证明'], unique: ['ok', '唯一归属'],
    ambiguous: ['warn', '归属歧义'],
    mismatch: ['bad', '不符'], failed: ['bad', '失败'], unparseable: ['bad', '无法解析'],
    invalid: ['bad', '无效'], absent: ['muted', '未提供'], skipped: ['muted', '跳过'],
    none: ['bad', '无可行归属'],
  };
  const [cls, text] = map[status] ?? ['muted', status];
  return el('span', `dc-badge dc-badge-${cls}`, text);
}

function card(title, status, ...children) {
  const box = el('div', 'dc-card');
  const head = el('div', 'dc-card-head');
  head.append(el('h3', null, title), badge(status));
  box.append(head, ...children);
  return box;
}

function kv(label, value) {
  const row = el('div', 'dc-kv');
  row.append(el('span', 'dc-kv-label', label), el('span', 'dc-kv-value', value));
  return row;
}

function renderReport(report, inputSummary) {
  const root = $('dc-report');
  root.replaceChildren();
  const ok = report.verified;
  const banner = el('div', `dc-banner dc-banner-${ok ? 'ok' : 'fail'}`);
  banner.append(el('div', 'dc-banner-title',
    `${ok ? '核验通过' : '核验未通过'} · ${REASON_LABELS[report.diagnosis] ?? report.diagnosis}`));
  banner.append(el('p', null, report.summary));
  if (inputSummary) banner.append(el('p', 'dc-inputs', inputSummary));
  root.append(banner);

  // 证据链三张卡。
  const chain = el('div', 'dc-cards');
  const s = report.source;
  const sourceChildren = [];
  if (s.status === 'match') {
    sourceChildren.push(kv('采样率', `${s.identity.rate} Hz`));
    sourceChildren.push(kv('声道顺序', s.identity.channelOrder.join(' / ')));
    sourceChildren.push(kv('PCM 帧', String(s.identity.frames)));
    sourceChildren.push(kv('PCM 身份', shortHash(s.identity.sha256)));
  } else if (s.status === 'mismatch') {
    for (const m of s.mismatches)
      sourceChildren.push(kv(`字段 ${m.field}`, `锁定 ${Array.isArray(m.expected) ? m.expected.join('/') : m.expected}；来件 ${Array.isArray(m.actual) ? m.actual.join('/') : m.actual}`));
  } else if (s.status === 'unparseable') sourceChildren.push(kv('错误', s.error));
  else sourceChildren.push(el('p', 'dc-muted', '未提交原录音（分件模式可以只交分件）。'));
  chain.append(card('① 原录音锁', s.status, ...sourceChildren));

  const r = report.rebuild;
  const rebuildChildren = [];
  if (r.status === 'ok') {
    rebuildChildren.push(kv('重建指纹', shortHash(r.identity.sha256)));
    rebuildChildren.push(kv('保护增益', String(r.gain)));
  } else if (r.status === 'failed') {
    rebuildChildren.push(kv('错误', r.error ?? '重建 PCM 与批准身份不一致'));
    if (r.expectedSha256) rebuildChildren.push(kv('批准指纹', shortHash(r.expectedSha256)));
    if (r.actualSha256) rebuildChildren.push(kv('重建指纹', shortHash(r.actualSha256)));
  } else rebuildChildren.push(el('p', 'dc-muted', r.reason === 'source_lock_not_matched' ? '源锁未通过，跳过配方重建。' : '无源录音，未执行重建。'));
  chain.append(card('② 锁定配方重建', r.status, ...rebuildChildren));

  // ③ 批准成品实际 PCM 身份 + 整件来件比对。
  const approved = report.approved ?? {};
  const approvedChildren = [
    kv('批准格式', `${approved.rate ?? '—'} Hz · ${(approved.channelOrder ?? []).join('/') || '—'} · ${approved.frames ?? '—'} 帧`),
    kv('批准 PCM 身份', shortHash(approved.sha256)),
    kv('整件状态', report.whole.status === 'match' ? '与批准 PCM 身份一致'
      : report.whole.status === 'mismatch' ? '与批准 PCM 身份不一致'
      : report.whole.status === 'unparseable' ? `无法解析：${report.whole.error}` : '未提交整件'),
  ];
  if (report.whole.firstDifference)
    approvedChildren.push(kv('整件首个差异', `第 ${report.whole.firstDifference.frame} 帧 · 第 ${report.whole.firstDifference.channelSample} 样点`));
  if (report.parts?.assembledSha256)
    approvedChildren.push(kv('分件重组身份', shortHash(report.parts.assembledSha256)));
  if (report.peakCheck?.incomingPeak) {
    const pk = report.peakCheck.incomingPeak;
    approvedChildren.push(kv('来件样点峰值', `${pk.peakInt16}/32768（第 ${pk.frame} 帧·声道 ${pk.channel}）` +
      (report.peakCheck.withinLimit === false ? ' · 超限额' : ' · 限额内')));
  }
  chain.append(card('③ 批准成品身份', report.whole.status === 'absent' ? 'valid' : report.whole.status,
    ...approvedChildren));
  root.append(chain);

  // 分件覆盖表。
  const p = report.parts;
  if (p && p.ranges.length) {
    const box = el('div', 'dc-card dc-wide');
    box.append(el('h3', null, `④ 批准范围覆盖（${p.maxMatchingSize}/${p.rangeCount} 可证明 · 填充上限 ${p.paddingCapFrames} 帧/边）`));
    const table = el('table', 'dc-table');
    const thead = el('thead');
    const headRow = el('tr');
    for (const h of ['范围', '帧区间', '状态', '证明依据', '归属分件', '首尾裁零帧', '就近诊断'])
      headRow.append(el('th', null, h));
    thead.append(headRow); table.append(thead);
    const tbody = el('tbody');
    for (const row of p.ranges) {
      const tr = el('tr', row.status === 'proven' ? 'dc-row-ok' : 'dc-row-bad');
      tr.append(el('td', null, row.id));
      tr.append(el('td', 'dc-num', `[${row.start}, ${row.end}) · ${row.frames}`));
      const st = el('td'); st.append(badge(row.status)); tr.append(st);
      tr.append(el('td', 'dc-small', row.proofBasis ?? '—'));
      tr.append(el('td', 'dc-small', row.assigned ? `${row.assigned.partName}${row.assigned.alignmentCount > 1 ? `（${row.assigned.alignmentCount} 种裁齐）` : ''}` : '—'));
      tr.append(el('td', 'dc-num', row.assigned ? `${row.assigned.headPad} / ${row.assigned.tailPad}` : '—'));
      const diag = el('td', 'dc-small');
      if (row.diagnosis) {
        const d = row.diagnosis;
        diag.textContent = d.kind === 'modified'
          ? `${d.partName}：末样点类改动 @ 全件第 ${d.globalFirstFrame} 帧/声道样点 ${d.firstSampleInFrame}`
          : `${d.partName}：长度不相容（Δ=${d.lengthDelta} 帧）`;
      } else diag.textContent = '—';
      tr.append(diag);
      tbody.append(tr);
    }
    table.append(tbody); box.append(table);

    if (p.formatNotes?.length) {
      const ul = el('ul', 'dc-notes');
      for (const n of p.formatNotes) ul.append(el('li', null, `格式不符：${n.partName} — ${n.issue}`));
      box.append(ul);
    }

    // 全部完整归属（歧义保留）。
    if (p.assignments.length) {
      const amb = el('div', `dc-attributions dc-attributions-${p.attribution}`);
      amb.append(el('h4', null, p.attribution === 'ambiguous'
        ? `归属歧义：保留 ${p.assignments.length} 种可行归属（均还原同一获批成品）`
        : `唯一归属（${p.assignments.length} 个完整方案）`));
      p.assignments.forEach((a, i) => {
        const line = el('div', 'dc-assignment');
        line.append(el('strong', null, `方案 ${i + 1}：`));
        line.append(document.createTextNode(a.pairs.map(x =>
          `${x.rangeId}→${x.partName}（裁头${x.headPad}/尾${x.tailPad}）`).join('；')));
        amb.append(line);
      });
      box.append(amb);
    }
    root.append(box);

    // 两件部分相同证据。
    if (report.sharedRuns?.length) {
      const shared = el('div', 'dc-card dc-wide');
      shared.append(el('h3', null, '⑤ 分件部分相同证据（最长连续相同帧段）'));
      const ul = el('ul', 'dc-shared');
      for (const run of report.sharedRuns.slice(0, 6))
        ul.append(el('li', null, `${run.nameA} ↔ ${run.nameB}：连续相同 ${run.frames} 帧（起于 A 第 ${run.aStart} 帧 / B 第 ${run.bStart} 帧）`));
      shared.append(ul);
      root.append(shared);
    }
  }

  // 试听槽闸门。
  const audition = $('dc-audition');
  if (ok && report.verifiedWav) {
    lastVerified = {label: inputSummary ?? '核验通过的交件', wav: report.verifiedWav};
    currentSlotLabel = `已更新：${report.credentialId ?? '凭据'} · ${report.diagnosis === 'verified' ? (p?.attribution === 'ambiguous' ? '分件（归属歧义已保留）' : p ? '无编号分件' : '整件') : ''} · ${shortHash(report.assembledSha256 ?? report.whole?.identity?.sha256)}`;
    audition.disabled = false;
    $('dc-slot').className = 'dc-slot dc-slot-ok';
    $('dc-slot').textContent = `当前试听槽：${currentSlotLabel}（只有完整核验的成品会进入；失败时保留旧件）`;
  } else {
    audition.disabled = true;
    $('dc-slot').className = 'dc-slot dc-slot-bad';
    $('dc-slot').textContent = `本次核验未通过（${REASON_LABELS[report.diagnosis] ?? report.diagnosis}），当前试听槽保留：${currentSlotLabel}`;
  }
}

function renderFatal(message) {
  const root = $('dc-report');
  root.replaceChildren();
  const banner = el('div', 'dc-banner dc-banner-fail');
  banner.append(el('div', 'dc-banner-title', '核验未能执行'));
  banner.append(el('p', null, message));
  root.append(banner);
  $('dc-audition').disabled = true;
}

function downloadBytes(name, bytes, type) {
  const blob = new Blob([bytes], {type});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function onVerify() {
  const credentialFile = $('dc-credential').files[0];
  if (!credentialFile) { renderFatal('请先选择交件凭据 JSON。'); return; }
  try {
    const credential = JSON.parse(await credentialFile.text());
    const read = async input => input?.files?.[0] ? input.files[0].arrayBuffer() : undefined;
    const sourceBytes = await read($('dc-source'));
    const wholeBytes = await read($('dc-whole'));
    const referenceBytes = await read($('dc-reference'));
    const partFiles = [...$('dc-parts').files];
    const parts = await Promise.all(partFiles.map(async f => ({id: f.name, name: f.name, bytes: await f.arrayBuffer()})));
    if (!wholeBytes && parts.length === 0) { renderFatal('请提供整件 WAV 或至少一个无编号分件。'); return; }
    const report = verifyDelivery({credential, sourceBytes, wholeBytes, parts, referenceBytes});
    const summaryBits = [];
    if (sourceBytes) summaryBits.push(`源 ${$('dc-source').files[0].name}`);
    if (wholeBytes) summaryBits.push(`整件 ${$('dc-whole').files[0].name}`);
    if (parts.length) summaryBits.push(`分件 ${parts.length} 件`);
    renderReport(report, summaryBits.join(' · '));
  } catch (error) {
    renderFatal(`${error.message}（请确认凭据与 WAV 文件未损坏）`);
  }
}

async function onIssue() {
  if (!registeredIssuer) { renderFatal('签发桥未就绪。'); return; }
  try {
    const {sourceBytes, recipe} = registeredIssuer();
    if (!sourceBytes || !recipe) throw Error('当前没有可锁定的原录音与配方。');
    const count = Math.max(1, Math.min(12, Number($('dc-split-count').value) || 1));
    const cap = Math.max(0, Number($('dc-cap').value) || 0);
    const credential = createCredential({sourceBytes, recipe, split: {count}, paddingCapFrames: cap});
    const {approvedBytes} = buildApprovedWav(sourceBytes, recipe);
    downloadBytes('delivery-credential.json', JSON.stringify(credential, null, 2), 'application/json');
    setTimeout(() => downloadBytes('approved-final.wav', approvedBytes, 'audio/wav'), 250);
    $('dc-slot').className = 'dc-slot';
    $('dc-slot').textContent = `已签发凭据 ${credential.id}：锁定 ${credential.source.rate} Hz/${credential.source.channelOrder.join('/')}、${credential.split.ranges.length} 个连续范围、零帧上限 ${cap}；凭据与批准 WAV 已下载。`;
  } catch (error) {
    renderFatal(`签发失败：${error.message}`);
  }
}

export function initDeliveryPanel() {
  $('dc-verify').addEventListener('click', onVerify);
  $('dc-issue').addEventListener('click', onIssue);
  $('dc-audition').addEventListener('click', async () => {
    if (!lastVerified?.wav) return;
    try {
      const decoded = decodeWav(lastVerified.wav);
      await listen(decoded.samples, decoded.rate);
    } catch (error) { renderFatal(`试听失败：${error.message}`); }
  });
}
