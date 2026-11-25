/** 错误码（docs/architecture.md 4.1 节）。message 是给人看的中文。 */
export const ERROR_CODES = [
  "bad_request",
  "not_found",
  "conflict",
  "busy",
  "not_configured",
  "command_not_found",
  "typora_missing",
  "ai_error",
  "ai_refused",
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

export function errorMessage(error: unknown, fallback = "操作失败"): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === "string" && error) {
    return error;
  }
  return fallback;
}
