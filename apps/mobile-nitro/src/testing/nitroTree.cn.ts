// oxlint-disable effecttsgo/node-builtin-import -- resolves the renderer's reconciler for tests only.
// fork: 测试专用。用 React 自带的 reconciler 把原生元素记成一棵普通的树，再按
// nitro-ui-renderer 的命中规则投递触摸。不是真机：规则取自它的源码（见 `touch`）。
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import { createContext, type ReactNode } from "react";

export interface Host {
  type: string;
  props: Record<string, any>;
  children: Host[];
  parent: Host | null;
  onPress?: (() => void) | undefined;
  setOnPress: (listener?: () => void) => void;
  setOnSelect: () => void;
  setOnAction: () => void;
  setActionProvider: () => void;
  setItemProvider: () => void;
}

const host = (type: string, props: Record<string, any>): Host => {
  const node: Host = {
    type,
    props,
    children: [],
    parent: null,
    setOnPress: (listener) => {
      node.onPress = listener;
    },
    setOnSelect: () => {},
    setOnAction: () => {},
    setActionProvider: () => {},
    setItemProvider: () => {},
  };
  return node;
};

function detach(parent: Host, child: Host) {
  const index = parent.children.indexOf(child);
  if (index >= 0) parent.children.splice(index, 1);
}
function insert(parent: Host, child: Host, before?: Host) {
  detach(parent, child);
  child.parent = parent;
  const index = before === undefined ? parent.children.length : parent.children.indexOf(before);
  parent.children.splice(index, 0, child);
}

// nitro-ui-renderer's own dependency, so the app gains no package for this test.
const Reconciler = NodeModule.createRequire(
  `${NodeFS.realpathSync(new URL("../../node_modules/nitro-ui-renderer", import.meta.url))}/package.json`,
)("react-reconciler");

const DEFAULT_PRIORITY = 32;
let updatePriority = 0;
const renderer = Reconciler({
  supportsMutation: true,
  isPrimaryRenderer: true,
  noTimeout: -1,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  getRootHostContext: () => ({}),
  getChildHostContext: (context: object) => context,
  prepareForCommit: () => null,
  resetAfterCommit: () => {},
  preparePortalMount: () => {},
  shouldSetTextContent: () => false,
  createInstance: (type: string, props: Record<string, any>) => host(type, props),
  createTextInstance: (text: string) => host("#text", { text }),
  appendInitialChild: insert,
  appendChild: insert,
  appendChildToContainer: insert,
  insertBefore: insert,
  insertInContainerBefore: insert,
  removeChild: detach,
  removeChildFromContainer: detach,
  clearContainer: (container: Host) => {
    container.children.length = 0;
  },
  finalizeInitialChildren: () => false,
  commitUpdate: (node: Host, _type: string, _old: object, props: Record<string, any>) => {
    node.props = props;
  },
  commitTextUpdate: (node: Host, _old: string, text: string) => {
    node.props = { text };
  },
  getPublicInstance: (node: Host) => node,
  detachDeletedInstance: () => {},
  setCurrentUpdatePriority: (priority: number) => {
    updatePriority = priority;
  },
  getCurrentUpdatePriority: () => updatePriority,
  resolveUpdatePriority: () => updatePriority || DEFAULT_PRIORITY,
  trackSchedulerEvent: () => {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  shouldAttemptEagerTransition: () => false,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => null,
  suspendInstance: () => {},
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
  NotPendingTransition: null,
  HostTransitionContext: createContext(null),
  requestPostPaintCallback: () => {},
  resetFormInstance: () => {},
});

export function render(element: ReactNode): Host {
  const root = host("#root", {});
  const fail = (error: unknown) => {
    throw error;
  };
  const container = renderer.createContainer(
    root,
    0,
    null,
    false,
    null,
    "",
    fail,
    fail,
    fail,
    () => {},
  );
  renderer.updateContainerSync(element, container, null, null);
  renderer.flushSyncWork();
  return root;
}

// 1. isUserInteractionEnabled={false} 的视图连同子树收不到触摸；无手势的 Text 默认不收。
// 2. 后画的绝对定位兄弟盖住前面的。这里不做几何计算，上下铺满、贴左边的都按可能盖住算。
// 3. 只有手指下最内层带 tap 手势（或原生按钮）的视图收到这一次点击。例外是 Android：
//    原生按钮不参与手势的 `tapTarget` 仲裁（见 GestureDispatcher.kt），外层最内的 tap 也会触发。

export const nodes = (node: Host): Host[] => [node, ...node.children.flatMap(nodes)];
export const tapOf = (node: Host) =>
  (node.props.gestureRecognizers as Array<{ kind: string; onTap?: () => void }> | undefined)?.find(
    (recognizer) => recognizer.kind === "tap",
  );
export const takesTouches = (node: Host) =>
  node.type !== "#text" &&
  (node.props.isUserInteractionEnabled ??
    (node.type !== "Text" || (node.props.gestureRecognizers?.length ?? 0) > 0));
export const textOf = (node: Host) =>
  nodes(node)
    .map((part) => (part.type === "#text" ? part.props.text : ""))
    .join("");
export const isCheckbox = (node: Host) => node.props.layout?.borderWidth === 2;
export const covers = (cover: Host) => {
  const layout = cover.props.layout;
  if (layout?.position !== "absolute" || layout.top !== 0 || layout.bottom !== 0) return false;
  return layout.left === 0 && takesTouches(cover);
};

export function touch(target: Host, os: "ios" | "android" = "ios"): void {
  const path: Host[] = [];
  for (let node: Host | null = target; node !== null; node = node.parent) path.unshift(node);
  let hit = path[0]!;
  for (const node of path.slice(1)) {
    const above = hit.children.slice(hit.children.indexOf(node) + 1);
    const cover = above.findLast(covers);
    if (cover !== undefined) {
      hit = cover;
      break;
    }
    if (!takesTouches(node)) break;
    hit = node;
  }
  // 落在容器自己身上的点，同样先归铺在它上面的子视图。
  if (hit === target) hit = hit.children.findLast(covers) ?? hit;
  for (let node: Host | null = hit; node !== null; node = node.parent) {
    if (node.type === "MenuButton") {
      node.onPress?.();
      if (os === "ios") return;
      continue;
    }
    const tap = tapOf(node);
    if (tap !== undefined) return tap.onTap?.();
  }
}
