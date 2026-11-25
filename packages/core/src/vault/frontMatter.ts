import { parseDocument } from "yaml";
import type { DocProps } from "../contract/vault.ts";
import { isPlainObject } from "../util/text.ts";

export interface FrontMatterFields {
  /** 字段名都转成小写（Hugo 读 front matter 时字段名不分大小写：Draft 和 draft 是同一个） */
  fields: Record<string, unknown>;
  /** YAML 解析失败时的原因；这时 fields 是按行粗略读出的字段 */
  error?: string;
}

/**
 * 解析 front matter 的字段（inner 是两行 --- 之间的内容，拆分见 frontMatterEdit.ts 的 splitFile）：
 * 用 yaml 解析；解析失败时退回旧版的按行读法（「字段: 值」，去引号，认整数和 true/false），
 * 标题、排序和旧版保持一致。字段名转成小写。
 */
export function parseFrontMatterInner(inner: string): FrontMatterFields {
  if (!inner.trim()) {
    return { fields: {} };
  }
  const document = parseDocument(inner);
  if (document.errors.length > 0) {
    const firstError = document.errors[0]?.message.split("\n")[0] ?? "格式有误";
    return { fields: lowerKeys(parseLooseFrontMatter(inner)), error: firstError };
  }
  const value: unknown = document.toJS();
  if (value === null || value === undefined) {
    return { fields: {} };
  }
  if (!isPlainObject(value)) {
    return { fields: {}, error: "front matter 不是「字段: 值」的格式" };
  }
  return { fields: lowerKeys(value) };
}

function lowerKeys(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key.toLowerCase(), value]));
}

/** 旧版（Rust）的按行读法，只在 YAML 解析失败时用 */
export function parseLooseFrontMatter(inner: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const rawLine of inner.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) {
      continue;
    }
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key && value) {
      fields[key] = looseValue(value);
    }
  }
  return fields;
}

function looseValue(value: string): unknown {
  const quoted =
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")));
  if (quoted) {
    return value.slice(1, -1);
  }
  if (/^-?\d+$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) {
      return number;
    }
  }
  if (/^true$/i.test(value)) {
    return true;
  }
  if (/^false$/i.test(value)) {
    return false;
  }
  return value;
}

export function asText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

export function asInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Hugo 对 draft 的理解：布尔 true，或字符串 "true" */
export function isTrue(value: unknown): boolean {
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

function asTextList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(asText).filter((item): item is string => item !== undefined);
  }
  const single = asText(value);
  return single ? [single] : [];
}

/** 文章属性（docs/architecture.md 2.2 节） */
export function readDocProps(fields: Record<string, unknown>): DocProps {
  const date = fields.date instanceof Date ? fields.date.toISOString() : asText(fields.date);
  return {
    title: asText(fields.title),
    weight: asInteger(fields.weight),
    date,
    description: asText(fields.description),
    tags: asTextList(fields.tags),
    private: isTrue(fields.draft),
    flat: fields.bookflatsection === true,
    collapse: fields.bookcollapsesection === true,
  };
}
