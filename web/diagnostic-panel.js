import {
  analyzeDiagnosis,
  buildAuditionPair,
  findOverloadRuns,
  PCM16_POS_BOUND,
  PCM16_NEG_BOUND,
  targetLabel,
} from '../audio/diagnose.js';
import {listen} from './audition.js';

const fmt = (x, digits = 3) => (Number.isFinite(x) ? x.toFixed(digits) : '—');
const signed = (x, digits = 6) => `${x > 0 ? '+' : ''}${fmt(x, digits)}`;
const signedInt = x => `${x > 0 ? '+' : ''}${Math.trunc(x)}`;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function sideText(seg) {
  if (seg.hasPositive && seg.hasNegative) return '正/负边界交替超限';
  if (seg.hasPositive) return '正向越过 +32767';
  return '负向越过 −32768';
}

// 诊断面板：所有分析都基于“最近一次成功生成”的配方快照；
// 表单一旦改动即 invalidate()，旧诊断明确作废，必须重新生成。
export function createDiagnosticPanel(refs) {
  const {channelSelect, startInput, endInput, analyzeButton, fullButton, statusNode,
    canvas, listNode, badge} = refs;
  const ctx = canvas.getContext('2d');
  const state = {source: null, recipe: null, target: {mode: 'stereo', channel: 0},
    analysis: null, voided: true, revision: 0, auditionCache: new Map(), drag: null, drawCache: null};

  function setStatus(text) { statusNode.textContent = text; }

  function rebuildChannels(mode) {
    channelSelect.replaceChildren();
    if (mode === 'mono') {
      channelSelect.append(el('option', '', '单声道（实际折叠结果）'));
      channelSelect.options[0].value = 'mono';
    } else {
      for (const [value, text] of [['0', '左声道 L'], ['1', '右声道 R']]) {
        const option = el('option', '', text);
        option.value = value;
        channelSelect.append(option);
      }
    }
    state.target = readTarget();
  }

  function readTarget() {
    return channelSelect.value === 'mono' ? {mode: 'mono'}
      : {mode: 'stereo', channel: Number(channelSelect.value)};
  }

  function readRange() {
    const rate = state.analysis?.rate ?? state.source?.rate ?? 48000;
    const lengthSec = state.analysis ? state.analysis.length / rate : 20;
    let startSec = startInput.valueAsNumber;
    let endSec = endInput.valueAsNumber;
    if (!Number.isFinite(startSec)) startSec = 0;
    if (!Number.isFinite(endSec)) endSec = lengthSec;
    startSec = Math.max(0, Math.min(lengthSec, startSec));
    endSec = Math.max(0, Math.min(lengthSec, endSec));
    if (endSec < startSec) [startSec, endSec] = [endSec, startSec];
    return {startSec, endSec,
      startFrame: Math.round(startSec * rate), endFrame: Math.round(endSec * rate)};
  }

  function drawCanvas() {
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#0e2626';
    ctx.fillRect(0, 0, W, H);
    const mid = H / 2;
    const ampScale = H * 0.34;
    const yOf = x => mid - x * ampScale;
    const hLine = (y, color, width = 1, dash = []) => {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.setLineDash([]);
    };
    hLine(mid, '#3c5f5c');
    hLine(yOf(PCM16_POS_BOUND), 'rgba(255,120,120,.85)', 1, [5, 4]);
    hLine(yOf(PCM16_NEG_BOUND), 'rgba(255,120,120,.85)', 1, [5, 4]);
    ctx.fillStyle = 'rgba(255,170,170,.95)';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('+32767', 6, yOf(PCM16_POS_BOUND) - 4);
    ctx.fillText('−32768', 6, yOf(PCM16_NEG_BOUND) + 13);

    const analysis = state.analysis;
    if (!analysis) {
      ctx.fillStyle = '#8fb3ac';
      ctx.font = '15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(state.voided ? '配方已修改，旧诊断已作废 —— 请重新「生成监听结果」' : '生成监听结果后在此分析削波段', W / 2, mid + 5);
      ctx.textAlign = 'left';
      return;
    }
    const signal = analysis.signal;
    const xOfFrame = f => f / signal.length * W;

    // 所选窗口底色
    const wx0 = xOfFrame(analysis.window.startFrame);
    const wx1 = xOfFrame(analysis.window.endFrame);
    ctx.fillStyle = 'rgba(103,235,206,.10)';
    ctx.fillRect(wx0, 0, Math.max(1, wx1 - wx0), H);

    // 全曲所有超限游程淡红底，当前窗口内的段由卡片列出并加标记
    const allRuns = state.drawCache?.allRuns ?? findOverloadRuns(signal, {startFrame: 0, endFrame: signal.length});
    ctx.fillStyle = 'rgba(255,74,74,.16)';
    for (const run of allRuns) {
      const x0 = xOfFrame(run.startFrame), x1 = Math.max(x0 + 1, xOfFrame(run.endFrame));
      ctx.fillRect(x0, 0, x1 - x0, H);
    }

    // 波形 min/max 包络线（包络在一次分析内不变，拖动重绘时直接复用缓存）
    const bins = state.drawCache?.bins ?? [];
    ctx.strokeStyle = '#67ebce';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const [low, high] = bins[i];
      const x = (i + 0.5) * W / bins.length;
      ctx.moveTo(x, yOf(high));
      ctx.lineTo(x, yOf(low));
    }
    ctx.stroke();

    // 每段最严重帧的琥珀色标记
    for (const seg of analysis.segments) {
      const x = xOfFrame(seg.worst.frame);
      ctx.strokeStyle = 'rgba(255,207,121,.55)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      const y = Math.max(6, Math.min(H - 6, yOf(seg.worst.value)));
      ctx.fillStyle = '#ffcf79';
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill();
    }

    // 拖动点选的临时区间
    if (state.drag) {
      const x0 = xOfFrame(state.drag.startFrame);
      const x1 = xOfFrame(state.drag.currentFrame);
      const left = Math.min(x0, x1), width = Math.abs(x1 - x0);
      ctx.fillStyle = 'rgba(255,207,121,.22)';
      ctx.fillRect(left, 0, width, H);
      ctx.strokeStyle = '#ffcf79';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(left + .5, .5, Math.max(1, width - 1), H - 1);
    }
  }

  function contributionTable(seg) {
    const table = el('table', 'diag-contrib');
    const caption = el('caption', '', `最严重帧 #${seg.worst.frame}（段内第 ${seg.worst.offset + 1} 帧）同帧各路有符号贡献，已按各自延迟回到源`);
    table.append(caption);
    const thead = el('thead');
    const headRow = el('tr');
    for (const name of ['输入路由', '延迟', '回溯源', '源样点', '有效系数', '有符号贡献', 'PCM16 码']) {
      headRow.append(el('th', '', name));
    }
    thead.append(headRow);
    table.append(thead);
    const tbody = el('tbody');
    for (const row of seg.contributions) {
      const tr = el('tr');
      tr.append(el('td', 'diag-route', row.channel));
      tr.append(el('td', '', `${fmt(row.delayMs, 1)} ms / ${row.delayFrames} 样点`));
      tr.append(el('td', '', `#${row.sourceFrame}（${fmt(row.sourceTimeSec, 4)} s）`));
      tr.append(el('td', 'num', fmt(row.sourceValue, 6)));
      tr.append(el('td', 'num', fmt(row.coefficient, 4)));
      const contribCell = el('td', `num diag-signed ${row.sign > 0 ? 'pos' : 'neg'}`, signed(row.contribution, 6));
      tr.append(contribCell);
      tr.append(el('td', `num diag-pcm ${row.sign > 0 ? 'pos' : 'neg'}`, signedInt(row.pcmCode)));
      tbody.append(tr);
    }
    table.append(tbody);
    return table;
  }

  function singletonTable(seg) {
    const wrap = el('div', 'diag-solo-wrap');
    wrap.append(el('p', 'diag-sub', '各候选路单独移除时，整段能否回到边界内（用于核对为何需要组合）：'));
    const table = el('table', 'diag-solo');
    const head = el('tr');
    for (const name of ['路由', '在建议组合中', '单独移除后段内峰值', '单独移除结果']) head.append(el('th', '', name));
    const thead = el('thead');
    thead.append(head);
    table.append(thead);
    const tbody = el('tbody');
    const memberSet = new Set(seg.combo.indices);
    for (const item of seg.singletons) {
      const tr = el('tr');
      tr.append(el('td', 'diag-route', item.channel));
      tr.append(el('td', '', memberSet.has(item.index) ? '是（建议移除）' : '—'));
      tr.append(el('td', 'num', fmt(item.peakAbs, 6)));
      const ok = item.feasible;
      tr.append(el('td', `diag-verdict ${ok ? 'ok' : 'bad'}`, ok ? '达标' : `仍超限（越界 ${fmt(item.maxExcess, 6)}）`));
      tbody.append(tr);
    }
    table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  function auditionBlock(seg, card) {
    const block = el('div', 'diag-audition');
    const allBtn = el('button', 'diag-play diag-play-all', '▶ 试听：保留全部');
    const bypassBtn = el('button', 'diag-play diag-play-bypass', `▶ 试听：绕开建议路（${seg.combo.channels.join('、')}）`);
    const note = el('span', 'diag-att', '两种诊断共用同一衰减，点击任一试听后显示实际衰减量；均只在本段帧范围内播放。');
    block.append(allBtn, bypassBtn, note);

    const ensurePair = async () => {
      if (state.auditionCache.has(seg.ordinal)) return state.auditionCache.get(seg.ordinal);
      const pair = buildAuditionPair(state.source, state.recipe, state.target,
        {startFrame: seg.startFrame, endFrame: seg.endFrame}, seg.combo.indices, state.analysis.signal);
      state.auditionCache.set(seg.ordinal, pair);
      note.textContent = `共用衰减 ${pair.attenuationDb.toFixed(2)} dB（两路共同峰值 ${fmt(pair.peak, 6)}，增益 ${fmt(pair.gain, 5)}）；两种诊断同一衰减，不会自身再削波。`;
      return pair;
    };
    const play = async variant => {
      try {
        const name = state.analysis?.targetName ?? targetLabel(state.target);
        setStatus(`正在试听段 ${seg.ordinal + 1} 的${variant === 'all' ? '保留全部' : `绕开 ${seg.combo.channels.join('、')}`} 诊断（${name}，${seg.startSec.toFixed(3)}–${seg.endSec.toFixed(3)} s）`);
        const pair = await ensurePair();
        await listen([variant === 'all' ? pair.all : pair.bypass], pair.rate);
      } catch (error) {
        setStatus(`诊断试听失败：${error.message}`);
      }
    };
    allBtn.addEventListener('click', () => play('all'));
    bypassBtn.addEventListener('click', () => play('bypass'));
    return block;
  }

  function renderSegments() {
    listNode.replaceChildren();
    const analysis = state.analysis;
    if (!analysis) return;
    if (!analysis.segments.length) {
      listNode.append(el('p', 'diag-empty',
        `所选区间（${analysis.window.startFrame}–${analysis.window.endFrame} 帧）内，${analysis.targetName}保护前没有连续超出 PCM16 边界的样点段。`));
      return;
    }
    for (const seg of analysis.segments) {
      const card = el('article', 'diag-seg');
      card.dataset.ordinal = String(seg.ordinal);

      const head = el('header', 'diag-seg-head');
      const title = el('h3', '', `段 ${seg.ordinal + 1}`);
      title.append(el('span', `diag-side ${seg.worst.side === 'negative' ? 'neg' : 'pos'}`, sideText(seg)));
      head.append(title);
      head.append(el('span', 'diag-time',
        `${fmt(seg.startSec, 3)}–${fmt(seg.endSec, 3)} s · 帧 ${seg.startFrame}–${seg.endFrame} · 连续 ${seg.length} 帧（${fmt(seg.durationSec * 1000, 2)} ms）`));
      card.append(head);

      const worst = el('p', 'diag-worst');
      worst.append(document.createTextNode('最严重帧 '));
      worst.append(el('code', '', `#${seg.worst.frame}`));
      worst.append(document.createTextNode(`（段内第 ${seg.worst.offset + 1} 帧，${fmt(seg.worst.frame / state.analysis.rate, 4)} s）：`));
      worst.append(el('code', `diag-value ${seg.worst.side}`, signed(seg.worst.value, 6)));
      worst.append(document.createTextNode(`，PCM16 四舍五入码 ${signedInt(seg.worst.pcmCode)}；超出边界幅度 ${fmt(seg.worst.excess, 6)}。`));
      card.append(worst);

      card.append(contributionTable(seg));

      const combo = el('div', 'diag-combo');
      const comboLine = el('p', 'diag-combo-line');
      comboLine.append(document.createTextNode('最少同时移除组合：'));
      comboLine.append(el('strong', 'diag-combo-chips', seg.combo.channels.join(' + ')));
      comboLine.append(document.createTextNode(`（${seg.combo.size} 路；移除后整段最大 |样点| ${fmt(seg.combo.peakAbs, 6)}，每帧均在边界内）。`));
      combo.append(comboLine);
      combo.append(el('p', 'diag-tie', '枚举全部子集后按基数最少、同基数按原输入顺序（路由下标字典序）取第一个可行解；不要求组合中任一路单独关闭即可修复。'));
      card.append(combo);

      card.append(singletonTable(seg));
      card.append(auditionBlock(seg, card));
      listNode.append(card);
    }
  }

  function buildDrawCache(signal) {
    const binCount = Math.min(canvas.width, signal.length);
    const bins = new Array(binCount);
    for (let i = 0; i < binCount; i++) {
      const lo = Math.floor(i * signal.length / binCount);
      const hi = Math.floor((i + 1) * signal.length / binCount);
      let low = Infinity, high = -Infinity;
      for (let j = lo; j < hi; j++) {
        if (signal[j] < low) low = signal[j];
        if (signal[j] > high) high = signal[j];
      }
      bins[i] = [low, high];
    }
    return {bins, allRuns: findOverloadRuns(signal, {startFrame: 0, endFrame: signal.length})};
  }

  function run() {
    if (state.voided || !state.source || !state.recipe) return;
    const range = readRange();
    if (range.endFrame <= range.startFrame) {
      setStatus('诊断区间长度需大于 0。');
      return;
    }
    state.target = readTarget();
    state.auditionCache.clear();
    try {
      state.analysis = analyzeDiagnosis(state.source, state.recipe, state.target,
        {startFrame: range.startFrame, endFrame: range.endFrame});
      state.drawCache = buildDrawCache(state.analysis.signal);
    } catch (error) {
      state.analysis = null;
      state.drawCache = null;
      renderSegments();
      drawCanvas();
      setStatus(`诊断失败：${error.message}`);
      return;
    }
    renderSegments();
    drawCanvas();
    const count = state.analysis.segments.length;
    setStatus(`已分析${state.analysis.targetName}：区间 ${fmt(range.startSec, 3)}–${fmt(range.endSec, 3)} s，发现 ${count} 个连续超限段。`);
  }

  function frameFromPointer(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * canvas.width;
    return Math.max(0, Math.min(state.analysis.length - 1, Math.round(x / canvas.width * state.analysis.length)));
  }

  canvas.addEventListener('pointerdown', event => {
    if (state.voided || !state.analysis) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    state.drag = {startFrame: frameFromPointer(event), currentFrame: frameFromPointer(event), pointerId: event.pointerId};
    drawCanvas();
  });
  canvas.addEventListener('pointermove', event => {
    if (!state.drag || event.pointerId !== state.drag.pointerId) return;
    state.drag.currentFrame = frameFromPointer(event);
    drawCanvas();
  });
  const finishDrag = event => {
    if (!state.drag || event.pointerId !== state.drag.pointerId) return;
    const a = Math.min(state.drag.startFrame, state.drag.currentFrame);
    const b = Math.max(state.drag.startFrame, state.drag.currentFrame);
    state.drag = null;
    if (b - a >= 1) {
      const rate = state.analysis.rate;
      startInput.value = (a / rate).toFixed(6);
      endInput.value = (b / rate).toFixed(6);
      run();
    } else {
      drawCanvas();
    }
  };
  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', () => { state.drag = null; drawCanvas(); });

  analyzeButton.addEventListener('click', run);
  fullButton.addEventListener('click', () => {
    if (!state.analysis) return;
    startInput.value = '0';
    endInput.value = (state.analysis.length / state.analysis.rate).toFixed(6);
    run();
  });
  startInput.addEventListener('change', run);
  endInput.addEventListener('change', run);
  channelSelect.addEventListener('change', run);

  return {
    sync(session) {
      state.source = session.input.source;
      state.recipe = session.recipe;
      state.voided = false;
      state.revision += 1;
      state.auditionCache.clear();
      badge.hidden = false;
      badge.textContent = `诊断快照 #${state.revision}（当前已生成配方）`;
      badge.classList.remove('stale');
      rebuildChannels(session.recipe.mode);
      const length = session.result.raw[0].length;
      const rate = session.result.rate;
      startInput.value = '0';
      endInput.value = (length / rate).toFixed(6);
      run();
    },
    invalidate(message) {
      state.voided = true;
      state.analysis = null;
      state.drawCache = null;
      state.auditionCache.clear();
      state.drag = null;
      badge.hidden = false;
      badge.textContent = '旧诊断已作废';
      badge.classList.add('stale');
      renderSegments();
      drawCanvas();
      setStatus(message);
    },
    run,
    drawCanvas,
  };
}
