import type { AssetScope } from "../access.ts";
import type { VaultSession } from "../../vault/session.ts";
import type { WorkspaceFiles } from "../../vault/workspace.ts";
import type { AssetCapture,CaptureResult } from "../../contract/capture.ts";

import { fromClient, receive } from "./capture.ts";
import { receiptStatus, requestKey } from "./receipts.ts";

export function createDelivery(session:VaultSession, root:()=>Promise<string>, denied:()=>never,
  receiptView:(files:WorkspaceFiles, scope:AssetScope, result:CaptureResult)=>Promise<CaptureResult>) {
  return async function collect(scope: AssetScope, request: string, input?: AssetCapture) {
    if (!scope.capture) denied();
    const key = requestKey(scope.sourceId,"mcp",scope.registrationId,request);
    return session.registered(await root(),scope.sourceId,scope.verify,async (files,journal) => {
      const result = input
        ? await receive(files,journal,scope.sourceId,key,fromClient(input,key),scope.verify)
        : await receiptStatus(files,key);
      return receiptView(files,scope,result);
    });
  };
}
