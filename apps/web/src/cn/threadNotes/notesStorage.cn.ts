export type Note = { text: string; status: "empty" | "saved" | "unreadable" | "unsaved" };

// 写入失败的正文留到下次写成功，收起面板或切换线程后重开仍能看到。
const failed = new Map<string, string>();

export function readNote(key: string): Note {
  const draft = failed.get(key);
  if (draft !== undefined) return { text: draft, status: "unsaved" };
  try {
    const text = window.localStorage.getItem(key) ?? "";
    return { text, status: text ? "saved" : "empty" };
  } catch {
    return { text: "", status: "unreadable" };
  }
}

// 在输入事件里同步写入，切换线程或卸载时没有待执行的保存任务。
export function saveNote(key: string, text: string): Note {
  try {
    if (text) window.localStorage.setItem(key, text);
    else window.localStorage.removeItem(key);
    failed.delete(key);
    return { text, status: text ? "saved" : "empty" };
  } catch {
    failed.set(key, text);
    return { text, status: "unsaved" };
  }
}
