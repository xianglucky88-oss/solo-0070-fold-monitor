// 浏览器可用的本地写入入口：File System Access API 的 showSaveFilePicker。
// 不可用、用户取消选择、权限被拒或 createWritable 失败时，
// 都转换成带明确原因的 WritePermissionError / SaveFailedError。
import { WritePermissionError, SaveFailedError } from '../audio/delivery-errors.js';

export function writeEntryAvailable() {
  return typeof window !== 'undefined' &&
    typeof window.showSaveFilePicker === 'function';
}

export function suggestedFileName(input, recipe) {
  const base = (input?.label || 'fold').replace(/\.wav$/i, '').replace(/[^\w一-鿿-]+/g, '-').slice(0, 60) || 'fold';
  return `${base}-${recipe?.mode === 'mono' ? 'mono' : 'stereo'}.wav`;
}

// 必须在用户手势的调用链中调用。返回 { handle, writable, name }。
export async function pickDeliveryFile(input, recipe) {
  if (!writeEntryAvailable()) {
    throw new WritePermissionError(
      '当前浏览器没有可用的本地写入入口（缺少 File System Access 的 showSaveFilePicker）。' +
      '请用最新版 Chrome/Edge 打开本工作台，或在服务器端用 node tools/deliver.js 交付。',
    );
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName: suggestedFileName(input, recipe),
      types: [{ description: 'PCM16 WAV', accept: { 'audio/wav': ['.wav'] } }],
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new WritePermissionError('未取得写入许可：你在“另存为”对话框中取消了选择，本次成品没有写入。');
    }
    if (error?.name === 'SecurityError' || error?.name === 'NotAllowedError') {
      throw new WritePermissionError(`未取得写入许可：浏览器拒绝了文件保存请求（${error.message || error.name}）。可检查站点权限或换用 Chrome/Edge。`);
    }
    throw new WritePermissionError(`未取得写入许可：无法打开本地保存入口（${error?.message || error}）。`);
  }

  let writable;
  try {
    writable = await handle.createWritable();
  } catch (error) {
    throw new WritePermissionError(`未取得写入许可：无法创建写入流（${error?.message || error}）。请在浏览器站点设置中允许文件编辑。`);
  }
  return { handle, writable, name: handle.name };
}

// 把 FileSystemWritableFileStream 包装成流式渲染所需的 sink。
export function fileSink(writable) {
  return {
    async write(chunk) {
      await writable.write(chunk); // 等待落盘/排队，形成背压且不堆积片段
    },
    async close() {
      await writable.close();
    },
    async abort() {
      try { await writable.abort(); } catch { /* 关闭路径上的二次错误忽略 */ }
    },
  };
}

export function wrapSaveError(error) {
  if (error instanceof WritePermissionError) return error;
  return new SaveFailedError(`保存失败：${error?.message || error}`, error);
}
