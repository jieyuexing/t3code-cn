import { expect, it, vi } from "vite-plus/test";

import { STUDY_SPEAK_CHANNEL } from "./StudyProtocol.cn.ts";
import { attachStudyGuest } from "./StudySpeech.cn.ts";

const children = vi.hoisted(
  () => [] as Array<{ readonly args: unknown; readonly kill: () => void }>,
);

vi.mock("node:child_process", () => ({
  execFile: (_command: string, args: unknown) => {
    const child = { args, kill: vi.fn() };
    children.push(child);
    return child;
  },
}));

it("ends the reading in progress on a new reading, a closed card, and detach", () => {
  const listeners = new Map<string, (event: unknown, raw: unknown) => void>();
  const mainFrame = {};
  const wc = {
    mainFrame,
    ipc: {
      on: (channel: string, listener: (event: unknown, raw: unknown) => void) =>
        listeners.set(channel, listener),
      off: vi.fn(),
    },
  } as unknown as Electron.WebContents;
  const detach = attachStudyGuest(wc);
  const send = (raw: unknown, senderFrame: unknown = mainFrame) =>
    listeners.get(STUDY_SPEAK_CHANNEL)?.({ senderFrame }, raw);

  send({ text: "take off", accent: "uk" });
  expect(children[0]?.args).toEqual(["-v", "Daniel", "--", "take off"]);
  send({ text: "take off", accent: "us" });
  expect(children[0]?.kill).toHaveBeenCalledOnce();
  expect(children[1]?.args).toEqual(["-v", "Samantha", "--", "take off"]);
  send({ stop: true }, {});
  expect(children[1]?.kill).not.toHaveBeenCalled();
  send({ stop: true });
  expect(children[1]?.kill).toHaveBeenCalledOnce();
  expect(children).toHaveLength(2);
  send({ text: "serendipity", accent: "us" });
  detach();
  expect(children[2]?.kill).toHaveBeenCalledOnce();
});
