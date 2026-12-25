import type { ResourceType } from "../contract/resources.ts";

/** 只由宿主从登记实例生成，不能从客户端参数反序列化。 */
export interface AssetScope {
  sourceId: string;
  registrationId: string;
  read: ResourceType[];
  includePrivate: boolean;
  capture: boolean;
  verify: () => Promise<void>;
}

