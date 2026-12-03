import {demoSource} from '../audio/demo.js';
import {layoutTitles} from '../audio/layouts.js';
import {db} from '../audio/meter.js';
import {planLevelMatch, normalizeReferenceRange} from '../audio/ab-match.js';
import {sourceFromFile} from './source.js';
import {showMatrix} from './matrix-grid.js';
import {readMatrix} from './read-matrix.js';
import {drawMeters} from './meter-panel.js';
import {drawScope} from './scope.js';
import {downloadMix} from './download.js';
import {monitorSession} from './session.js';
import {showInput} from './input-summary.js';
import {AbAuditionPlayer} from './ab-player.js';
import {ReferenceSelector} from './reference-selector.js';

const $ = id => document.getElementById(id);
const example = () => ({source: demoSource(), layout: 'surround', label: '六声道合成样音'});
const session = monitorSession(example());
const player = new AbAuditionPlayer();

let sourceInput = session.input;
let range = {startFrame: 0, endFrame: sourceInput.source.frames};
let confirmed = null;
let matchPlan = null;
let candidateDirty = false;
let sourceLoadToken = 0;

const referenceSelector = new ReferenceSelector($('reference-scope'), sourceInput.source, range, handleRangeChange);
player.onStateChange = updateTransportButtons;
player.onEnded = () => {
  updateTransportButtons();
  $('status').textContent = '试听已到当前版本末尾；可切换另一版或重新播放。';
};

function amplitudeDb(amplitude) {
  return Number.isFinite(amplitude) ? `${db(amplitude).toFixed(1)} dBFS` : '−∞ dBFS';
}

function gainDb(gain) {
  return gain === 1 ? '0.0 dB' : `${db(gain).toFixed(1)} dB`;
}

function readRecipe() {
  return {
    routes: readMatrix($('routes')),
    mode: $('mode').value,
    ceiling: $('ceiling').valueAsNumber,
    protect: $('protect').checked,
    layout: session.input.layout,
  };
}

function syncRangeInputs() {
  const rate = sourceInput.source.rate;
  $('range-start-ms').value = (range.startFrame / rate * 1000).toFixed(2);
  $('range-end-ms').value = (range.endFrame / rate * 1000).toFixed(2);
  const durationMs = (range.endFrame - range.startFrame) / rate * 1000;
  $('range-detail').textContent =
    `样点 ${range.startFrame}–${range.endFrame} / ${sourceInput.source.frames} · 参照 ${durationMs.toFixed(1)} ms`;
}

function handleRangeChange(nextRange) {
  range = {...nextRange};
  syncRangeInputs();
  refreshComparison();
}

function commitRangeInputs() {
  try {
    const rate = sourceInput.source.rate;
    const startFrame = Math.round(Number($('range-start-ms').value) * rate / 1000);
    const endFrame = Math.round(Number($('range-end-ms').value) * rate / 1000);
    range = normalizeReferenceRange({startFrame, endFrame}, sourceInput.source.frames);
    referenceSelector.setRange(range);
    syncRangeInputs();
    refreshComparison();
  } catch (error) {
    $('status').textContent = error.message;
    syncRangeInputs();
    referenceSelector.setRange(range);
  }
}

function updateTransportButtons() {
  const states = {
    'play-confirmed': player.playing && player.selected === 'confirmed',
    'play-candidate': player.playing && player.selected === 'candidate',
  };
  for (const [id, active] of Object.entries(states)) {
    const button = $(id);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function renderComparison() {
  const confirmedInfo = $('confirmed-info');
  if (!confirmed) {
    confirmedInfo.textContent = '尚未冻结确认版。生成并检查候选后，点击“确认当前候选为成品”；确认版的声道、峰值保护和尾部将按当时设置冻结。';
  } else {
    const result = confirmed.result;
    const channelText = result.samples.length === 1
      ? '单声道交付，试听时同时送左右两耳'
      : '立体声交付';
    const protectionText = confirmed.recipe.protect
      ? `峰值保护开启（上限 ${confirmed.recipe.ceiling} dB）`
      : '峰值保护关闭';
    const tailMs = confirmed.tailFrames / result.rate * 1000;
    confirmedInfo.textContent =
      `确认版 A 已冻结 · ${channelText} · ${protectionText} · 含延迟尾部 ${confirmed.tailFrames} 样点（${tailMs.toFixed(1)} ms）。` +
      '下载始终使用该冻结版本；继续编辑只产生新的候选 B。';
  }

  const box = $('match-status');
  box.replaceChildren();
  if (!confirmed) {
    box.textContent = '确认版与候选都渲染后，这里会显示圈选段的平方均值、匹配增益和无法匹配的原因。';
    return;
  }
  if (!matchPlan) {
    box.textContent = '参照段或渲染结果无效，请重新圈选并生成候选。';
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'match-grid';
  for (const [id, title] of [['confirmed', '确认版 A'], ['candidate', '候选 B']]) {
    const energy = matchPlan.energies[id];
    const card = document.createElement('div');
    card.className = 'match-card';
    const titleLine = document.createElement('strong');
    titleLine.textContent = title;
    const levelLine = document.createElement('span');
    levelLine.textContent = `参照段 RMS ${amplitudeDb(energy.rms)}`;
    const gainLine = document.createElement('span');
    gainLine.textContent = `试听匹配增益 ${gainDb(matchPlan.gains[id])}`;
    card.append(titleLine, levelLine, gainLine);
    grid.append(card);
  }

  const message = document.createElement('p');
  message.className = 'match-message';
  message.textContent = matchPlan.message;
  box.append(grid, message);
}

function refreshComparison() {
  player.setVersions({
    confirmed: confirmed?.result ?? null,
    candidate: session.result ?? null,
  });

  if (confirmed && session.result) {
    try {
      matchPlan = planLevelMatch(confirmed.result, session.result, range);
      player.updateMatchGains(matchPlan.gains);
    } catch (error) {
      matchPlan = null;
      player.updateMatchGains({confirmed: 1, candidate: 1});
      $('status').textContent = error.message;
    }
  } else {
    matchPlan = null;
    player.updateMatchGains({confirmed: 1, candidate: 1});
  }

  $('play-confirmed').disabled = !confirmed;
  $('play-candidate').disabled = !session.result || candidateDirty;
  $('confirm').disabled = !session.result || candidateDirty;
  $('save').disabled = !confirmed;
  updateTransportButtons();
  renderComparison();
}

function renderCandidate() {
  try {
    const recipe = readRecipe();
    const result = session.render(recipe);
    candidateDirty = false;
    drawScope($('scope'), result.samples);
    drawMeters($('meters'), result);
    $('status').textContent = '已生成候选监听结果；可确认成品，或与确认版 A 做同声源 A/B 试听。';
    refreshComparison();
    return result;
  } catch (error) {
    candidateDirty = true;
    $('status').textContent = error.message;
    refreshComparison();
    return null;
  }
}

function applySource(input) {
  const routes = session.replace(input);
  sourceInput = input;
  range = {startFrame: 0, endFrame: input.source.frames};
  confirmed = null;
  matchPlan = null;
  candidateDirty = false;

  // 使任何旧声源上尚未完成的异步播放世代失效。
  player.resetForSource();

  showMatrix($('routes'), routes);
  showInput($('input-peaks'), input);
  $('source').textContent = `${input.label} · ${layoutTitles[input.layout]} · ${input.source.rate} Hz`;
  referenceSelector.setSource(input.source, range);
  syncRangeInputs();
  renderCandidate();
}

function freezeConfirmed() {
  if (candidateDirty || !session.result) {
    $('status').textContent = '请先点击“生成候选结果”，再确认成品。';
    return;
  }
  try {
    const recipe = readRecipe();
    // 以确认时刻的表单和路由重新渲染并冻结，避免引用到未提交状态。
    const result = session.render(recipe);
    confirmed = {
      label: sourceInput.label,
      layout: sourceInput.layout,
      recipe: JSON.parse(JSON.stringify(recipe)),
      result,
      tailFrames: result.samples[0].length - sourceInput.source.frames,
      confirmedAt: new Date(),
    };
    refreshComparison();
    $('status').textContent = '已确认当前候选为成品 A：下载声道、峰值保护和尾部均以此次确认的设置为准。';
  } catch (error) {
    $('status').textContent = error.message;
  }
}

async function playVersion(id) {
  try {
    if (id === 'confirmed' && !confirmed) return;
    if (id === 'candidate' && (!session.result || candidateDirty)) return;
    const version = id === 'confirmed' ? confirmed.result : session.result;
    player.updateMatchGains(matchPlan?.gains ?? {confirmed: 1, candidate: 1});
    const started = await player.play(id, version);
    if (!started) return;
    $('status').textContent = id === 'confirmed'
      ? '正在试听确认版 A；切换候选 B 时会从同一源样点时刻在 20 ms 内平滑过渡。'
      : '正在试听候选 B；切换确认版 A 时会从同一源样点时刻在 20 ms 内平滑过渡。';
  } catch (error) {
    $('status').textContent = error.message;
  }
}

$('upload').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  const token = ++sourceLoadToken;
  try {
    const input = await sourceFromFile(file);
    if (token !== sourceLoadToken) return;
    applySource(input);
  } catch (error) {
    if (token === sourceLoadToken) $('status').textContent = error.message;
  } finally {
    event.target.value = '';
  }
});

$('demo').addEventListener('click', () => {
  ++sourceLoadToken;
  applySource(example());
});

$('range-start-ms').addEventListener('change', commitRangeInputs);
$('range-end-ms').addEventListener('change', commitRangeInputs);
$('range-full').addEventListener('click', () => {
  range = {startFrame: 0, endFrame: sourceInput.source.frames};
  referenceSelector.setRange(range);
  syncRangeInputs();
  refreshComparison();
});

$('settings').addEventListener('input', () => {
  candidateDirty = true;
  player.stop();
  $('status').textContent = '候选设置已修改；生成候选后才能试听或重新确认。确认版 A 的冻结设置不受影响。';
  refreshComparison();
});

$('settings').addEventListener('submit', event => {
  event.preventDefault();
  player.stop();
  renderCandidate();
});

$('play-confirmed').addEventListener('click', () => playVersion('confirmed'));
$('play-candidate').addEventListener('click', () => playVersion('candidate'));
$('stop').addEventListener('click', () => {
  player.stop();
  $('status').textContent = '已停止试听。';
});
$('confirm').addEventListener('click', freezeConfirmed);
$('save').addEventListener('click', () => {
  if (!confirmed) return;
  downloadMix(confirmed.result, `confirmed-${confirmed.recipe.mode}`);
});

applySource(session.input);
