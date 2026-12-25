import { z } from "zod";
import { packageType, type ResourceRef } from "./resources.ts";

/** MCP-03 投递只收说明。不能从外部指定资料号、读文件或改变公开范围。 */
export const assetCaptureSchema = z.object({
  requestId: z.string().trim().min(1).max(256),
  type: z.enum(["article", ...packageType.options]),
  title: z.string().trim().min(1).max(200),
  content: z.string().refine(text => text.trim().length > 0, "请提供内容"),
  source: z.string().trim().min(1).max(2048).optional(),
}).strict();
export type AssetCapture = z.infer<typeof assetCaptureSchema>;
export type CaptureResult =
  | { status:"pending"; draftId:string; target?:never }
  | { status:"archived"; draftId?:never; target?:ResourceRef }
  | { status:"expired" | "unknown"; draftId?:never; target?:never };
