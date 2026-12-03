import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderInstanceId, TextGenerationError, type ModelSelection } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vite-plus/test";

import * as TextGeneration from "./TextGeneration.ts";
import {
  isTranslationTimeoutError,
  MAX_TRANSLATABLE_BODY_CHARS,
  translatePanelText,
} from "./textTranslate.cn.ts";

const MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};

const makeTextGenLayer = (
  impl: (
    input: TextGeneration.TranscriptionPostProcessingInput,
  ) => Effect.Effect<TextGeneration.TranscriptionPostProcessingResult, TextGenerationError>,
) =>
  Layer.succeed(
    TextGeneration.TextGeneration,
    TextGeneration.TextGeneration.of({
      generateTranscriptionPostProcessing: impl,
      generateCommitMessage: () => Effect.die("unused"),
      generatePrContent: () => Effect.die("unused"),
      generateBranchName: () => Effect.die("unused"),
      generateThreadTitle: () => Effect.die("unused"),
      generateReviewGuide: () => Effect.die("unused"),
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

describe("translatePanelText", () => {
  it.effect("protects fenced code blocks, nested fences, <pre>, inline code, and link URLs", () =>
    Effect.gen(function* () {
      const prompts: Array<string> = [];
      const body = [
        "Please read [the guide](https://example.com/docs/foo_(bar)) and run `` `echo hi` ``.",
        "",
        "````markdown",
        "Nested example:",
        "```ts",
        "const x = 1;",
        "```",
        "````",
        "",
        "~~~python",
        "print('hello')",
        "~~~",
        "",
        '<pre class="log">error: line 1\nline 2</pre>',
        "",
        "Also check `npm test` before merging.",
      ].join("\n");

      const result = yield* translatePanelText({
        body,
        modelSelection: MODEL_SELECTION,
      }).pipe(
        Effect.provide(
          makeTextGenLayer((input) => {
            prompts.push(input.prompt);
            const contentMatch = /<content>\n([\s\S]*)\n<\/content>/.exec(input.prompt);
            const content = contentMatch?.[1] ?? "";
            return Effect.succeed({
              transcription: content
                .replace("Please read", "请阅读")
                .replace("the guide", "指南")
                .replace("and run", "并运行")
                .replace("Also check", "还要检查")
                .replace("before merging.", "再合并。"),
            });
          }),
        ),
      );

      expect(prompts).toHaveLength(1);
      const sentPrompt = prompts[0]!;
      expect(sentPrompt).not.toContain("https://example.com/docs/foo_(bar)");
      expect(sentPrompt).not.toContain("const x = 1;");
      expect(sentPrompt).not.toContain("print('hello')");
      expect(sentPrompt).not.toContain("error: line 1");
      expect(sentPrompt).not.toContain("npm test");
      expect(sentPrompt).toContain("[the guide]([[T3_KEEP_");

      expect(result.truncated).toBe(false);
      expect(result.body).toContain("[指南](https://example.com/docs/foo_(bar))");
      expect(result.body).toContain("`` `echo hi` ``");
      expect(result.body).toContain(
        "````markdown\nNested example:\n```ts\nconst x = 1;\n```\n````",
      );
      expect(result.body).toContain("~~~python\nprint('hello')\n~~~");
      expect(result.body).toContain('<pre class="log">error: line 1\nline 2</pre>');
      expect(result.body).toContain("`npm test`");
      expect(result.body).not.toContain("[[T3_KEEP_");
    }),
  );

  it.effect("avoids collision when source text already contains [[T3_KEEP_0]]", () =>
    Effect.gen(function* () {
      const prompts: Array<string> = [];
      const body = "Keep literal [[T3_KEEP_0]] and protect `secret_cmd`.";

      const result = yield* translatePanelText({
        body,
        modelSelection: MODEL_SELECTION,
      }).pipe(
        Effect.provide(
          makeTextGenLayer((input) => {
            prompts.push(input.prompt);
            const content = /<content>\n([\s\S]*)\n<\/content>/.exec(input.prompt)?.[1] ?? "";
            return Effect.succeed({
              transcription: content
                .replace("Keep literal", "保留字面值")
                .replace("and protect", "并保护"),
            });
          }),
        ),
      );

      expect(prompts[0]).toContain("[[T3_KEEP_1_0]]");
      expect(prompts[0]).toContain("[[T3_KEEP_0]]");
      expect(result.body).toBe("保留字面值 [[T3_KEEP_0]] 并保护 `secret_cmd`.");
    }),
  );

  it.effect.each([
    {
      name: "missing placeholder",
      transform: (content: string) => content.replace("[[T3_KEEP_0]]", "dropped"),
    },
    {
      name: "duplicated placeholder",
      transform: (content: string) =>
        content.replace("[[T3_KEEP_0]]", "[[T3_KEEP_0]] [[T3_KEEP_0]]"),
    },
    {
      name: "corrupted placeholder with space",
      transform: (content: string) => content.replace("[[T3_KEEP_0]]", "[[T3_KEEP_ 0]]"),
    },
    {
      name: "forged extra placeholder",
      transform: (content: string) => `${content} [[T3_KEEP_99]]`,
    },
  ])("rejects $name and never leaks placeholder strings", ({ transform }) =>
    Effect.gen(function* () {
      const exit = yield* translatePanelText({
        body: "Run `npm test` now.",
        modelSelection: MODEL_SELECTION,
      }).pipe(
        Effect.provide(
          makeTextGenLayer((input) => {
            const content = /<content>\n([\s\S]*)\n<\/content>/.exec(input.prompt)?.[1] ?? "";
            return Effect.succeed({ transcription: transform(content) });
          }),
        ),
        Effect.exit,
      );

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const error = exit.cause.reasons[0];
        expect(error?._tag).toBe("Fail");
        if (error?._tag === "Fail") {
          expect(error.error).toBeInstanceOf(TextGenerationError);
          expect(error.error.detail).toContain("校验失败");
          expect(error.error.detail).not.toContain("[[T3_KEEP_");
        }
      }
    }),
  );

  it.effect(
    "truncates long body at paragraph boundary beyond 10,000 chars and keeps tail verbatim",
    () =>
      Effect.gen(function* () {
        const firstPara = `${"Hello world. ".repeat(450)}first-end`;
        const secondPara = `${"Untranslated tail. ".repeat(450)}with \`tailCode()\``;
        expect(firstPara.length).toBeLessThan(MAX_TRANSLATABLE_BODY_CHARS);
        expect(firstPara.length + secondPara.length).toBeGreaterThan(MAX_TRANSLATABLE_BODY_CHARS);

        const prompts: Array<string> = [];
        const result = yield* translatePanelText({
          body: `${firstPara}\n\n${secondPara}`,
          modelSelection: MODEL_SELECTION,
        }).pipe(
          Effect.provide(
            makeTextGenLayer((input) => {
              prompts.push(input.prompt);
              const content = /<content>\n([\s\S]*)\n<\/content>/.exec(input.prompt)?.[1] ?? "";
              return Effect.succeed({
                transcription: content.replace("first-end", "第一段结束"),
              });
            }),
          ),
        );

        expect(prompts[0]).not.toContain("Untranslated tail.");
        expect(prompts[0]).not.toContain("tailCode()");
        expect(result.truncated).toBe(true);
        expect(result.body).toContain("第一段结束\n\n");
        expect(result.body).toContain("Untranslated tail.");
        expect(result.body).toContain("`tailCode()`");
      }),
  );

  it.effect("translates title and body in a single request and rejects broken separator", () =>
    Effect.gen(function* () {
      let calls = 0;
      const result = yield* translatePanelText({
        title: "Fix `auth` crash",
        body: "See [details](https://example.com/1).",
        modelSelection: MODEL_SELECTION,
      }).pipe(
        Effect.provide(
          makeTextGenLayer((input) => {
            calls += 1;
            const title = /<title>\n([\s\S]*)\n<\/title>/.exec(input.prompt)?.[1] ?? "";
            const body = /<body_text>\n([\s\S]*)\n<\/body_text>/.exec(input.prompt)?.[1] ?? "";
            const marker = /exact separator (\[\[T3_SPLIT_\d+\]\])/.exec(input.prompt)?.[1] ?? "";
            return Effect.succeed({
              transcription: `${title.replace("Fix", "修复").replace("crash", "崩溃")}\n${marker}\n${body.replace("See", "查看").replace("details", "详情")}`,
            });
          }),
        ),
      );

      expect(calls).toBe(1);
      expect(result.title).toBe("修复 `auth` 崩溃");
      expect(result.body).toBe("查看 [详情](https://example.com/1).");
      expect(result.truncated).toBe(false);

      const broken = yield* translatePanelText({
        title: "Fix bug",
        body: "Body text",
        modelSelection: MODEL_SELECTION,
      }).pipe(
        Effect.provide(
          makeTextGenLayer(() =>
            Effect.succeed({ transcription: "Only one segment without marker" }),
          ),
        ),
        Effect.exit,
      );
      expect(Exit.isFailure(broken)).toBe(true);
    }),
  );

  it.effect("times out and interrupts the underlying TextGeneration effect", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();

      const fiber = yield* translatePanelText({
        body: "Slow text",
        modelSelection: MODEL_SELECTION,
        timeoutMs: 50,
      }).pipe(
        Effect.provide(
          makeTextGenLayer(() =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            ),
          ),
        ),
        Effect.forkChild,
      );

      yield* Deferred.await(started);
      yield* TestClock.adjust("60 millis");
      const exit = yield* Fiber.await(fiber);
      yield* Deferred.await(interrupted);

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const reason = exit.cause.reasons[0];
        expect(reason?._tag).toBe("Fail");
        if (reason?._tag === "Fail") {
          expect(isTranslationTimeoutError(reason.error)).toBe(true);
        }
      }
    }),
  );
});
