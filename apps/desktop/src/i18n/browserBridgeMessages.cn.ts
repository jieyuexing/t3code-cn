import type { DubErrorMessage } from "@t3tools/shared/browserDubTts.cn";
import { msg } from "gt-i18n";

import { m } from "./messages.ts";

const DUB_ERRORS = {
  startFailed: () =>
    m(msg({ context: "browser dubbing" })`Couldn’t start the local dubbing service`),
  notConfigured: () =>
    m(msg({ context: "browser dubbing" })`Local dubbing isn’t installed on this computer`),
  invalidWav: () =>
    m(msg({ context: "browser dubbing" })`The local dubbing service returned no usable WAV audio`),
  busy: () => m(msg({ context: "browser dubbing" })`Local dubbing is busy`),
  invalidInput: () =>
    m(msg({ context: "browser dubbing" })`The local dubbing service rejected this text`),
  invalidAudio: () =>
    m(msg({ context: "browser dubbing" })`The local dubbing service generated unusable audio`),
  synthesisFailed: () => m(msg({ context: "browser dubbing" })`Local dubbing failed`),
  timeout: () => m(msg({ context: "browser dubbing" })`Local dubbing timed out`),
  unreachable: () =>
    m(msg({ context: "browser dubbing" })`Couldn’t reach the local dubbing service`),
} satisfies Record<DubErrorMessage, () => string>;

export function dubErrorMessage(key: DubErrorMessage): string {
  return DUB_ERRORS[key]();
}

export const imageFetchMessages = {
  publicHttpsOnly: () =>
    m(msg({ context: "browser image translation" })`Only public HTTPS image URLs are supported`),
  redirectMissing: () =>
    m(msg({ context: "browser image translation" })`Image redirect has no destination`),
  redirectInvalid: () =>
    m(msg({ context: "browser image translation" })`Image redirect has an invalid destination`),
  redirectNotAllowed: () =>
    m(
      msg({
        context: "browser image translation",
      })`Image redirect destination must use public HTTPS`,
    ),
  tooManyRedirects: () =>
    m(msg({ context: "browser image translation" })`Too many image redirects`),
  fetchHttpError: (status: number) =>
    m(
      msg({
        context: "browser image translation",
      })`Couldn’t load the image (HTTP ${{ status: String(status) }})`,
    ),
  notImage: () => m(msg({ context: "browser image translation" })`The URL did not return an image`),
  invalidSize: () =>
    m(msg({ context: "browser image translation" })`The image is empty or exceeds 6 MB`),
  timeout: () => m(msg({ context: "browser image translation" })`Loading the image timed out`),
  fetchFailed: (detail: string) =>
    m(
      msg({ context: "browser image translation" })`Couldn’t load the image: ${{ detail: detail }}`,
    ),
};

export const ocrMessages = {
  httpError: (status: number) =>
    m(
      msg({
        context: "browser image translation",
      })`OCR service is temporarily unavailable (HTTP ${{ status: String(status) }})`,
    ),
  httpErrorWithDetail: (status: number, detail: string) =>
    m(
      msg({
        context: "browser image translation",
      })`OCR service is temporarily unavailable (HTTP ${{ status: String(status) }}): ${{ detail: detail }}`,
    ),
  empty: () => m(msg({ context: "browser image translation" })`No text was found in the image`),
  timeout: () => m(msg({ context: "browser image translation" })`OCR timed out`),
  unreachable: (detail: string) =>
    m(
      msg({
        context: "browser image translation",
      })`Couldn’t reach the OCR service: ${{ detail: detail }}`,
    ),
};
