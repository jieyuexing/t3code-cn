import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  type ResearchLinks,
  researchChildren,
  researchLinkProblem,
  researchLinks,
  hasResearchContent,
  leaksCompanyData,
  researchSummarySources,
} from "@t3tools/client-runtime/state/research-threads";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { MessagesSquareIcon } from "lucide-react";
import { useId, useState } from "react";

import { DialogWindow } from "~/components/DialogWindow";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";

import { CompanyShield } from "../companyShield/CompanyShield.cn";
import {
  closeResearchDialog,
  type ResearchDialogRequest,
  useResearchDialog,
} from "./researchDialog.cn";
import { useResearchCopy } from "./copy.cn";
import { keyOf, refOf, type Thread } from "./researchFlow.cn";
import { useResearchActions } from "./useResearchActions.cn";

const MAX_ROWS = 100;

export function ResearchDialogHost() {
  const request = useResearchDialog((state) => state.request);
  if (!request) return null;
  const close = () => closeResearchDialog(request);
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ResearchDialog request={request} close={close} />
    </DialogWindow>
  );
}

function ResearchDialog(props: {
  readonly request: ResearchDialogRequest;
  readonly close: () => void;
}) {
  const { request, close } = props;
  const threads = useAtomValue(environmentThreadShells.visibleThreadShellsAtom);
  // 关联按全部会话判断，隐藏的研究线也算数，只是不列出来。
  const links = researchLinks(useAtomValue(environmentThreadShells.threadShellsAtom));
  const threadKey = scopedThreadKey(request.threadRef);
  const thread = threads.find((candidate) => keyOf(candidate) === threadKey);
  // 本会话消失过一次就作废：再出现时不接着用之前的勾选。
  const [gone, setGone] = useState(false);
  if (!thread && !gone) setGone(true);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        {!thread || gone ? (
          <GoneBody kind={request.kind} close={close} />
        ) : request.kind === "summary" ? (
          <SummaryBody thread={thread} threads={threads} links={links} close={close} />
        ) : (
          <LinkBody
            thread={thread}
            threads={threads}
            links={links}
            close={close}
            kind={request.kind}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

interface BodyProps {
  readonly thread: Thread;
  readonly threads: readonly Thread[];
  readonly links: ResearchLinks<Thread>;
  readonly close: () => void;
}

function Header(props: { readonly title: string; readonly description: string }) {
  return (
    <DialogHeader>
      <DialogTitle>
        <span className="flex items-center gap-2">
          <MessagesSquareIcon className="size-4" />
          {props.title}
        </span>
      </DialogTitle>
      <DialogDescription>{props.description}</DialogDescription>
    </DialogHeader>
  );
}

function GoneBody({ kind, close }: Pick<ResearchDialogRequest, "kind"> & Pick<BodyProps, "close">) {
  const copy = useResearchCopy();
  const titles = {
    add: copy.pickChildrenTitle,
    attach: copy.pickMainTitle,
    summary: copy.summaryTitle,
  };
  return (
    <>
      <Header title={titles[kind]} description={copy.listChanged} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          {copy.cancel}
        </Button>
      </DialogFooter>
    </>
  );
}

// 整行可点由标题的点击区铺满实现；盾牌盖在它上面，看说明不会勾选或打开会话。
const ROW_CLASS =
  "relative flex min-h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent";
const ROW_HIT_CLASS = "min-w-0 cursor-pointer truncate after:absolute after:inset-0";

function ThreadCheckbox(props: {
  readonly thread: Thread;
  readonly note?: string | null;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const noteId = useId();
  return (
    <div className={cn(ROW_CLASS, "has-disabled:opacity-60")}>
      <Checkbox
        id={id}
        aria-describedby={props.note ? noteId : undefined}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={props.onChange}
      />
      <label
        htmlFor={id}
        className={cn(ROW_HIT_CLASS, props.disabled && "cursor-default")}
        dir={textDirection(props.thread.title)}
      >
        {props.thread.title}
      </label>
      <CompanyShield tags={props.thread.source.tags} className="z-10" />
      {props.note ? (
        <span id={noteId} className="ml-auto shrink-0 text-xs text-muted-foreground">
          {props.note}
        </span>
      ) : null}
    </div>
  );
}

const toggled = (keys: ReadonlySet<string>, key: string, on: boolean) => {
  const next = new Set(keys);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

function LinkBody({ thread, threads, links, close, kind }: BodyProps & { kind: "add" | "attach" }) {
  const { copy, link } = useResearchActions();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const delegated = useAtomValue(environmentThreadShells.delegatedUnderParentAtom);
  const words = query.trim().toLowerCase().split(/\s+/);
  const candidates = filterVisibleThreadListThreads(threads, {
    environmentId: thread.environmentId,
    delegatedUnderParent: delegated,
  })
    .filter(
      (candidate) =>
        words.every((word) => candidate.title.toLowerCase().includes(word)) &&
        (kind === "add"
          ? researchLinkProblem(links, candidate, thread)
          : researchLinkProblem(links, thread, candidate)) === null,
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, MAX_ROWS);
  const submit = () => {
    close();
    void link(
      threads.filter((candidate) => picked.has(keyOf(candidate))),
      thread,
    );
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {kind === "add" ? (
        <Header
          title={copy.pickChildrenTitle}
          description={copy.pickChildrenDescription(thread.title)}
        />
      ) : (
        <Header title={copy.pickMainTitle} description={copy.pickMainDescription} />
      )}
      <DialogPanel>
        <Input
          aria-label={copy.search}
          autoFocus
          placeholder={copy.search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="mt-3 flex max-h-72 flex-col overflow-y-auto">
          {candidates.length === 0 ? (
            <p className="px-2 py-3 text-sm text-muted-foreground">{copy.noMatches}</p>
          ) : null}
          {candidates.map((candidate) =>
            kind === "add" ? (
              <ThreadCheckbox
                key={keyOf(candidate)}
                thread={candidate}
                checked={picked.has(keyOf(candidate))}
                onChange={(on) => setPicked((keys) => toggled(keys, keyOf(candidate), on))}
              />
            ) : (
              <div key={keyOf(candidate)} className={ROW_CLASS}>
                <button
                  type="button"
                  className={cn(ROW_HIT_CLASS, "text-left")}
                  dir={textDirection(candidate.title)}
                  onClick={() => {
                    close();
                    void link([thread], candidate);
                  }}
                >
                  {candidate.title}
                </button>
                <CompanyShield tags={candidate.source.tags} className="z-10" />
              </div>
            ),
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          {copy.cancel}
        </Button>
        {kind === "add" ? (
          <Button type="submit" disabled={picked.size === 0}>
            {copy.link}
          </Button>
        ) : null}
      </DialogFooter>
    </form>
  );
}

function SummaryBody({ thread, threads, links, close }: BodyProps) {
  const { copy, summarize } = useResearchActions();
  const children = researchChildren(threads, links, thread);
  const usable = (child: Thread) => hasResearchContent(child) && !leaksCompanyData(child, thread);
  // 勾选只认打开时列出的和用户自己点的，之后才冒出来的研究线不会混进去。
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(children.filter(usable).map(keyOf)),
  );
  const chosen = researchSummarySources(threads, links, thread, picked).filter(usable);
  const submit = () => {
    if (summarize(refOf(thread), picked)) close();
  };
  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Header title={copy.summaryTitle} description={copy.summaryDescription} />
      <DialogPanel>
        <div className="flex max-h-72 flex-col overflow-y-auto">
          {children.map((child) => (
            <ThreadCheckbox
              key={keyOf(child)}
              thread={child}
              checked={chosen.includes(child)}
              disabled={!usable(child)}
              note={
                !hasResearchContent(child)
                  ? copy.summaryEmpty
                  : leaksCompanyData(child, thread)
                    ? copy.summaryProtectedNote
                    : threadRuntimeIsActive(child.runtime)
                      ? copy.summaryRunning
                      : null
              }
              onChange={(on) => setPicked((keys) => toggled(keys, keyOf(child), on))}
            />
          ))}
        </div>
        {children.some((child) => leaksCompanyData(child, thread)) ? (
          <p className="mt-3 px-2 text-xs text-muted-foreground">{copy.summaryProtected}</p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          {copy.cancel}
        </Button>
        <Button type="submit" disabled={chosen.length === 0}>
          {copy.summarySubmit}
        </Button>
      </DialogFooter>
    </form>
  );
}
