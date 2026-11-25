// 另一个进程拿着内容仓库的写锁（测跨进程的锁）：node hold-lock.ts <锁的路径> <拿多久，毫秒>
// 拿到以后在标准输出写 locked，放开以后写 released
import { silentLogger } from "../../src/logger.ts";
import { VaultLock } from "../../src/util/vaultLock.ts";

const [base = "", holdMs = "1000"] = process.argv.slice(2);
const lock = new VaultLock(base, silentLogger);
await lock.run(async () => {
  process.stdout.write("locked\n");
  await new Promise((resolve) => setTimeout(resolve, Number(holdMs)));
});
process.stdout.write("released\n");
