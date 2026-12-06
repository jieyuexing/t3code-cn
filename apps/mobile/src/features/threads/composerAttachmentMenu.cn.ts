import type { MenuAction } from "@react-native-menu/menu";
import { msg } from "gt-react-native";

const TAKE_PHOTO_ACTION: MenuAction = { id: "camera", title: msg("Take Photo"), image: "camera" };

/** Puts Take Photo after Photo Library and drops Choose Files when the server has no file support. */
export function composerAttachmentMenuActions(
  actions: ReadonlyArray<MenuAction>,
  input: { readonly supportsFiles: boolean; readonly canTakePhoto: boolean },
): ReadonlyArray<MenuAction> {
  return actions.flatMap((action) => {
    if (action.id === "files" && !input.supportsFiles) return [];
    if (action.id === "photos" && input.canTakePhoto) return [action, TAKE_PHOTO_ACTION];
    return [action];
  });
}
