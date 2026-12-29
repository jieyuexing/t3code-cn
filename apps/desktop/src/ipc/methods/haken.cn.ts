import {
  HakenMeetingDetailResultSchema,
  HakenMeetingGetInputSchema,
  HakenMeetingListInputSchema,
  HakenMeetingListResultSchema,
  HakenMeetingStatusResultSchema,
  HakenNativeLinkTargetSchema,
  HakenOpenNativeResultSchema,
  HakenTranslateInputSchema,
  HakenTranslateResultSchema,
} from "@t3tools/contracts/hakenDesktop.cn";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import {
  isAllowedHakenNativeUrl,
  makeHakenDesktopService,
  type HakenDesktopDeps,
} from "../../haken/hakenDesktop.cn.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export class HakenDesktopRuntime extends Context.Service<
  HakenDesktopRuntime,
  Omit<HakenDesktopDeps, "platform">
>()("@t3tools/desktop/ipc/methods/haken.cn/HakenDesktopRuntime") {}

// Kept separate from ElectronShell.openExternal and loaded lazily so tests need zero vi.mock("electron").
const openAllowedHakenUrl = async (url: string): Promise<boolean> => {
  if (!isAllowedHakenNativeUrl(url)) return false;
  const electron = await import("electron");
  return electron.shell.openExternal(url).then(
    () => true,
    () => false,
  );
};

const serviceFor = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const runtime = yield* Effect.serviceOption(HakenDesktopRuntime);
  return makeHakenDesktopService({
    platform: environment.platform,
    ...(Option.isSome(runtime) ? runtime.value : { openUrl: openAllowedHakenUrl }),
  });
});

export const hakenListMeetings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HAKEN_LIST_MEETINGS_CHANNEL,
  payload: Schema.UndefinedOr(HakenMeetingListInputSchema),
  result: HakenMeetingListResultSchema,
  handler: Effect.fn("desktop.ipc.haken.listMeetings")(function* (input) {
    const service = yield* serviceFor;
    return yield* Effect.promise(() => service.listMeetings(input));
  }),
});

export const hakenGetMeeting = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HAKEN_GET_MEETING_CHANNEL,
  payload: HakenMeetingGetInputSchema,
  result: HakenMeetingDetailResultSchema,
  handler: Effect.fn("desktop.ipc.haken.getMeeting")(function* (input) {
    const service = yield* serviceFor;
    return yield* Effect.promise(() => service.getMeeting(input));
  }),
});

export const hakenGetMeetingStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HAKEN_GET_MEETING_STATUS_CHANNEL,
  payload: Schema.Void,
  result: HakenMeetingStatusResultSchema,
  handler: Effect.fn("desktop.ipc.haken.getMeetingStatus")(function* () {
    const service = yield* serviceFor;
    return yield* Effect.promise(() => service.getMeetingStatus());
  }),
});

// 设置页可能在上一次 CLI 调用返回前被关闭再打开。等待命令结束再释放，避免重复调用模型。
let translationInProgress = false;

export const hakenTranslate = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HAKEN_TRANSLATE_CHANNEL,
  payload: HakenTranslateInputSchema,
  result: HakenTranslateResultSchema,
  handler: Effect.fn("desktop.ipc.haken.translate")(function* (input) {
    const service = yield* serviceFor;
    return yield* Effect.promise(async () => {
      if (translationInProgress) {
        return {
          ok: false,
          code: "translation_busy",
          message: "Translation in progress.",
        } as const;
      }
      translationInProgress = true;
      try {
        return await service.translate(input);
      } finally {
        translationInProgress = false;
      }
    });
  }),
});

export const hakenOpenNative = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.HAKEN_OPEN_NATIVE_CHANNEL,
  payload: HakenNativeLinkTargetSchema,
  result: HakenOpenNativeResultSchema,
  handler: Effect.fn("desktop.ipc.haken.openNative")(function* (target) {
    const service = yield* serviceFor;
    return yield* Effect.promise(() => service.openNative(target));
  }),
});
