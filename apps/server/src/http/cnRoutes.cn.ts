import * as Layer from "effect/Layer";

import { fileUploadRouteLayer } from "./fileUploadHttp.cn.ts";
import { hostPowerRouteLayer } from "./hostPowerHttp.cn.ts";

export const cnRouteLayer = Layer.mergeAll(fileUploadRouteLayer, hostPowerRouteLayer);
