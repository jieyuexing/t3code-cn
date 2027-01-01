import * as Layer from "effect/Layer";

import * as LiveCamera from "../liveCamera/LiveCamera.cn.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { autoTagReactorLayer } from "../orchestration-v2/autoTagReactor.cn.ts";
import * as ProcessRunner from "../processRunner.ts";
import { autoTagRulesRouteLayer } from "./autoTagRulesHttp.cn.ts";
import { browserBookmarksRouteLayer } from "./browserBookmarksHttp.cn.ts";
import { browserDubRouteLayer } from "./browserDubHttp.cn.ts";
import { browserStudyRouteLayer } from "./browserStudyHttp.cn.ts";
import { browserUserscriptsRouteLayer } from "./browserUserscriptsHttp.cn.ts";
import { cnRailRouteLayer } from "./cnRailHttp.cn.ts";
import { cnSshRouteLayer } from "./cnSshHttp.cn.ts";
import { cnStatusRouteLayer } from "./cnStatusHttp.cn.ts";
import { dockerStatusRouteLayer } from "./dockerStatusHttp.cn.ts";
import { fileUploadRouteLayer } from "./fileUploadHttp.cn.ts";
import { handoffNestedRepositoriesRouteLayer } from "./handoffNestedRepositoriesHttp.cn.ts";
import { hostPowerRouteLayer } from "./hostPowerHttp.cn.ts";
import { liveCameraRouteLayer } from "./liveCameraHttp.cn.ts";
import { pluginsRouteLayer } from "./pluginsHttp.cn.ts";

export const cnRouteLayer = Layer.mergeAll(
  fileUploadRouteLayer,
  hostPowerRouteLayer,
  browserBookmarksRouteLayer,
  browserDubRouteLayer,
  browserStudyRouteLayer,
  browserUserscriptsRouteLayer,
  cnRailRouteLayer,
  cnSshRouteLayer,
  cnStatusRouteLayer,
  dockerStatusRouteLayer.pipe(Layer.provide(ProcessRunner.layer)),
  pluginsRouteLayer,
  handoffNestedRepositoriesRouteLayer.pipe(Layer.provide(ProcessRunner.layer)),
  autoTagRulesRouteLayer,
  autoTagReactorLayer.pipe(Layer.provide(ProjectionStore.layer)),
  // 与 /mcp 的 camera_* 工具靠 layer 记忆化共用同一个实例。
  liveCameraRouteLayer.pipe(Layer.provide(LiveCamera.layer)),
);
