// oxlint-disable effecttsgo/node-builtin-import -- test setup only points an env var at a temp path.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { SERVICE_LAUNCHER_CONTEXT_ENV } from "../cloud/serviceProtocol.ts";

// Agents inside a managed T3 service inherit its home and launcher context; CI has neither.
for (const name of ["T3CODE_HOME", "T3_BOOT_SERVICE_UNIT", SERVICE_LAUNCHER_CONTEXT_ENV]) {
  delete process.env[name];
}
// fork(cn): 派发均衡与派活权在没有 ServerConfig 时退回读 ~/.t3/userdata，测试不能读到本机在用的配置。
process.env.T3_STATE_DIR = NodePath.join(NodeOS.tmpdir(), "t3-server-tests-no-cn-state");
