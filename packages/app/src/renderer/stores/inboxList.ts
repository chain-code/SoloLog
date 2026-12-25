import type { DraftInput } from "@sololog/core/contract";

export function dayGroup(updated: number, now: Date): string {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  if (updated >= date.getTime()) return "今天";
  date.setDate(date.getDate() - 1);
  return updated >= date.getTime() ? "昨天" : "更早";
}

export function matchesDraft(
  item: Pick<DraftInput, "title" | "body" | "source" | "type">,
  query: string,
  type: DraftInput["type"] | "all",
  origin: string,
): boolean {
  if (type !== "all" && item.type !== type) return false;
  const text = query.trim().toLowerCase();
  return [item.title, item.body, item.source?.path, origin].some(value => value?.toLowerCase().includes(text));
}
