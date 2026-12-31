export type Note = { text: string; status: "empty" | "saved" | "unreadable" | "unsaved" };

export function readNote(key: string): Note {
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
    return { text, status: text ? "saved" : "empty" };
  } catch {
    return { text, status: "unsaved" };
  }
}
