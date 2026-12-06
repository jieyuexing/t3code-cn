import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

const MODULE_DIR = NodePath.join(import.meta.dirname, "../../../modules/t3-voice-assistant-cn");
const read = (path: string) => NodeFS.readFileSync(NodePath.join(MODULE_DIR, path), "utf8");

const listeners = new Map<string, (event: unknown) => void>();
const native = {
  speak: vi.fn(),
  stop: vi.fn(),
  enabledThreads: () => [],
  setThreadEnabled: vi.fn(),
  addListener: (event: string, listener: (event: unknown) => void) => {
    listeners.set(event, listener);
    return { remove: () => listeners.delete(event) };
  },
};
vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));

describe("native module", () => {
  it("declares the TTS service query Android 11+ needs to bind the system engine", () => {
    expect(read("android/src/main/AndroidManifest.xml")).toMatch(
      /<queries>\s*<intent>\s*<action android:name="android\.intent\.action\.TTS_SERVICE"\s*\/>/,
    );
  });

  it("is Android only and named apart from upstream's read-aloud feature", () => {
    const config = JSON.parse(read("expo-module.config.json"));
    expect(config.platforms).toEqual(["android"]);
    const kotlin = read(
      "android/src/main/java/expo/modules/t3voiceassistantcn/T3VoiceAssistantCnModule.kt",
    );
    expect(kotlin).toContain('Name("T3VoiceAssistantCn")');
    for (const source of [kotlin, JSON.stringify(config)]) {
      expect(source).not.toMatch(/read-?aloud/i);
    }
  });

  it("reports speaking only when it changes", async () => {
    const { createNativeSpeaker, voiceAssistantNative } = await import("./speaker.cn");
    expect(voiceAssistantNative).toBe(native);
    const speaker = createNativeSpeaker(
      native as unknown as Parameters<typeof createNativeSpeaker>[0],
    );
    const changes: boolean[] = [];
    speaker.subscribe(() => changes.push(speaker.isSpeaking()));
    const emit = listeners.get("onSpeakingChange");
    emit?.({ speaking: true });
    emit?.({ speaking: true });
    emit?.({ speaking: false });
    expect(changes).toEqual([true, false]);
  });
});
