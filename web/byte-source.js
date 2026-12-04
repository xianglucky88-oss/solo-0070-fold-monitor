// 浏览器 File -> 随机读取字节源。
// 每次只切出所需窗口（最多 readAt 请求的长度），绝不 file.arrayBuffer() 整读，
// 保证 512 MiB 源文件不会整体驻留。
export function fileByteSource(file) {
  return {
    size: file.size,
    async readAt(offset, length) {
      if (offset >= file.size) return new Uint8Array(0);
      const end = Math.min(file.size, offset + length);
      const buffer = await file.slice(offset, end).arrayBuffer();
      return new Uint8Array(buffer);
    },
  };
}
