/** UP-01 同一规则用于资料核对、命令日志和最终报错。命中时整行隐藏。 */
export function credential(text: string): boolean {
  return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|glpat-|sk-)[\w-]{16,}|https?:\/\/[^/\s@]+@/i.test(text)
    || /\b(?:api[_-]?key|access[_-]?key[_-]?secret|password|passwd|secret|token|authorization)["']?\s*[:=]\s*["']?(?:Bearer\s+)?[^\s"',}{]{6,}/i.test(text);
}
