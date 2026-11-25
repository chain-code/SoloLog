import { errorMessage, type ErrorCode } from "@sololog/core/contract";
import { createTRPCClient, TRPCClientError } from "@trpc/client";
import { ipcLink } from "electron-trpc/renderer";
import type { AppRouter } from "../../main/router.ts";

/**
 * 主进程的命令（docs/architecture.md 4.1、4.2 节）：tRPC 客户端，经 electron-trpc 走 IPC。
 * 类型来自主进程的路由（只引类型）；失败时抛 TRPCClientError，message 是中文，data.appCode 是错误码。
 * 界面里只有这里连主进程。
 */
export const api = createTRPCClient<AppRouter>({ links: [ipcLink()] });

export function messageOf(error: unknown, fallback = "操作失败"): string {
  return errorMessage(error, fallback);
}

function errorData(error: unknown) {
  return error instanceof TRPCClientError ? (error as TRPCClientError<AppRouter>).data : undefined;
}

/** 失败的错误码（docs/architecture.md 4.1 节）；不是命令的错误时为 undefined */
export function errorCode(error: unknown): ErrorCode | undefined {
  return errorData(error)?.appCode;
}

/** 业务错误指明的设置项（details.field），表单用它把错误显示在对应的输入框下 */
export function errorField(error: unknown): string | undefined {
  const field = errorData(error)?.details?.field;
  return typeof field === "string" ? field : undefined;
}

/** busy 错误里占用着仓库的那个任务（details.jobId，J-2） */
export function busyJobId(error: unknown): string | undefined {
  const jobId = errorData(error)?.details?.jobId;
  return typeof jobId === "string" ? jobId : undefined;
}
