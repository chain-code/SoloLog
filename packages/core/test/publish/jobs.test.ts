import { expect, it } from "vitest";
import { JobRunner } from "../../src/jobs/runner.ts";
import { silentLogger } from "../../src/logger.ts";
import { staleFiles } from "../../src/publish/jobs.ts";

it("P-5 只接受已结束的检查结果，发布中不能用上一个结果删文件", async () => {
  const runner = new JobRunner({onLog:()=>{}, onState:()=>{}});
  const remove = staleFiles(runner,silentLogger);
  function pending(resource:string) {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const {id} = runner.start({
      kind:"publish", resources:[resource], paths:[],
      async run(job) {
        job.result({privateCheck:{total:0,findings:[],deployRoot:""}});
        await gate;
        return {status:"success",message:"已核对"};
      },
    });
    return {id, finish};
  }
  const first = pending("first");
  const next = pending("next");
  try {
    await expect(remove(first.id,["a.html"])).rejects.toMatchObject({code:"bad_request"});
    first.finish();
    await expect.poll(()=>runner.get(first.id).status).toBe("success");
    await expect(remove(first.id,["a.html"])).rejects.toMatchObject({code:"busy", details:{jobId:next.id}});
    next.finish();
    await expect.poll(()=>runner.get(next.id).status).toBe("success");
    await expect(remove(first.id,["a.html"])).rejects.toThrow("不是私有检查找到的旧文件");
  } finally {
    first.finish();
    next.finish();
    await runner.cancelAll();
  }
});
