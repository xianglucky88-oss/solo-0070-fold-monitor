// 生成一份轻底噪/尾音风格的已保护未量化立体声 float32 WAV，用于 CLI 端到端演示。
import {writeFileSync} from 'node:fs';
const rate = 16000, frames = 400;
const buf = new ArrayBuffer(44 + frames * 8);
const v = new DataView(buf);
const u16 = (i, n) => v.setUint16(i, n, true);
const u32 = (i, n) => v.setUint32(i, n, true);
const label = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
label(0, 'RIFF'); u32(4, buf.byteLength - 8); label(8, 'WAVEfmt '); u32(16, 16);
u16(20, 3); u16(22, 2); u32(24, rate); u32(28, rate * 8); u16(32, 8); u16(34, 32);
label(36, 'data'); u32(40, frames * 8);
for (let i = 0; i < frames; i++) {
  // 长尾衰减包络 + 近整数底噪；左右分数互补，利于窗口抵消。
  const env = Math.exp(-i / 120);
  const base = 9000 * env + 4000;
  const f = i % 2 === 0 ? 0.2 + 0.05 * Math.sin(i / 7) : 0.8 - 0.05 * Math.sin(i / 7);
  const lCode = base + f, rCode = base + 2 + f;
  v.setFloat32(44 + i * 8, lCode / 32768, true);
  v.setFloat32(44 + i * 8 + 4, rCode / 32768, true);
}
writeFileSync(process.argv[2], Buffer.from(buf));
console.log(`已生成 ${process.argv[2]}（${frames} 帧 float32 立体声 ${rate}Hz）`);
