import { describe, expect, it } from "vite-plus/test";
import {
  createMediaCaptureGate,
  mediaCaptureDecision,
  type MediaCaptureRequest,
} from "./mediaCapture.cn";

let nextLock = 0;
const req = (origin: string, audio: boolean, video: boolean): MediaCaptureRequest => ({
  origin,
  audio,
  video,
  lockIdentifier: ++nextLock,
});

describe("浏览器面板camera与microphone", () => {
  it("按网站加设备判定：缺哪样问哪样，非网页直接拒", () => {
    const none = new Set<string>();
    expect(mediaCaptureDecision(req("https://meet.example.com/", true, true), none)).toEqual({
      host: "meet.example.com",
      devices: "camera and microphone",
      keys: ["https://meet.example.com video", "https://meet.example.com audio"],
    });
    const mic = new Set(["https://meet.example.com audio"]);
    expect(mediaCaptureDecision(req("https://meet.example.com/", true, false), mic)).toBe("allow");
    expect(mediaCaptureDecision(req("https://meet.example.com/", true, true), mic)).toMatchObject({
      devices: "camera",
    });
    for (const origin of ["https://meet.example.com:8443/", "http://meet.example.com/"]) {
      expect(mediaCaptureDecision(req(origin, true, false), mic)).not.toBe("allow");
    }
    for (const origin of ["about:blank", "data:text/html,x", "file:///sdcard/a.html", "", "null"]) {
      expect(mediaCaptureDecision(req(origin, true, true), mic)).toBe("deny");
    }
    expect(mediaCaptureDecision(req("https://meet.example.com/", false, false), none)).toBe("deny");
  });

  it("排队一次只问一个，每个请求都回复，允许过的不再问", () => {
    const asks: { host: string; devices: string; answer: (ok: boolean) => void }[] = [];
    const replies: [number, boolean][] = [];
    const gate = createMediaCaptureGate(
      (site, answer) => asks.push({ ...site, answer }),
      (lock, ok) => replies.push([lock, ok]),
    );
    const mic = req("https://a.com/", true, false);
    const cam = req("https://a.com/", false, true);
    const micAgain = req("https://a.com/", true, false);
    const blank = req("about:blank", true, false);
    gate(mic);
    gate(cam);
    gate(micAgain);
    gate(blank);
    expect(asks.map((a) => a.devices)).toEqual(["microphone"]);
    expect(replies).toEqual([]);

    asks[0]?.answer(true);
    asks[0]?.answer(false);
    expect(asks.map((a) => a.devices)).toEqual(["microphone", "camera"]);
    expect(replies).toEqual([[mic.lockIdentifier, true]]);

    asks[1]?.answer(false);
    expect(replies).toEqual([
      [mic.lockIdentifier, true],
      [cam.lockIdentifier, false],
      [micAgain.lockIdentifier, true],
      [blank.lockIdentifier, false],
    ]);
    expect(asks).toHaveLength(2);
  });
});
