// 悬停按钮浮在行尾时，把被盖住的那段淡出。类名要整串写出来，Tailwind 才认得。
const FADE = {
  // 没有子会话的行：按钮浮在行尾的状态槽上。
  slot: {
    menuOpen: "[mask-image:linear-gradient(to_left,transparent_2.25rem,black_3.25rem)]",
    hover:
      "group-any-hover/sidebar-row:[mask-image:linear-gradient(to_left,transparent_2.25rem,black_3.25rem)] group-has-[:focus-visible]/sidebar-row:[mask-image:linear-gradient(to_left,transparent_2.25rem,black_3.25rem)]",
  },
  // 有子会话的行：按钮浮在收起箭头左边，整排压在标题上，淡出宽度按按钮个数。
  1: {
    menuOpen: "[mask-image:linear-gradient(to_left,transparent_1.25rem,black_2.25rem)]",
    hover:
      "group-any-hover/sidebar-row:[mask-image:linear-gradient(to_left,transparent_1.25rem,black_2.25rem)] group-has-[button:not([data-research-toggle]):focus-visible]/sidebar-row:[mask-image:linear-gradient(to_left,transparent_1.25rem,black_2.25rem)]",
  },
  2: {
    menuOpen: "[mask-image:linear-gradient(to_left,transparent_3rem,black_4rem)]",
    hover:
      "group-any-hover/sidebar-row:[mask-image:linear-gradient(to_left,transparent_3rem,black_4rem)] group-has-[button:not([data-research-toggle]):focus-visible]/sidebar-row:[mask-image:linear-gradient(to_left,transparent_3rem,black_4rem)]",
  },
  3: {
    menuOpen: "[mask-image:linear-gradient(to_left,transparent_4rem,black_5rem)]",
    hover:
      "group-any-hover/sidebar-row:[mask-image:linear-gradient(to_left,transparent_4rem,black_5rem)] group-has-[button:not([data-research-toggle]):focus-visible]/sidebar-row:[mask-image:linear-gradient(to_left,transparent_4rem,black_5rem)]",
  },
} as const;

/** `buttons` 是有子会话的行上实际浮出的按钮数；`"slot"` 是没有子会话的行。 */
export function rowControlsFadeClassName(buttons: number | "slot", menuOpen: boolean) {
  const fade =
    buttons === "slot" ? FADE.slot : buttons >= 3 ? FADE[3] : buttons === 2 ? FADE[2] : FADE[1];
  return buttons === 0 ? undefined : fade[menuOpen ? "menuOpen" : "hover"];
}
