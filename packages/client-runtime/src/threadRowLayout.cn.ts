// fork：网页侧栏行里 fork 自有的项，和上游各项一样可在「侧边栏线程行」面板里拖动或隐藏。
// 只进网页默认布局：手机端默认布局不列它，手机的行与设置页都不会出现（手机端没有它的渲染）。
// id 会存进客户端设置，不能改名。
export const CN_SIDEBAR_ROW_ITEM_IDS = ["activeDate"] as const;

export type CnSidebarRowItemId = (typeof CN_SIDEBAR_ROW_ITEM_IDS)[number];
