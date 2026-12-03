import {envelope} from '../audio/envelope.js';
import {normalizeReferenceRange} from '../audio/ab-match.js';

const WAVE_COLORS = ['#67ebce', '#ffcf79', '#9ad7ff', '#ff9ecb', '#c7f78a', '#d6b8ff'];

export class ReferenceSelector {
  constructor(canvas, source, range, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.source = source;
    this.range = {...range};
    this.onChange = onChange;
    this.drag = null;

    canvas.addEventListener('pointerdown', event => this.handlePointerDown(event));
    canvas.addEventListener('pointermove', event => this.handlePointerMove(event));
    canvas.addEventListener('pointerup', event => this.handlePointerUp(event));
    canvas.addEventListener('pointercancel', () => {
      this.drag = null;
      this.draw();
    });
    this.draw();
  }

  setSource(source, range) {
    this.source = source;
    this.range = {...range};
    this.drag = null;
    this.draw();
  }

  setRange(range) {
    this.range = {...range};
    this.draw();
  }

  frameFromPointer(event) {
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const canvasX = rect.width > 0 ? x / rect.width * this.canvas.width : 0;
    return Math.max(0, Math.min(this.source.frames, Math.round(canvasX / this.canvas.width * this.source.frames)));
  }

  handlePointerDown(event) {
    event.preventDefault();
    this.canvas.setPointerCapture?.(event.pointerId);
    const frame = this.frameFromPointer(event);
    this.drag = {anchor: frame, current: frame};
    this.draw();
  }

  handlePointerMove(event) {
    if (!this.drag) return;
    this.drag.current = this.frameFromPointer(event);
    this.draw();
  }

  handlePointerUp(event) {
    if (!this.drag) return;
    const anchor = this.drag.anchor;
    const current = this.frameFromPointer(event);
    this.drag = null;

    let startFrame = Math.min(anchor, current);
    let endFrame = Math.max(anchor, current);
    if (endFrame === startFrame) {
      if (startFrame < this.source.frames) endFrame = startFrame + 1;
      else startFrame = endFrame - 1;
    }

    try {
      this.range = normalizeReferenceRange({startFrame, endFrame}, this.source.frames);
      this.draw();
      this.onChange?.(this.range);
    } catch (error) {
      this.draw();
      throw error;
    }
  }

  draw() {
    const ctx = this.ctx;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (!ctx || !this.source) return;

    ctx.fillStyle = '#0b2323';
    ctx.fillRect(0, 0, width, height);

    const preview = this.drag
      ? {startFrame: Math.min(this.drag.anchor, this.drag.current), endFrame: Math.max(this.drag.anchor, this.drag.current)}
      : this.range;
    const x0 = preview.startFrame / this.source.frames * width;
    const x1 = preview.endFrame / this.source.frames * width;

    ctx.fillStyle = 'rgba(103,235,206,0.20)';
    ctx.fillRect(x0, 0, Math.max(1, x1 - x0), height);

    const slot = height / this.source.samples.length;
    this.source.samples.forEach((channel, channelIndex) => {
      const mid = (channelIndex + 0.5) * slot;
      ctx.fillStyle = 'rgba(157, 196, 187, 0.22)';
      ctx.fillRect(0, Math.round(mid), width, 1);

      ctx.strokeStyle = WAVE_COLORS[channelIndex % WAVE_COLORS.length];
      ctx.lineWidth = 1;
      ctx.beginPath();
      const bins = envelope(channel, width);
      bins.forEach(([low, high], index) => {
        const x = (index + 0.5) * width / bins.length;
        ctx.moveTo(x, mid - high * slot * 0.42);
        ctx.lineTo(x, mid - low * slot * 0.42);
      });
      ctx.stroke();
    });

    ctx.strokeStyle = '#67ebce';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, 0);
    ctx.lineTo(Math.round(x0) + 0.5, height);
    ctx.moveTo(Math.round(x1) + 0.5, 0);
    ctx.lineTo(Math.round(x1) + 0.5, height);
    ctx.stroke();
  }
}
