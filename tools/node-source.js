// Node 文件 -> 流式字节源（供 tools/deliver.js 与长节目检查使用）。
import { statSync } from 'node:fs';
import { open as openAsync } from 'node:fs/promises';

export function nodeFileSource(path) {
  const size = statSync(path).size;
  let handlePromise;
  let closed = false;
  const ensure = () => (handlePromise ??= openAsync(path, 'r'));
  return {
    size,
    async readAt(offset, length) {
      const handle = await ensure();
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (bytesRead === 0) return new Uint8Array(0);
      return new Uint8Array(buffer.subarray(0, bytesRead));
    },
    async close() {
      if (closed) return;
      closed = true;
      if (handlePromise) {
        const handle = await handlePromise;
        await handle.close();
      }
    },
  };
}

// 把 Node 文件句柄包装成流式 sink。
export function nodeFileSink(handle) {
  return {
    async write(chunk) {
      const buffer = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      await handle.write(buffer, 0, buffer.length);
    },
    async close() { await handle.close(); },
    async abort() { await handle.close(); },
  };
}
