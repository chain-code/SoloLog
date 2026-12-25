/** PUB-01 详情保留自身开关。祖先不明确时禁止公开。 */
export function isPublic(item: { private: boolean; inherited: boolean }): boolean {
  return item.private === false && item.inherited === false;
}
