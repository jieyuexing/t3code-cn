import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { Platform } from "nitro-ui-core";
import {
  GestureRecognizerState,
  LongPressGestureRecognizer,
  TapGestureRecognizer,
  Text,
  View,
  type ViewProps,
} from "nitro-ui-renderer";

// Long enough that a scroll moves past `allowableMovement` first, so flicks never count as a press.
const PRESS_START_SECONDS = 0.05;
const LONG_PRESS_SECONDS = 0.5;
const FILL_LAYOUT = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

// fork: 多选行整行就是一个勾选目标，行内原有的按钮要把触摸让给它。没有手势的视图
// 在两个平台上都把点击交给外层；`disabled` 则仍会吃掉触摸，所以不能用它。
const PassiveContext = createContext(false);
const NO_RECOGNIZERS: NonNullable<ViewProps["gestureRecognizers"]> = [];

/** Buttons inside take no touch of their own, so it reaches the press target around them. */
export function PassivePresses(props: { readonly children: ReactNode }) {
  return <PassiveContext.Provider value>{props.children}</PassiveContext.Provider>;
}

/**
 * Recognizers for a view that call `onTouchStart` when a finger lands anywhere in it. They always
 * fail, so the rows and lists inside still get the touch.
 */
export function useTouchStart(onTouchStart: (() => void) | undefined) {
  const latest = useRef(onTouchStart);
  useLayoutEffect(() => {
    latest.current = onTouchStart;
  });
  const enabled = onTouchStart !== undefined;
  return useMemo(() => {
    if (!enabled) return [];
    const touch = new LongPressGestureRecognizer();
    touch.minimumPressDuration = 0;
    touch.gestureRecognizerShouldBegin = () => {
      latest.current?.();
      return false;
    };
    return [touch];
  }, [enabled]);
}

/**
 * Calls `onPress` on tap. `onPressStart` fires once a finger rests 50 ms and lifting presses; only
 * one recognizer wins, so a press never fires twice. `onPressCancel` follows a start that did not
 * press, `onLongPress` replaces the press after half a second. `disabled` fires nothing.
 */
interface PressHandlers {
  readonly onPress: () => void;
  readonly onPressStart?: () => void;
  readonly onPressCancel?: () => void;
  readonly onLongPress?: () => void;
  readonly enabled: boolean;
}

export function Pressable(
  props: Omit<ViewProps, "gestureRecognizers"> & {
    readonly onPress: () => void;
    readonly onPressStart?: () => void;
    readonly onPressCancel?: () => void;
    readonly onLongPress?: () => void;
    readonly disabled?: boolean;
    /** Keeps its own press inside `PassivePresses`. */
    readonly alwaysPresses?: boolean;
    /** What VoiceOver and TalkBack read for a button that shows only an icon. */
    readonly accessibilityTitle?: string;
    readonly children?: ReactNode;
  },
) {
  const {
    onPress,
    onPressStart,
    onPressCancel,
    onLongPress,
    disabled,
    alwaysPresses,
    accessibilityTitle,
    children,
    ...viewProps
  } = props;
  const passive = useContext(PassiveContext) && alwaysPresses !== true;
  const enabled = disabled !== true;
  const handlers = useRef<PressHandlers>({
    onPress,
    onPressStart,
    onPressCancel,
    onLongPress,
    enabled,
  });
  useLayoutEffect(() => {
    handlers.current = { onPress, onPressStart, onPressCancel, onLongPress, enabled };
  });
  const observesStart = onPressStart !== undefined;
  const observesLongPress = onLongPress !== undefined;
  // Android draws the pressed ripple natively for enabled recognizers only. A disabled one still
  // takes the touch, so it never reaches a parent; iOS keeps them enabled for the same reason.
  const recognizersEnabled = Platform.OS !== "android" || enabled;
  const gestureRecognizers = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.isEnabled = recognizersEnabled;
    tap.onTap = () => {
      if (handlers.current.enabled) handlers.current.onPress();
    };
    if (observesLongPress) {
      const longPress = new LongPressGestureRecognizer();
      longPress.isEnabled = recognizersEnabled;
      longPress.minimumPressDuration = LONG_PRESS_SECONDS;
      longPress.onLongPress = (recognizer) => {
        if (recognizer.state === GestureRecognizerState.Began && handlers.current.enabled) {
          handlers.current.onLongPress?.();
        }
      };
      return [tap, longPress];
    }
    if (!observesStart) return [tap];
    const hold = new LongPressGestureRecognizer();
    hold.isEnabled = recognizersEnabled;
    hold.minimumPressDuration = PRESS_START_SECONDS;
    hold.onLongPress = (recognizer) => {
      switch (recognizer.state) {
        case GestureRecognizerState.Began:
          if (handlers.current.enabled) handlers.current.onPressStart?.();
          break;
        case GestureRecognizerState.Ended:
          if (handlers.current.enabled) handlers.current.onPress();
          break;
        case GestureRecognizerState.Cancelled:
        case GestureRecognizerState.Failed:
          handlers.current.onPressCancel?.();
          break;
      }
    };
    return [tap, hold];
  }, [observesStart, observesLongPress, recognizersEnabled]);
  return (
    <View {...viewProps} gestureRecognizers={passive ? NO_RECOGNIZERS : gestureRecognizers}>
      {children}
      {accessibilityTitle === undefined ? null : <AccessibilityTitle title={accessibilityTitle} />}
    </View>
  );
}

/** A Nitro View takes no accessibility label, so clear text over its parent carries it. */
export function AccessibilityTitle(props: { readonly title: string }) {
  return (
    <Text
      fontSize={12}
      numberOfLines={1}
      iosRenderer="label"
      color="#00000000"
      layout={FILL_LAYOUT}
    >
      {props.title}
    </Text>
  );
}
