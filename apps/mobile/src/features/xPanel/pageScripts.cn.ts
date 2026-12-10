// 注入网页的代码写成字符串：Hermes 下 `fn.toString()` 拿不到源码，桌面那套函数序列化用不了。
// 页面经 `ReactNativeWebView.postMessage` 回传的消息都带 `__t3cn: 1`；任何网页都能伪造这类消息，
// 所以 RN 侧只信请求号对得上的回执，执行请求类消息前另行校验。

export type PageMessage =
  | {
      readonly type: "quote";
      readonly requestId: string;
      readonly kind: string;
      readonly title: string;
      readonly text: string;
    }
  | {
      readonly type: "selection";
      readonly text: string;
      readonly sentence: string;
    }
  | {
      readonly type: "gm-set";
      readonly scriptId: string;
      readonly key: string;
      readonly value?: unknown;
    }
  | {
      readonly type: "gm-menu";
      readonly scriptId: string;
      readonly commands: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    }
  | {
      readonly type: "gm-xhr";
      readonly scriptId: string;
      readonly requestId: string;
      readonly details: Record<string, unknown>;
    };

export function parsePageMessage(data: string): PageMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  if (message.__t3cn !== 1 || typeof message.type !== "string") return null;
  const str = (key: string) => (typeof message[key] === "string" ? (message[key] as string) : "");
  switch (message.type) {
    case "quote":
      return {
        type: "quote",
        requestId: str("requestId"),
        kind: str("kind"),
        title: str("title"),
        text: str("text"),
      };
    case "selection":
      return { type: "selection", text: str("text"), sentence: str("sentence") };
    case "gm-set":
      return {
        type: "gm-set",
        scriptId: str("scriptId"),
        key: str("key"),
        ...("value" in message ? { value: message.value } : {}),
      };
    case "gm-menu":
      return {
        type: "gm-menu",
        scriptId: str("scriptId"),
        commands: Array.isArray(message.commands)
          ? message.commands.flatMap((command) => {
              const { id, name } = (command ?? {}) as Record<string, unknown>;
              return typeof id === "string" && typeof name === "string" ? [{ id, name }] : [];
            })
          : [],
      };
    case "gm-xhr":
      return typeof message.details === "object" && message.details !== null
        ? {
            type: "gm-xhr",
            scriptId: str("scriptId"),
            requestId: str("requestId"),
            details: message.details as Record<string, unknown>,
          }
        : null;
    default:
      return null;
  }
}

/** 选区优先；没有选区取 article / main 的正文；都读不到时 RN 侧退回链接。 */
export function quoteRequestScript(requestId: string): string {
  return `(function(){
var post=function(m){m.__t3cn=1;m.type="quote";m.requestId=${JSON.stringify(requestId)};window.ReactNativeWebView.postMessage(JSON.stringify(m));};
try{
var meta=document.querySelector('meta[property="og:title"]');
var title=(meta&&meta.getAttribute("content"))||document.title||"";
var sel=window.getSelection?String(window.getSelection()).trim():"";
if(sel){post({kind:"selection",title:title,text:sel.slice(0,20000)});return;}
var node=null,best=0;
var picks=document.querySelectorAll('article,main,[role="main"]');
for(var i=0;i<picks.length&&i<40;i++){var r=picks[i].getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)continue;var n=(picks[i].innerText||"").length;if(n>best){best=n;node=picks[i];}}
var text=((node||document.body).innerText||"").replace(/\\n{3,}/g,"\\n\\n").trim();
post({kind:text?"page":"link",title:title,text:text.slice(0,20000)});
}catch(e){post({kind:"link",title:document.title||"",text:""});}
})();true;`;
}
