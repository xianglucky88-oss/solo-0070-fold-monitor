import assert from 'node:assert/strict';
import {AbAuditionPlayer} from '../web/ab-player.js';

class FakeAudioParam {
  constructor(value = 0) {
    this.value = value;
    this.events = [];
  }
  cancelScheduledValues(time) { this.events.push(['cancel', time]); }
  setValueAtTime(value, time) { this.value = value; this.events.push(['set', value, time]); }
  linearRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]); }
  setTargetAtTime(value, time, timeConstant) { this.value = value; this.events.push(['target', value, time, timeConstant]); }
}

class FakeAudioNode {
  constructor(context) {
    this.context = context;
    this.gain = new FakeAudioParam(1);
    this.connections = [];
  }
  connect(node) { this.connections.push(node); return node; }
}

class FakeAudioBuffer {
  constructor(channels, frames, rate) {
    this.numberOfChannels = channels;
    this.length = frames;
    this.sampleRate = rate;
    this.data = Array.from({length: channels}, () => new Float32Array(frames));
  }
  copyToChannel(data, channel) { this.data[channel].set(data); }
}

class FakeBufferSource extends FakeAudioNode {
  constructor(context) {
    super(context);
    this.buffer = null;
    this.onended = null;
    this.startCalls = [];
    this.stopped = false;
  }
  start(when = 0, offset = 0) { this.startCalls.push({when, offset}); }
  stop() { this.stopped = true; }
}

class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.sampleRate = 48000;
    this.state = 'running';
    this.destination = new FakeAudioNode(this);
    this.sources = [];
  }
  createGain() { return new FakeAudioNode(this); }
  createBuffer(channels, frames, rate) { return new FakeAudioBuffer(channels, frames, rate); }
  createBufferSource() {
    const source = new FakeBufferSource(this);
    this.sources.push(source);
    return source;
  }
  async resume() {}
}

globalThis.AudioContext = FakeAudioContext;

const rate = 8000;
const frames = 1000;
const confirmed = {rate, samples: [new Float64Array(frames).fill(0.2)]};
const candidate = {rate, samples: [new Float64Array(frames).fill(0.4), new Float64Array(frames).fill(0.6)]};

const player = new AbAuditionPlayer();
await player.play('confirmed', confirmed);
const context = player.ctx;
assert.equal(context.sources.length, 1);
assert.equal(context.sources[0].startCalls[0].offset, 0);
for (const channel of [0, 1]) {
  const copied = context.sources[0].buffer.data[channel];
  assert.equal(copied.length, confirmed.samples[0].length);
  assert.ok(copied.every((value, index) => Math.abs(value - confirmed.samples[0][index]) < 1e-6));
}

context.currentTime = 0.01;
await player.play('candidate', candidate);
assert.equal(context.sources.length, 2);
assert.ok(Math.abs(context.sources[1].startCalls[0].offset - 0.01) < 1e-12);

context.currentTime = 0.02;
await player.play('confirmed', confirmed);
assert.equal(context.sources.length, 2, '淡化未完成时应复用仍在播放的确认版源');
const confirmedSet = player.fadeGain.confirmed.gain.events.filter(event => event[0] === 'set').at(-1);
assert.ok(Math.abs(confirmedSet[1] - 0.5) < 1e-12, '回切应从当下 0.5 的可听增益继续');
assert.equal(confirmedSet[2], 0.02);
const confirmedRamp = player.fadeGain.confirmed.gain.events.filter(event => event[0] === 'ramp').at(-1);
assert.equal(confirmedRamp[1], 1);
assert.ok(Math.abs(confirmedRamp[2] - 0.04) < 1e-12, '新淡化应在 20 ms 内完成');
const candidateSet = player.fadeGain.candidate.gain.events.filter(event => event[0] === 'set').at(-1);
assert.ok(Math.abs(candidateSet[1] - 0.5) < 1e-12);
assert.equal(candidateSet[2], 0.02);

await new Promise(resolve => setTimeout(resolve, 45));
assert.equal(context.sources[1].stopped, true, '旧候选源在过渡结束后应停止');
assert.equal(player.voices.candidate, null);

context.currentTime = 0.05;
await player.play('candidate', candidate);
assert.equal(context.sources.length, 3);
assert.ok(Math.abs(context.sources[2].startCalls[0].offset - 0.05) < 1e-12, '切换应沿同一源样点时钟继续');

const tailPlayer = new AbAuditionPlayer();
const shortVersion = {rate, samples: [new Float64Array(100).fill(0.1)]};
const longVersion = {rate, samples: [new Float64Array(200).fill(0.2)]};
tailPlayer.setVersions({confirmed: shortVersion, candidate: longVersion});
await tailPlayer.play('confirmed', shortVersion);
const tailContext = tailPlayer.ctx;

tailContext.currentTime = 0.0125;
tailContext.sources[0].onended();
assert.equal(tailPlayer.playing, true, '较短版本结束后应保留公共时间线的静音尾部');
assert.equal(tailPlayer.selected, 'confirmed');

tailContext.currentTime = 0.015;
await tailPlayer.play('candidate', longVersion);
assert.equal(tailContext.sources.length, 2);
assert.ok(Math.abs(tailContext.sources[1].startCalls[0].offset - 0.015) < 1e-12);

tailContext.currentTime = 0.025;
tailContext.sources[1].onended();
assert.equal(tailPlayer.playing, false, '到达较长版本末尾后应结束试听');

const stalePlayer = new AbAuditionPlayer();
const stalePlay = stalePlayer.play('confirmed', confirmed);
stalePlayer.resetForSource();
assert.equal(await stalePlay, false);
assert.equal(stalePlayer.ctx.sources.length, 0, '声源切换后的旧异步播放不得启动');

console.log('ab-player 通过');
