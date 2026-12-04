// 长节目交付流程中的可区分错误类型。
// 浏览器与 Node 侧都用 code 判断失败原因，便于工作台给出明确提示。
export class DeliveryError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'DeliveryError';
    this.code = code || 'DELIVERY_FAILED';
  }
}

export class WavFormatError extends DeliveryError {
  constructor(message) {
    super(message, 'WAV_FORMAT');
    this.name = 'WavFormatError';
  }
}

// 源文件的音频数据（或 RIFF 声明范围）在读取结束前中断。
export class WavTruncatedError extends WavFormatError {
  constructor(message = '源文件的音频数据尾部被截断，无法完成交付。') {
    super(message);
    this.code = 'WAV_TRUNCATED';
    this.name = 'WavTruncatedError';
  }
}

// 用户取消了本次交付（分析或编码写入阶段）。
export class DeliveryCancelledError extends DeliveryError {
  constructor(message = '本次交付已取消。') {
    super(message, 'DELIVERY_CANCELLED');
    this.name = 'DeliveryCancelledError';
  }
}

// 浏览器本地写入入口不可用，或用户未授予文件写入许可。
export class WritePermissionError extends DeliveryError {
  constructor(message) {
    super(message, 'WRITE_PERMISSION_DENIED');
    this.name = 'WritePermissionError';
  }
}

// 写入暂存/交付文件过程中失败（磁盘、配额、流错误等）。
export class SaveFailedError extends DeliveryError {
  constructor(message, cause) {
    super(message, 'SAVE_FAILED');
    this.name = 'SaveFailedError';
    if (cause) this.cause = cause;
  }
}

export function isDeliveryFailure(error) {
  return error instanceof DeliveryError || !!error?.code;
}

export function failureReason(error) {
  if (!error) return '未知错误';
  if (error instanceof DeliveryCancelledError) return '已取消';
  if (error instanceof WavTruncatedError) return error.message || '源文件音频数据尾部截断';
  if (error instanceof WritePermissionError) return error.message || '未取得写入许可';
  if (error instanceof SaveFailedError) return error.message || '保存失败';
  return error.message || String(error);
}
