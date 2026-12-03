import {CROSSFADE_DURATION_MS, evaluateRampLevels} from '../audio/crossfade.js';

const VERSION_IDS = ['confirmed', 'candidate'];
const FADE_SECONDS = CROSSFADE_DURATION_MS / 1000;

// A/B 试听播放器。
// - 两个版本使用各自的 AudioBuffer（单声道会复制到左右两耳）。
// - 切换时以同一个源样点时钟继续，并在 20 ms 内交叉淡化。
// - 淡化途中再次切换时，从当前实际增益重新起算，不回到旧端点。
// - token 在停止或声源切换时递增；过期的异步启动不会发声。
export class AbAuditionPlayer {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.trimGain = {confirmed: null, candidate: null};
    this.fadeGain = {confirmed: null, candidate: null};
    this.matchGains = {confirmed: 1, candidate: 1};
    this.voices = {confirmed: null, candidate: null};
    this.versions = {confirmed: null, candidate: null};

    this.token = 0;
    this.playing = false;
    this.selected = null;
    this.rate = 0;
    this.clockStart = 0;
    this.clockFrame = 0;

    this.ramp = null;
    this.fadeTarget = {confirmed: 0, candidate: 0};
    this.cleanupTimer = null;
    this.endTimer = null;
    this.durationFrames = 0;

    this.onStateChange = null;
    this.onEnded = null;
  }

  async ensureContext() {
    if (!this.ctx) {
      const AudioContextCtor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioContextCtor) throw new Error('当前浏览器不支持 Web Audio，无法进行 A/B 平滑试听。');
      this.ctx = new AudioContextCtor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      this.master.connect(this.ctx.destination);

      for (const id of VERSION_IDS) {
        this.trimGain[id] = this.ctx.createGain();
        this.fadeGain[id] = this.ctx.createGain();
        this.trimGain[id].gain.value = this.matchGains[id];
        this.fadeGain[id].gain.value = 0;
        this.trimGain[id].connect(this.fadeGain[id]);
        this.fadeGain[id].connect(this.master);
      }
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  updateMatchGains(gains) {
    for (const id of VERSION_IDS) {
      const gain = gains?.[id];
      if (!Number.isFinite(gain) || gain < 0) continue;
      this.matchGains[id] = gain;
      if (this.ctx) {
        const param = this.trimGain[id].gain;
        param.cancelScheduledValues(this.ctx.currentTime);
        param.setTargetAtTime(gain, this.ctx.currentTime, 0.003);
      }
    }
  }

  setVersions(versions) {
    for (const id of VERSION_IDS) {
      const version = versions?.[id];
      if (version?.samples?.length && Number.isFinite(version.rate)) this.versions[id] = version;
    }
    this.durationFrames = Math.max(
      0,
      ...VERSION_IDS.map(id => this.versions[id]?.samples?.[0]?.length ?? 0),
    );
  }

  cancelEndTimer() {
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
  }

  scheduleEndTimer() {
    this.cancelEndTimer();
    if (!this.rate || this.durationFrames <= 0) return;
    const remainingSeconds = Math.max(0, this.durationFrames - this.clockFrame) / this.rate;
    this.endTimer = setTimeout(() => {
      this.endTimer = null;
      if (!this.playing) return;
      this.stop();
      this.onEnded?.();
    }, Math.ceil(remainingSeconds * 1000) + 20);
  }

  currentPosition(now = this.ctx?.currentTime ?? 0) {
    if (!this.rate) return 0;
    return Math.max(0, this.clockFrame + (now - this.clockStart) * this.rate);
  }

  currentFadeLevel(id, now) {
    if (!this.ramp) return this.fadeTarget[id];
    return evaluateRampLevels(this.ramp, now, FADE_SECONDS)[id];
  }

  emitState() {
    this.onStateChange?.();
  }

  cancelCleanupTimer() {
    if (this.cleanupTimer !== null) {
      clearTimeout(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  clearVoice(id) {
    const voice = this.voices[id];
    this.voices[id] = null;
    if (!voice) return;
    voice.source.onended = null;
    try {
      voice.source.stop();
    } catch {
      // 源可能已经自然结束；忽略重复停止。
    }
  }

  stop() {
    this.token += 1;
    this.cancelCleanupTimer();
    this.cancelEndTimer();
    this.playing = false;
    this.selected = null;
    this.ramp = null;
    this.fadeTarget = {confirmed: 0, candidate: 0};

    for (const id of VERSION_IDS) this.clearVoice(id);

    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const id of VERSION_IDS) {
        const param = this.fadeGain[id].gain;
        param.cancelScheduledValues(now);
        param.setValueAtTime(0, now);
      }
    }
    this.emitState();
  }

  resetForSource() {
    this.stop();
    this.versions = {confirmed: null, candidate: null};
    this.rate = 0;
    this.clockStart = 0;
    this.clockFrame = 0;
    this.durationFrames = 0;
    this.updateMatchGains({confirmed: 1, candidate: 1});
  }

  startVoice(id, version, positionFrames) {
    const frames = version.samples[0].length;
    const channelCount = version.samples.length === 1 ? 2 : version.samples.length;
    const buffer = this.ctx.createBuffer(channelCount, frames, version.rate);

    for (let channel = 0; channel < version.samples.length; channel++) {
      const data = Float32Array.from(version.samples[channel]);
      buffer.copyToChannel(data, channel);
      // 单声道候选在立体声试听总线中同时送左右两耳。
      if (version.samples.length === 1) buffer.copyToChannel(data, 1);
    }

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.trimGain[id]);
    const voice = {source, buffer};
    this.voices[id] = voice;

    source.onended = () => {
      if (this.voices[id] !== voice) return;
      this.voices[id] = null;
      if (!this.playing) return;

      // 较短版本自然结束后，公共时间线仍可停留在该版本的静音尾部；
      // 只有到达所有已知版本的最长末尾时才结束整个试听。
      if (this.currentPosition() >= this.durationFrames - 1) {
        this.stop();
        this.onEnded?.();
      }
      this.emitState();
    };

    const safePosition = Math.min(Math.max(0, positionFrames), Math.max(0, frames - 1));
    source.start(0, safePosition / version.rate);
  }

  beginCrossfade(targetId, now) {
    this.cancelCleanupTimer();

    const from = {};
    const to = {};
    for (const id of VERSION_IDS) {
      from[id] = this.currentFadeLevel(id, now);
      to[id] = id === targetId ? 1 : 0;

      const param = this.fadeGain[id].gain;
      param.cancelScheduledValues(now);
      param.setValueAtTime(from[id], now);
      param.linearRampToValueAtTime(to[id], now + FADE_SECONDS);
    }

    this.ramp = {start: now, from, to};
    this.fadeTarget = to;

    this.cleanupTimer = setTimeout(() => {
      this.cleanupTimer = null;
      this.ramp = null;
      // 过渡结束后停止已经淡出的旧源；若中途又切换，定时器已被取消。
      for (const id of VERSION_IDS) {
        if (this.fadeTarget[id] === 0) this.clearVoice(id);
      }
    }, CROSSFADE_DURATION_MS + 10);
  }

  async play(id, version) {
    if (!VERSION_IDS.includes(id)) throw new Error('未知试听版本。');
    if (!version || !Array.isArray(version.samples) || version.samples.length === 0 ||
        !Number.isFinite(version.rate) || version.rate <= 0) {
      throw new Error('该版本还没有可试听的渲染结果。');
    }

    // 捕获本次请求所属的播放世代；stop/声源切换会递增 token。
    const requestToken = this.token;
    const ctx = await this.ensureContext();
    if (requestToken !== this.token) return false;

    this.versions[id] = version;
    this.rate = version.rate;
    this.durationFrames = Math.max(this.durationFrames, version.samples[0].length);
    const now = ctx.currentTime;

    if (!this.playing) {
      this.playing = true;
      this.selected = id;
      this.ramp = null;
      this.clockStart = now;
      this.clockFrame = 0;
      this.fadeTarget = {
        confirmed: id === 'confirmed' ? 1 : 0,
        candidate: id === 'candidate' ? 1 : 0,
      };

      for (const versionId of VERSION_IDS) {
        const param = this.fadeGain[versionId].gain;
        param.cancelScheduledValues(now);
        param.setValueAtTime(this.fadeTarget[versionId], now);
      }
      this.startVoice(id, version, 0);
      this.scheduleEndTimer();
      this.emitState();
      return true;
    }

    // 已在播放同一目标时不重新启动，也不打断正在进行的淡化。
    if (this.selected === id) return true;

    const position = this.currentPosition(now);
    this.beginCrossfade(id, now);

    // 公共样点时钟先更新，确保新旧源都从同一源时间点继续。
    this.clockStart = now;
    this.clockFrame = position;

    const frames = version.samples[0].length;
    if (position < frames && !this.voices[id]) {
      this.startVoice(id, version, position);
    }
    // 若目标声轨仍在 20 ms 过渡中，则复用正在播放的源，并从当前增益重新淡化。

    this.selected = id;
    this.emitState();
    return true;
  }
}
