import { z } from "zod";
import { LIBRARIES, type LibraryKey } from "./libraries.ts";

export interface PublicItem {
  library: LibraryKey;
  title: string;
  route: string;
  change?: "added" | "changed" | "same";
}

export interface PublicCount {
  library: LibraryKey;
  visible: number;
  excluded: number;
  reasons: string[];
}

export interface PublishReview {
  binding: string;
  ticket: string;
  selected: LibraryKey[];
  target: string;
  branch: string;
  command: string;
  theme: string;
  appearance: boolean;
  fullReview: boolean;
  items: PublicItem[];
  reused: PublicItem[];
  withdrawn: PublicItem[];
  counts: PublicCount[];
  previous: string[];
  removed?: string[];
  stale: string[];
  notice: string;
}

const binding = z.uuid();
const selected = z.array(z.enum(LIBRARIES.map(({ key }) => key))).min(1).max(LIBRARIES.length)
  .refine((keys) => new Set(keys).size === keys.length, "栏目不能重复");
export const publicationInputs = {
  "publish.counts": z.strictObject({ binding }),
  "publish.review": z.strictObject({ binding, selected, fullReview: z.literal(true).optional() }),
};
export const publishApproval = z.strictObject({
  binding, ticket: z.uuid(), confirmed: z.literal(true), clean: z.array(z.string().min(1)).optional(),
});
export type PublishApproval = z.infer<typeof publishApproval>;
export type ReviewRequest = z.infer<(typeof publicationInputs)["publish.review"]>;
