// 注入网页的代码写成字符串：Hermes 下 `fn.toString()` 拿不到源码，桌面那套函数序列化用不了。
// 页面经 `ReactNativeWebView.postMessage` 回传的消息都带 `__t3cn: 1`；任何网页都能伪造这类消息，
// 所以 RN 侧只信请求号对得上的回执，执行请求类消息前另行校验。

import { X_POST_QUOTE_EXTRACTOR_SCRIPT } from "@t3tools/shared/xPostQuoteScript.cn";

export type PageMessage =
  | {
      readonly type: "video-context";
      readonly requestId: string;
      readonly candidates: ReadonlyArray<unknown>;
    }
  | {
      readonly type: "quote";
      readonly requestId: string;
      readonly kind: string;
      readonly title: string;
      readonly text: string;
      readonly pageUrl: string;
      readonly postUrl: string;
      readonly translated: boolean;
    }
  | {
      readonly type: "selection";
      readonly text: string;
      readonly block: string;
    }
  | {
      readonly type: "context";
      readonly link: string;
      readonly image: string;
      readonly text: string;
    }
  | { readonly type: "ua"; readonly ua: string }
  | { readonly type: "fullscreen"; readonly on: boolean }
  | { readonly type: "painted"; readonly url: string }
  | {
      readonly type: "gm-set";
      readonly scriptId: string;
      readonly token: string;
      readonly key: string;
      readonly value?: unknown;
    }
  | {
      readonly type: "gm-menu";
      readonly scriptId: string;
      readonly token: string;
      readonly commands: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    }
  | {
      readonly type: "gm-open";
      readonly scriptId: string;
      readonly token: string;
      readonly url: string;
      readonly background: boolean;
    }
  | {
      readonly type: "gm-clipboard";
      readonly scriptId: string;
      readonly token: string;
      readonly text: string;
    }
  | {
      readonly type: "gm-notify";
      readonly scriptId: string;
      readonly token: string;
      readonly notifyId: string;
      readonly title: string;
      readonly text: string;
    }
  | {
      readonly type: "gm-download";
      readonly scriptId: string;
      readonly token: string;
      readonly requestId: string;
      readonly url: string;
      readonly name: string;
    }
  | {
      readonly type: "gm-xhr-abort";
      readonly scriptId: string;
      readonly requestId: string;
      readonly token: string;
    }
  | {
      readonly type: "gm-xhr";
      readonly scriptId: string;
      readonly requestId: string;
      readonly token: string;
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
    case "video-context":
      if (!str("requestId") || !Array.isArray(message.candidates) || message.candidates.length > 20)
        return null;
      return { type: "video-context", requestId: str("requestId"), candidates: message.candidates };
    case "quote":
      return {
        type: "quote",
        requestId: str("requestId"),
        kind: str("kind"),
        title: str("title"),
        text: str("text"),
        pageUrl: str("pageUrl"),
        postUrl: str("postUrl"),
        translated: message.translated === true,
      };
    case "selection":
      return { type: "selection", text: str("text"), block: str("block") };
    case "context": {
      const web = (key: string) => (/^https?:\/\//i.test(str(key)) ? str(key) : "");
      const link = web("link");
      const image = web("image");
      return link || image ? { type: "context", link, image, text: str("text") } : null;
    }
    case "ua":
      return { type: "ua", ua: str("ua") };
    case "fullscreen":
      return { type: "fullscreen", on: message.on === true };
    case "painted":
      return { type: "painted", url: str("url") };
    case "gm-set":
      return {
        type: "gm-set",
        scriptId: str("scriptId"),
        token: str("token"),
        key: str("key"),
        ...("value" in message ? { value: message.value } : {}),
      };
    case "gm-menu":
      return {
        type: "gm-menu",
        scriptId: str("scriptId"),
        token: str("token"),
        commands: Array.isArray(message.commands)
          ? message.commands.flatMap((command) => {
              const { id, name } = (command ?? {}) as Record<string, unknown>;
              return typeof id === "string" && typeof name === "string" ? [{ id, name }] : [];
            })
          : [],
      };
    case "gm-open":
      return {
        type: "gm-open",
        scriptId: str("scriptId"),
        token: str("token"),
        url: str("url"),
        background: message.background === true,
      };
    case "gm-clipboard":
      return {
        type: "gm-clipboard",
        scriptId: str("scriptId"),
        token: str("token"),
        text: str("text"),
      };
    case "gm-notify":
      return {
        type: "gm-notify",
        scriptId: str("scriptId"),
        token: str("token"),
        notifyId: str("notifyId"),
        title: str("title").slice(0, 200),
        text: str("text").slice(0, 1000),
      };
    case "gm-download":
      return {
        type: "gm-download",
        scriptId: str("scriptId"),
        token: str("token"),
        requestId: str("requestId"),
        url: str("url"),
        name: str("name"),
      };
    case "gm-xhr-abort":
      return str("requestId")
        ? {
            type: "gm-xhr-abort",
            scriptId: str("scriptId"),
            requestId: str("requestId"),
            token: str("token"),
          }
        : null;
    case "gm-xhr":
      return typeof message.details === "object" && message.details !== null
        ? {
            type: "gm-xhr",
            scriptId: str("scriptId"),
            requestId: str("requestId"),
            token: str("token"),
            details: message.details as Record<string, unknown>,
          }
        : null;
    default:
      return null;
  }
}

/** 选区优先，X 使用共享提取器，其余页面读取 article / main 正文。 */
export function quoteRequestScript(requestId: string): string {
  return `(function(){
var post=function(m){m.__t3cn=1;m.type="quote";m.requestId=${JSON.stringify(requestId)};window.ReactNativeWebView.postMessage(JSON.stringify(m));};
try{
var meta=document.querySelector('meta[property="og:title"]');
var title=(meta&&meta.getAttribute("content"))||document.title||"";
var sel=window.getSelection?String(window.getSelection()).trim():"";
if(sel){post({kind:"selection",title:title,text:sel.slice(0,20000)});return;}
var pageUrl=new URL(location.href);
var xPostExtractor=${X_POST_QUOTE_EXTRACTOR_SCRIPT};
if(xPostExtractor.match(pageUrl)){
var result=xPostExtractor.extract(document,pageUrl);
if(result.fallback){post({kind:"link",title:title,text:""});return;}
post({kind:"x-post",title:result.title,text:result.text.slice(0,20000),pageUrl:pageUrl.href,postUrl:result.url,translated:result.translated});return;
}
var node=null,best=0;
var picks=document.querySelectorAll('article,main,[role="main"]');
for(var i=0;i<picks.length&&i<40;i++){var r=picks[i].getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)continue;var n=(picks[i].innerText||"").length;if(n>best){best=n;node=picks[i];}}
var text=((node||document.body).innerText||"").replace(/\\n{3,}/g,"\\n\\n").trim();
post({kind:text?"page":"link",title:title,text:text.slice(0,20000)});
}catch(e){post({kind:"link",title:document.title||"",text:""});}
})();true;`;
}

/**
 * 划词监听：选区停稳 350ms 后上报选中文字和所在段落（输入框里的选区也算）。文档开始时注入，
 * 用 window 上的标记防止同一页重复挂监听。
 */
export const SELECTION_WATCH_SCRIPT = `(function(){
if(window.__t3cnSelection)return;window.__t3cnSelection=1;
var timer=0,last="";
var read=function(){
var el=document.activeElement;
if(el&&(el.tagName==="TEXTAREA"||el.tagName==="INPUT")&&typeof el.selectionStart==="number"&&el.selectionEnd>el.selectionStart){
return {text:String(el.value).slice(el.selectionStart,el.selectionEnd),block:String(el.value)};}
var s=window.getSelection();var text=s?String(s):"";var block="";
if(text.trim()&&s.anchorNode){var n=s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement;
var p=n&&n.closest?(n.closest("p,li,blockquote,td,article,[data-testid=tweetText]")||n):n;block=p?(p.innerText||p.textContent||""):"";}
return {text:text,block:block};};
document.addEventListener("selectionchange",function(){clearTimeout(timer);timer=setTimeout(function(){
try{var r=read();var text=r.text.trim();if(text===last)return;last=text;
window.ReactNativeWebView.postMessage(JSON.stringify({__t3cn:1,type:"selection",text:text.slice(0,4000),block:r.block.slice(0,3000)}));}catch(e){}
},350);},true);
})();`;

/**
 * 库在安卓不给长按菜单与 hit-test、全屏视图不接返回键，
 * 所以每页注入：长按链接或图片（只拦这两种）、全屏进出、默认 UA 都上报 RN；
 * 首屏画出（DOMContentLoaded 后再过两帧）也上报，RN 据此揭开挡白屏的主题色遮罩。
 */
export const PAGE_HELPER_SCRIPT = `(function(){
if(window.top!==window||window.__t3cnHelper)return;window.__t3cnHelper=1;
var post=function(m){m.__t3cn=1;try{window.ReactNativeWebView.postMessage(JSON.stringify(m));}catch(e){}};
post({type:"ua",ua:navigator.userAgent});
var painted=function(){requestAnimationFrame(function(){requestAnimationFrame(function(){post({type:"painted",url:location.href});});});};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",painted);else painted();
var fs=function(){post({type:"fullscreen",on:!!(document.fullscreenElement||document.webkitFullscreenElement)});};
document.addEventListener("fullscreenchange",fs);document.addEventListener("webkitfullscreenchange",fs);
document.addEventListener("contextmenu",function(e){
var t=e.target;if(!t||!t.closest)return;
var a=t.closest("a[href]"),img=t.closest("img");
var web=function(u){return /^https?:/i.test(u||"")?u:"";};
var link=web(a&&a.href),image=web(img&&(img.currentSrc||img.src));
if(!link&&!image)return;
e.preventDefault();
post({type:"context",link:link,image:image,text:String((a&&a.innerText)||(img&&img.alt)||"").trim().slice(0,200)});
},true);
})();`;

/**
 * WKWebView 长按不发 contextmenu 事件，iOS 补一个：按住链接或图片 500ms 且没挪动就派发，
 * 交给 PAGE_HELPER_SCRIPT 上报；面板接住后吞掉随后的点击。系统自带的长按浮层要先关掉。
 */
export const IOS_LONG_PRESS_SCRIPT = `(function(){
if(window.top!==window||window.__t3cnLongPress)return;window.__t3cnLongPress=1;
var timer=0,x=0,y=0,opened=false;
var cancel=function(){clearTimeout(timer);};
var style=document.createElement("style");style.textContent="a[href],img{-webkit-touch-callout:none!important}";
var mount=function(){(document.head||document.documentElement).appendChild(style);};
if(document.head||document.documentElement)mount();else document.addEventListener("DOMContentLoaded",mount);
document.addEventListener("touchstart",function(e){cancel();opened=false;
var t=e.target;if(t&&t.nodeType===3)t=t.parentElement;
if(e.touches.length!==1||!t||!t.closest||!t.closest("a[href],img"))return;
x=e.touches[0].clientX;y=e.touches[0].clientY;
timer=setTimeout(function(){opened=!t.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));},500);
},{capture:true,passive:true});
document.addEventListener("touchmove",function(e){var p=e.touches[0];if(p&&(Math.abs(p.clientX-x)>10||Math.abs(p.clientY-y)>10))cancel();},{capture:true,passive:true});
document.addEventListener("touchend",function(e){cancel();if(opened){e.preventDefault();opened=false;}},{capture:true,passive:false});
document.addEventListener("touchcancel",cancel,true);
})();`;

export const EXIT_FULLSCREEN_SCRIPT = `(function(){var d=document;
if(d.exitFullscreen&&d.fullscreenElement)d.exitFullscreen();else if(d.webkitExitFullscreen)d.webkitExitFullscreen();})();true;`;

/** 面板切走、被会话页盖住或 App 进后台时停掉网页里的音视频（只管主框架）。 */
export const PAUSE_MEDIA_SCRIPT = `(function(){var list=document.querySelectorAll("video,audio");
for(var i=0;i<list.length;i++){try{list[i].pause();}catch(e){}}})();true;`;

/**
 * 桌面版标签：换桌面 UA 之外，再把网页的 `width=device-width` 视口换成 980 宽（Chrome 桌面模式的
 * 视口宽度），否则响应式站点照样出手机版。思路参考 Fulguris 的 SetMetaViewport（CPAL，未抄代码）。
 */
export const DESKTOP_VIEWPORT_SCRIPT = `(function(){
if(window.top!==window||window.__t3cnDesktop)return;window.__t3cnDesktop=1;
var apply=function(){if(!document.head)return;
var metas=document.querySelectorAll('meta[name="viewport"]');
for(var i=0;i<metas.length;i++){if(!metas[i].hasAttribute("data-t3cn"))metas[i].remove();}
if(!document.querySelector("meta[data-t3cn]")){var m=document.createElement("meta");m.name="viewport";
m.setAttribute("data-t3cn","1");m.content="width=980";document.head.appendChild(m);}};
apply();document.addEventListener("DOMContentLoaded",apply);window.addEventListener("load",apply);
})();`;
