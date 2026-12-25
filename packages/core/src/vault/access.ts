import { type WorkspaceFiles } from "./workspace.ts";

export type WorkspaceAccess = <T>(
  binding: string | undefined, action: (files: WorkspaceFiles, journal: string) => Promise<T>, enable?: boolean,
) => Promise<T>;

