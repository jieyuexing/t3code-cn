// fork: 研究子会话的动作。两套移动界面各自传入状态、提示和导航，流程只有这一份。
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";

import { thrownErrorMessage } from "../errors/index.ts";
import { type EnvironmentThreadShell, threadRuntimeIsActive } from "../state/models.ts";
import {
  isResearchThreadReady,
  leaksCompanyData,
  researchLinkProblem,
  researchLinks,
  researchSummarySources,
  researchTagChanges,
  researchTagFor,
  researchTagOf,
  watchResearchLinks,
} from "../state/researchThreads.cn.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "../state/runtime.ts";
import type { createThreadEnvironmentAtoms } from "../state/threads.ts";
import type { ResearchCopy } from "./copy.cn.ts";
import {
  canHostResearch,
  keyOf,
  refOf,
  type ResearchAction,
  researchDraftAddition,
  researchRecords,
  researchReferences,
  type ResearchRequest,
  researchRoles,
  type ResearchSource,
  strictestRuntimeMode,
  type Thread,
  type ThreadRef,
} from "./threads.cn.ts";

type Failure = Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>;
type Messages = Parameters<typeof thrownErrorMessage>[1];
type ThreadCommands = ReturnType<typeof createThreadEnvironmentAtoms<unknown, unknown>>;

/** 一次关联的前后标签，撤销时用来确认还是自己写的那个。 */
interface LinkChange {
  readonly child: ThreadRef;
  readonly before: string | null;
  readonly after: string | null;
}

/** 调用方要放进新子会话的内容，和它自己的提示口径。 */
export interface ResearchSeed {
  /**
   * 占住主会话之后才取内容，取的时候连点也建不出第二个。返回 null 就不新建，原因由调用方提示；
   * 返回的函数在会话一建好就写，设置还没同步到也写，内容才不会丢。
   */
  readonly prepare: () => Promise<((target: ThreadRef) => Promise<unknown>) | null>;
  /** 同一主会话的上一个还没建完，这次没建。 */
  readonly busy: string;
  /** 会话建好了，内容没写进去。 */
  readonly unwritten: string;
  /** 设置没同步到，不给打开按钮。 */
  readonly unseen: string;
  /** 建好后不跳转，只弹这条提示，点 `open` 才过去。 */
  readonly ready: string;
  readonly open: string;
}

export interface ResearchHost {
  readonly registry: Parameters<typeof runAtomCommand>[0];
  readonly commands: Pick<ThreadCommands, "createResearch" | "readResearchBrief" | "setTag">;
  readonly copy: () => ResearchCopy | Promise<ResearchCopy>;
  readonly messages: () => Messages | Promise<Messages>;
  readonly newId: () => string;
  readonly canOperate: (environmentId: EnvironmentThreadShell["environmentId"]) => boolean;
  /** 全部会话，用来判断关联；`listed` 只有当前列得出来的，用来挑选。 */
  readonly threads: () => readonly Thread[];
  readonly listed: () => readonly Thread[];
  /** 等会话到达并满足 `ready`；超时返回 false。 */
  readonly waitForThread: (ref: ThreadRef, ready: (thread: Thread) => boolean) => Promise<boolean>;
  /** 这台设备的输入框里给该会话选了、还没发出去的权限。 */
  readonly pickedRuntimeMode: (ref: ThreadRef) => Promise<RuntimeMode | undefined>;
  /** 记下当前页面，返回的函数说明用户是否还停在这里。 */
  readonly watchPage: () => () => boolean;
  readonly open: (ref: ThreadRef, title: string) => void;
  readonly openOverview: (ref: ThreadRef) => void;
  readonly pick: (request: ResearchRequest) => void;
  readonly readDraft: (
    ref: ThreadRef,
  ) => Promise<{ readonly text: string; readonly records: readonly ComposerContextRecord[] }>;
  /** 接在草稿末尾；引用太多放不下时返回 false，草稿不变。 */
  readonly appendDraft: (
    ref: ThreadRef,
    text: string,
    records: ReturnType<typeof researchRecords>,
  ) => boolean;
  readonly notify: (
    message: string,
    action?: {
      readonly label: string;
      readonly run: () => void;
      /** 提示冒出来时用户多半在看别处，要停久一点。 */
      readonly lingers?: boolean;
    },
  ) => void;
  readonly alert: (title: string, message: string) => void;
}

export function createResearchActions(host: ResearchHost) {
  // 同一主会话同时只新建一条，连点菜单不会多出空会话。
  const creating = new Set<string>();

  const fail = async (title: string, failure?: Failure, hint?: string) => {
    if (failure && isAtomCommandInterrupted(failure)) return;
    const reason =
      failure && thrownErrorMessage(squashAtomCommandFailure(failure), await host.messages());
    host.alert(
      title,
      [hint, reason].filter(Boolean).join("\n") || (await host.copy()).unknownError,
    );
  };

  const permitted = (thread: Pick<Thread, "environmentId">, title: string, copy: ResearchCopy) => {
    if (host.canOperate(thread.environmentId)) return true;
    host.alert(title, copy.notPermitted);
    return false;
  };

  const find = (ref: ThreadRef, threads = host.threads()) =>
    threads.find(
      (thread) => thread.id === ref.threadId && thread.environmentId === ref.environmentId,
    );
  /** 被隐藏、归档或删除后就取不到，写入前都要再查一次。列表那份会晚一点更新，内容取实时的。 */
  const visible = (ref: ThreadRef) => find(ref, host.listed()) && find(ref);

  /**
   * 引用和正文一起接到草稿末尾。原有内容不动，也不发送。`prepare` 在草稿读好后、写入前才执行，
   * 中间不再等待，所以按它看到的状态写；返回字符串是不能写的原因。
   */
  const appendToDraft = async (
    target: ThreadRef,
    prepare: () =>
      | string
      | {
          readonly sources: readonly ResearchSource[];
          readonly compose: (references: readonly string[]) => string;
        },
  ): Promise<boolean> => {
    const copy = await host.copy();
    let draft: Awaited<ReturnType<ResearchHost["readDraft"]>>;
    try {
      draft = await host.readDraft(target);
    } catch {
      host.alert(copy.draftFailed, copy.unknownError);
      return false;
    }
    const content = prepare();
    if (typeof content === "string") {
      host.alert(copy.draftFailed, content);
      return false;
    }
    const records = researchRecords(draft.records, content.sources, host.newId);
    const addition = researchDraftAddition(
      draft.text,
      content.compose(researchReferences(records)),
    );
    if (addition === null || host.appendDraft(target, addition, records)) return true;
    host.alert(copy.draftFailed, copy.draftFull);
    return false;
  };

  const create = async (
    listed: Thread,
    start: "inherit" | "brief" | "blank",
    seed?: ResearchSeed,
  ) => {
    const copy = await host.copy();
    const mainRef = refOf(listed);
    const mainKey = keyOf(listed);
    if (creating.has(mainKey)) return seed && host.alert(copy.createFailed, seed.busy);
    if (!permitted(listed, copy.createFailed, copy)) return;
    if (!visible(mainRef)) return host.alert(copy.createFailed, copy.listChanged);
    creating.add(mainKey);
    const stillHere = host.watchPage();
    try {
      const write = seed && (await seed.prepare());
      if (write === null) return;
      const { environmentId } = listed;
      const brief =
        start === "brief"
          ? await runAtomCommand(
              host.registry,
              host.commands.readResearchBrief,
              { environmentId, input: { threadId: listed.id } },
              { reportFailure: false },
            )
          : null;
      if (brief?._tag === "Failure") return await fail(copy.createFailed, brief);
      let picked: RuntimeMode | undefined;
      try {
        picked = await host.pickedRuntimeMode(mainRef);
      } catch {
        // 读不到输入框里选的权限时不猜，免得用了更宽的。
        return host.alert(copy.createFailed, copy.unknownError);
      }
      // 摘录读的是此刻的内容，权限模式和保护标记也取此刻的。
      const thread = visible(mainRef);
      // 菜单或面板拿的是旧列表；这期间它可能被挂到别人下面，再建出的子会话会挂不上。
      const role = researchRoles(host.threads(), host.listed()).get(mainKey);
      if (!thread || !canHostResearch(thread, role, copy)) {
        return host.alert(copy.createFailed, copy.listChanged);
      }
      if (!permitted(thread, copy.createFailed, copy)) return;
      const target: ThreadRef = { environmentId, threadId: ThreadId.make(host.newId()) };
      const runtimeMode = strictestRuntimeMode(thread.runtimeMode, picked);
      const input = {
        commandId: CommandId.make(host.newId()),
        creationSource: "mobile" as const,
        targetThreadId: target.threadId,
        start: start === "inherit" ? ("inherit" as const) : ("blank" as const),
        // 分叉沿用服务器上的权限，比这里选的宽时要由共用命令收紧。
        ...(runtimeMode === thread.runtimeMode ? {} : { runtimeModeOverride: runtimeMode }),
        main: {
          id: thread.id,
          projectId: thread.projectId,
          modelSelection: thread.modelSelection,
          runtimeMode,
          interactionMode: thread.interactionMode,
          branch: thread.branch,
          worktreePath: thread.worktreePath,
          toolOverrides: thread.source.toolOverrides,
          group: thread.group,
          // 共用层只从里面挑出要继承的保护标记，普通业务标签不会带到新会话。
          tags: thread.source.tags ?? [],
        },
      };
      const created = await runAtomCommand(
        host.registry,
        host.commands.createResearch,
        { environmentId, input },
        { reportFailure: false },
      );
      if (created._tag === "Failure") {
        const hint = start === "inherit" ? copy.nothingToInherit : undefined;
        return await fail(copy.createFailed, created, hint);
      }
      if (write) {
        try {
          await write(target);
        } catch {
          return host.alert(copy.draftFailed, seed.unwritten);
        }
      }
      const ready = (shell: Thread) => isResearchThreadReady(shell, input.main);
      if (!(await host.waitForThread(target, ready))) {
        return host.notify(seed?.unseen ?? copy.createdUnseen);
      }
      if (brief) {
        await appendToDraft(target, () => {
          if (!host.canOperate(environmentId)) return copy.notPermitted;
          const main = visible(mainRef);
          const child = visible(target);
          // 新会话的保护标记按创建那一刻定；主会话之后才带上公司标记的，摘录不能再写进去。
          if (!main || !child || !ready(child) || leaksCompanyData(main, child)) {
            return copy.listChanged;
          }
          return {
            sources: [{ ref: mainRef, title: main.title }],
            compose: ([reference]) => copy.briefPrompt({ main: reference!, ...brief.value }),
          };
        });
      }
      const open = () => host.open(target, find(target)?.title ?? "");
      if (seed) host.notify(seed.ready, { label: seed.open, run: open, lingers: true });
      else if (stillHere()) open();
    } finally {
      creating.delete(mainKey);
    }
  };

  /** 按 `changes` 顺序写标签。中途失败就停，已写的部分仍是一个有效关联。 */
  const write = async (ref: ThreadRef, changes: ReturnType<typeof researchTagChanges>) => {
    for (const change of changes) {
      const result = await runAtomCommand(
        host.registry,
        host.commands.setTag,
        {
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, tag: change.tag, tagged: change.tagged },
        },
        { reportFailure: false },
      );
      if (result._tag === "Failure") {
        await fail((await host.copy()).linkFailed, result);
        return false;
      }
    }
    return true;
  };

  /** 只撤自己写的那一次。别的设备后来又改过的，保留它的结果并说明。 */
  const undo = async (changes: readonly LinkChange[]) => {
    const copy = await host.copy();
    let changed = false;
    for (const { child, before, after } of changes) {
      const current = find(child);
      const tag = current && researchTagOf(current);
      if (!current || (tag !== after && tag !== before)) {
        changed = true;
        continue;
      }
      if (!permitted(current, copy.linkFailed, copy)) return;
      // 自己写的还没同步回来时，看到的仍是 `before`，照列表算会以为没有要改的。
      const synced = tag === after;
      const written = await write(
        child,
        synced
          ? researchTagChanges(current, before)
          : [
              ...(before === null ? [] : [{ tag: before, tagged: true }]),
              ...(after === null ? [] : [{ tag: after, tagged: false }]),
            ],
      );
      if (!written) return;
    }
    if (changed) host.alert(copy.linkFailed, copy.listChanged);
  };

  /** 挂到 `main` 下；`null` 是解除关联。不能挂的会话跳过并说明原因。 */
  const link = async (children: readonly ThreadRef[], main: ThreadRef | null) => {
    const copy = await host.copy();
    const done: LinkChange[] = [];
    const skipped: string[] = [];
    let title = "";
    let changed = false;
    const untouched = watchResearchLinks(host.threads(), children);
    for (const ref of children) {
      // 弹窗开着、或前一条正在写的时候，会话可能被隐藏，别的设备也可能改过，每条都按最新状态再查。
      const child = visible(ref);
      const target = main && visible(main);
      if (main && !target) {
        changed = true;
        break;
      }
      if (!child || !untouched(child)) {
        // 已经看不见的会话不提它的标题。
        changed = true;
        continue;
      }
      if (!permitted(child, copy.linkFailed, copy)) break;
      const problem = target && researchLinkProblem(researchLinks(host.threads()), child, target);
      if (problem) {
        skipped.push(`${child.title}\n${copy.problems[problem]}`);
        continue;
      }
      const before = researchTagOf(child);
      const after = target ? researchTagFor(target.id) : null;
      if (await write(ref, researchTagChanges(child, after))) {
        done.push({ child: ref, before, after });
        title = target?.title ?? "";
      }
    }
    if (changed) skipped.push(copy.listChanged);
    if (skipped.length > 0) host.alert(copy.linkFailed, skipped.join("\n\n"));
    if (done.length === 0) return;
    host.notify(
      !main
        ? copy.unlinked
        : done.length === 1
          ? copy.linkedTo(title)
          : copy.linkedCount(done.length, title),
      { label: copy.undo, run: () => void undo(done) },
    );
  };

  /** 只汇总勾选过、写入那一刻仍列得出来且仍挂在主会话下的研究线。 */
  const summarize = async (mainRef: ThreadRef, picked: ReadonlySet<string>) => {
    const copy = await host.copy();
    if (!permitted(mainRef, copy.draftFailed, copy)) return;
    const added = await appendToDraft(mainRef, () => {
      const main = visible(mainRef);
      if (!main) return copy.listChanged;
      if (!host.canOperate(mainRef.environmentId)) return copy.notPermitted;
      const threads = host.threads();
      const shown = new Set(host.listed().map(keyOf));
      const chosen = researchSummarySources(
        threads.filter((thread) => shown.has(keyOf(thread))),
        researchLinks(threads),
        main,
        picked,
      );
      if (chosen.length === 0) return copy.listChanged;
      if (chosen.some((child) => leaksCompanyData(child, main))) return copy.draftProtected;
      return {
        sources: chosen.map((child) => ({ ref: refOf(child), title: child.title })),
        compose: (references) =>
          `${copy.summaryPrompt(
            chosen.map((child, index) => ({
              reference: references[index]!,
              running: threadRuntimeIsActive(child.runtime),
            })),
          )}\n`,
      };
    });
    if (!added) return;
    host.open(mainRef, find(mainRef)?.title ?? "");
    host.notify(copy.summaryDrafted);
  };

  const run = async (action: ResearchAction, thread: Thread) => {
    const copy = await host.copy();
    switch (action) {
      case "view":
        if (!visible(refOf(thread))) return host.alert(copy.menu, copy.listChanged);
        return host.openOverview(refOf(thread));
      case "inherit":
      case "brief":
      case "blank":
        return void create(thread, action);
      case "add":
      case "attach":
      case "summary":
        if (!permitted(thread, action === "summary" ? copy.draftFailed : copy.linkFailed, copy))
          return;
        if (!visible(refOf(thread))) return host.alert(copy.linkFailed, copy.listChanged);
        return host.pick({ kind: action, threadRef: refOf(thread) });
      case "open-main": {
        const main = researchLinks(host.threads()).get(keyOf(thread));
        if (!main || !visible(refOf(main))) return host.alert(copy.menu, copy.listChanged);
        return host.open(refOf(main), main.title);
      }
      case "unlink":
        return void link([refOf(thread)], null);
    }
  };

  return { run, create, link, summarize };
}
