/** 错误码（docs/architecture.md 4.1 节）。message 是给人看的中文。 */
export const ERROR_CODES = [
  "bad_request",
  "not_found",
  "conflict",
  "busy",
  "not_configured",
  "command_not_found",
  "ai_error",
  "image_error",
  "cancelled",
  "internal",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * 业务错误。经 IPC 传给界面时，主进程把 code、details 放进 tRPC 错误的 data 里
 * （data.appCode、data.details，docs/architecture.md 4.1 节）。
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

function timeoutError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  if ("name" in error && error.name === "TimeoutError") return true;
  return "code" in error && (error.code === "ETIMEDOUT" || error.code === "UND_ERR_CONNECT_TIMEOUT");
}

/** HTTP 返回超时状态，或 fetch 将连接超时放进异常的 cause。 */
export function isRequestTimeout(value: unknown): boolean {
  if (typeof value === "number") return value === 408 || value === 504;
  return value instanceof Error && (timeoutError(value) || timeoutError(value.cause));
}

export function errorMessage(error: unknown, fallback = "操作失败"): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error) {
    return error;
  }
  return fallback;
}

export function invalid(message: string, field = "files"): never {
  throw new AppError("bad_request", message, { field });
}

export function conflict(message = "内容已变化，请保留输入并重新核对"): never {
  throw new AppError("conflict", message);
}
