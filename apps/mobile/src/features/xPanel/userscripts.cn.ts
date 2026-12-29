// 电脑 /api/cn/browser/userscripts 下发的脚本元数据，以及注入网页的轻量 GM_* 垫片。

import { msg, part, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export interface UserscriptMeta {
  readonly id: string;
  readonly fileName: string;
  readonly name: string;
  readonly version: string | null;
  readonly description: string | null;
  readonly matches: ReadonlyArray<string>;
  readonly includes: ReadonlyArray<string>;
  readonly excludes: ReadonlyArray<string>;
  readonly grants: ReadonlyArray<string>;
  readonly runAt: string | null;
  readonly sha256: string;
  readonly bytes: number;
}

export interface ScriptChange {
  readonly kind: "added" | "updated" | "removed";
  readonly name: string;
  readonly from: string | null;
  readonly to: string | null;
}

/** 版本显示：脚本头里的版本号加内容摘要前 7 位；同号不同内容也能分辨。 */
export const versionLabel = (meta: Pick<UserscriptMeta, "version" | "sha256">) =>
  `v${meta.version ?? "?"}·${meta.sha256.slice(0, 7)}`;

export function diffLibrary(
  before: ReadonlyArray<UserscriptMeta>,
  after: ReadonlyArray<UserscriptMeta>,
): ReadonlyArray<ScriptChange> {
  const previous = new Map(before.map((meta) => [meta.id, meta]));
  const next = new Map(after.map((meta) => [meta.id, meta]));
  return [
    ...after.flatMap((meta): ScriptChange[] => {
      const old = previous.get(meta.id);
      if (old === undefined) {
        return [{ kind: "added", name: meta.name, from: null, to: versionLabel(meta) }];
      }
      return old.sha256 === meta.sha256
        ? []
        : [{ kind: "updated", name: meta.name, from: versionLabel(old), to: versionLabel(meta) }];
    }),
    ...before
      .filter((meta) => !next.has(meta.id))
      .map((meta): ScriptChange => ({
        kind: "removed",
        name: meta.name,
        from: versionLabel(meta),
        to: null,
      })),
  ];
}

/** 同步结果的一句话：哪些脚本新增、升级（旧→新）或移除，没变化就说已是最新。 */
export function describeSync(
  changes: ReadonlyArray<ScriptChange>,
  total: number,
  failed: number,
  resolve: MessageResolver,
): string {
  const parts = changes.map((change) =>
    change.kind === "added"
      ? resolve(msg`Added ${{ name: change.name }} ${{ version: change.to }}`)
      : change.kind === "updated"
        ? `${change.name} ${change.from} → ${change.to}`
        : resolve(msg`Removed ${{ name: change.name }}`),
  );
  const summary =
    parts.reduce(
      (previous, next) => (previous ? resolve(msg`${{ previous }}; ${{ next }}`) : next),
      "",
    ) ||
    resolve(
      msg`${plural(
        { total },
        {
          one: part`Up to date (${{ total }} script)`,
          other: part`Up to date (${{ total }} scripts)`,
        },
      )}`,
    );
  return failed > 0
    ? resolve(
        msg`${plural(
          { failed },
          {
            one: part`${{ summary }}. ${{ failed }} script failed to download. Using the previous cached copy.`,
            other: part`${{ summary }}. ${{ failed }} scripts failed to download. Using previous cached copies.`,
          },
        )}`,
      )
    : summary;
}

/** 超过这个体积的是桌面重型脚本（如 3 MB 的 kiss），手机默认关，每次进页面都要解析整份。 */
export const HEAVY_SCRIPT_BYTES = 512 * 1024;

/** kiss 一类脚本把翻译请求发到 `<桥>/v1/translate`；手机上由 RN 转发到电脑的 /api/cn/browser/translate。 */
export const BRIDGE_SENTINEL = "https://t3cn-bridge.invalid";

export const defaultEnabled = (meta: Pick<UserscriptMeta, "bytes">) =>
  meta.bytes <= HEAVY_SCRIPT_BYTES;

const ID_RE = /^[a-z0-9._-]+$/i;
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export function parseUserscriptList(raw: unknown): ReadonlyArray<UserscriptMeta> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { status, scripts } = raw as Record<string, unknown>;
  if (status !== "ok" || !Array.isArray(scripts)) return null;
  return scripts.flatMap((item): UserscriptMeta[] => {
    const value = (item ?? {}) as Record<string, unknown>;
    const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : null);
    const id = text("id");
    const fileName = text("fileName");
    const sha256 = text("sha256");
    if (!id || !ID_RE.test(id) || !fileName || !sha256 || typeof value.bytes !== "number") {
      return [];
    }
    return [
      {
        id,
        fileName,
        name: text("name") ?? id,
        version: text("version"),
        description: text("description"),
        matches: strings(value.matches),
        includes: strings(value.includes),
        excludes: strings(value.excludes),
        grants: strings(value.grants),
        runAt: text("runAt"),
        sha256,
        bytes: value.bytes,
      },
    ];
  });
}

const escapeRegExp = (text: string) => text.replace(/[.+?^${}()|[\]\\/]/g, "\\$&");

/** `@match` 模式（scheme://host/path）编译成正则源码；写法不合规则的返回 null，等于不匹配。 */
export function matchPatternSource(pattern: string): string | null {
  if (pattern === "<all_urls>") return "^https?://.*$";
  const parsed = /^(\*|https?|file):\/\/(\*|\*\.[^/*]+|[^/*]+)(\/.*)$/.exec(pattern);
  if (parsed === null) return null;
  const [, scheme, host, path] = parsed as unknown as [string, string, string, string];
  const schemeSource = scheme === "*" ? "https?" : scheme;
  const hostSource =
    host === "*"
      ? "[^/]+"
      : host.startsWith("*.")
        ? `(?:[^/]+\\.)?${escapeRegExp(host.slice(2))}`
        : escapeRegExp(host);
  const pathSource = path.split("*").map(escapeRegExp).join(".*");
  return `^${schemeSource}://${hostSource}(?::\\d+)?${pathSource}$`;
}

/** `@exclude`/`@include` 是通配串（`*` 任意）；`/…/` 包起来的按正则。 */
export function globSource(glob: string): string {
  const regex = /^\/(.+)\/([a-z]*)$/.exec(glob);
  if (regex) return regex[1]!;
  return `^${glob.split("*").map(escapeRegExp).join(".*")}$`;
}

export interface CompiledPatterns {
  readonly matches: ReadonlyArray<string>;
  readonly excludes: ReadonlyArray<string>;
}

export function compilePatterns(meta: Pick<UserscriptMeta, "matches" | "includes" | "excludes">) {
  return {
    matches: [
      ...meta.matches.flatMap((pattern) => matchPatternSource(pattern) ?? []),
      ...meta.includes.map(globSource),
    ],
    excludes: meta.excludes.flatMap((pattern) => [
      matchPatternSource(pattern) ?? globSource(pattern),
    ]),
  } satisfies CompiledPatterns;
}

export function patternsMatch(patterns: CompiledPatterns, url: string): boolean {
  const test = (source: string) => {
    try {
      return new RegExp(source).test(url);
    } catch {
      return false;
    }
  };
  return patterns.matches.some(test) && !patterns.excludes.some(test);
}

export const XHR_GRANTS = ["GM_xmlhttpRequest", "GM.xmlHttpRequest"];
export const OPEN_TAB_GRANTS = ["GM_openInTab", "GM.openInTab"];
export const CLIPBOARD_GRANTS = ["GM_setClipboard", "GM.setClipboard"];
export const NOTIFICATION_GRANTS = ["GM_notification", "GM.notification"];
export const DOWNLOAD_GRANTS = ["GM_download", "GM.download"];

export interface InjectableScript {
  readonly meta: UserscriptMeta;
  readonly source: string;
  readonly values: Readonly<Record<string, unknown>>;
}

// 页面侧 GM_* 实现：存值预带进注入包、写入经 postMessage 回 RN；xhr 由 RN 代发再经 __t3cnGm.xhr 回页面。
// 每条消息带注入随机串，RN 只认带对的；安卓上页面脚本可能先于注入运行，所以它不算硬边界。
// document-start 注入时 documentElement 常为 null，要等它出现再跑（不少脚本开头就读它）。
const RUNTIME = `
var rn=window.ReactNativeWebView,stringify=JSON.stringify,post=function(m){m.__t3cn=1;m.token=TOKEN;try{rn.postMessage(stringify(m));}catch(e){}};
var pending={},menus={},seq=0;
var web=function(u){try{var x=new URL(String(u),location.href);return /^https?:$/.test(x.protocol)?x.href:"";}catch(e){return "";}};
window.__t3cnGm={
xhr:function(id,r){var d=pending[id];if(!d)return;delete pending[id];
var res={status:r.status||0,statusText:r.statusText||"",responseText:r.responseText||"",responseHeaders:r.responseHeaders||"",finalUrl:r.finalUrl||d.url,readyState:4,context:d.context};
res.response=res.responseText;if(d.responseType==="json"){try{res.response=JSON.parse(res.responseText);}catch(e){res.response=null;}}
var fire=function(n,a){if(typeof d[n]==="function"){try{d[n](a);}catch(e){console.error(e);}}};
if(r.error){fire(r.error==="timeout"?"ontimeout":"onerror",res);}else{fire("onreadystatechange",res);fire("onload",res);}fire("onloadend",res);},
menu:function(sid,cid){var m=menus[sid]&&menus[sid][cid];if(m){try{m.fn();}catch(e){console.error(e);}}},
notify:function(id,ev){var n=notes[id];if(!n)return;var f=ev==="click"?n.onclick:n.ondone;if(ev!=="click")delete notes[id];if(typeof f==="function"){try{f();}catch(e){console.error(e);}}},
download:function(id,r){var d=downloads[id];if(!d)return;delete downloads[id];var f=r.error?d.onerror:d.onload;if(typeof f==="function"){try{f(r.error?{error:r.error}:{});}catch(e){console.error(e);}}}
};
var notes={},downloads={};
var makeApi=function(info,vals){
var listeners={},lid=0,sid=info.id;
var change=function(k,o,n){for(var i in listeners){var l=listeners[i];if(l.k===k){try{l.fn(k,o,n,false);}catch(e){console.error(e);}}}};
var api={};
api.GM_info={script:{name:info.name,version:info.version||"",description:info.description||"",grant:info.grants},scriptHandler:"T3 Code cn",version:"1"};
api.GM_getValue=function(k,d){return Object.prototype.hasOwnProperty.call(vals,k)?vals[k]:d;};
api.GM_setValue=function(k,v){var o=vals[k];vals[k]=v;post({type:"gm-set",scriptId:sid,key:k,value:v});change(k,o,v);};
api.GM_deleteValue=function(k){var o=vals[k];delete vals[k];post({type:"gm-set",scriptId:sid,key:k});change(k,o,undefined);};
api.GM_listValues=function(){return Object.keys(vals);};
api.GM_addValueChangeListener=function(k,fn){lid+=1;listeners[lid]={k:k,fn:fn};return lid;};
api.GM_removeValueChangeListener=function(id){delete listeners[id];};
var sendMenus=function(){var list=[];for(var c in menus[sid])list.push({id:c,name:menus[sid][c].name});post({type:"gm-menu",scriptId:sid,commands:list});};
api.GM_registerMenuCommand=function(name,fn){menus[sid]=menus[sid]||{};seq+=1;var c="c"+seq;menus[sid][c]={name:String(name),fn:fn};sendMenus();return c;};
api.GM_unregisterMenuCommand=function(c){if(menus[sid]){delete menus[sid][c];sendMenus();}};
api.GM_addStyle=function(css){var s=document.createElement("style");s.textContent=css;(document.head||document.documentElement).appendChild(s);return s;};
api.GM_xmlhttpRequest=function(d){seq+=1;var id=sid+":"+seq;pending[id]=d;
var data=typeof d.data==="string"?d.data:d.data==null?undefined:stringify(d.data);
post({type:"gm-xhr",scriptId:sid,requestId:id,details:{method:d.method||"GET",url:String(d.url),headers:d.headers||{},data:data,timeout:d.timeout||0}});
return {abort:function(){if(pending[id]){delete pending[id];post({type:"gm-xhr-abort",scriptId:sid,requestId:id});if(typeof d.onabort==="function")d.onabort({});}}};};
api.GM_openInTab=function(url,o){var bg=typeof o==="boolean"?o:!!(o&&o.active===false);var u=web(url);
if(u)post({type:"gm-open",scriptId:sid,url:u,background:bg});return {closed:false,close:function(){},onclose:null};};
api.GM_setClipboard=function(data){post({type:"gm-clipboard",scriptId:sid,text:String(data)});};
api.GM_notification=function(d,title,image,onclick){var n=typeof d==="object"&&d?d:{text:d,title:title,onclick:onclick};seq+=1;var id=sid+":"+seq;
notes[id]={onclick:n.onclick,ondone:typeof title==="function"&&typeof d==="object"?title:n.ondone};
post({type:"gm-notify",scriptId:sid,notifyId:id,title:String(n.title||info.name),text:String(n.text||"")});return {remove:function(){}};};
api.GM_download=function(d,name){var x=typeof d==="object"&&d?d:{url:d,name:name};seq+=1;var id=sid+":"+seq;downloads[id]=x;
var u=web(x.url);if(!u){delete downloads[id];if(typeof x.onerror==="function")x.onerror({error:"not_supported"});return;}
post({type:"gm-download",scriptId:sid,requestId:id,url:u,name:String(x.name||"")});};
api.GM_getResourceText=function(){return null;};
api.GM_getResourceURL=api.GM_getResourceText;
var promised=function(fn){return function(){var a=arguments;return new Promise(function(ok,no){try{ok(fn.apply(null,a));}catch(e){no(e);}});};};
api.GM={info:api.GM_info,getValue:promised(api.GM_getValue),setValue:promised(api.GM_setValue),deleteValue:promised(api.GM_deleteValue),listValues:promised(api.GM_listValues),
addValueChangeListener:promised(api.GM_addValueChangeListener),removeValueChangeListener:promised(api.GM_removeValueChangeListener),registerMenuCommand:promised(api.GM_registerMenuCommand),
unregisterMenuCommand:promised(api.GM_unregisterMenuCommand),addStyle:promised(api.GM_addStyle),
openInTab:promised(api.GM_openInTab),setClipboard:promised(api.GM_setClipboard),notification:promised(api.GM_notification),
download:promised(api.GM_download),getResourceText:promised(api.GM_getResourceText),getResourceUrl:promised(api.GM_getResourceURL),
xmlHttpRequest:function(d){return new Promise(function(ok,no){var c={};for(var k in d)c[k]=d[k];
c.onload=function(r){if(d.onload)d.onload(r);ok(r);};c.onerror=function(r){if(d.onerror)d.onerror(r);no(r);};c.ontimeout=function(r){if(d.ontimeout)d.ontimeout(r);no(r);};api.GM_xmlhttpRequest(c);});}};
return api;};
var matches=function(p){var t=function(s){try{return new RegExp(s).test(location.href);}catch(e){return false;}};
for(var i=0;i<p.excludes.length;i++)if(t(p.excludes[i]))return false;for(var j=0;j<p.matches.length;j++)if(t(p.matches[j]))return true;return false;};
var whenReady=function(runAt,fn){
if(runAt==="document-start"){if(document.documentElement){fn();return;}
var mo=new MutationObserver(function(){if(document.documentElement){mo.disconnect();fn();}});mo.observe(document,{childList:true});return;}
if(document.readyState!=="loading")fn();else document.addEventListener("DOMContentLoaded",fn,{once:true});};
window.__T3_CN_BRIDGE_URL__=${JSON.stringify(BRIDGE_SENTINEL)};
`;

const API_NAMES = [
  "GM_info",
  "GM_getValue",
  "GM_setValue",
  "GM_deleteValue",
  "GM_listValues",
  "GM_addValueChangeListener",
  "GM_removeValueChangeListener",
  "GM_registerMenuCommand",
  "GM_unregisterMenuCommand",
  "GM_addStyle",
  "GM_xmlhttpRequest",
  "GM_openInTab",
  "GM_setClipboard",
  "GM_notification",
  "GM_download",
  "GM_getResourceText",
  "GM_getResourceURL",
  "GM",
] as const;

/**
 * 一页只注入一次（window 标记去重），只在顶层窗口跑。每个脚本按 `@match`/`@exclude` 在页内判断，
 * 源码直接拼进函数体（不用 eval，x.com 的 CSP 会拦），单个脚本运行时抛错不影响其他脚本。
 */
export function buildInjectionBundle(scripts: ReadonlyArray<InjectableScript>, token: string) {
  if (scripts.length === 0) return "";
  const body = scripts
    .map(({ meta, source, values }) => {
      const info = {
        id: meta.id,
        name: meta.name,
        version: meta.version,
        description: meta.description,
        grants: meta.grants,
        ...compilePatterns(meta),
      };
      return `(function(){var info=${JSON.stringify(info)};if(!matches(info))return;
var api=makeApi(info,${JSON.stringify(values)});
whenReady(${JSON.stringify(meta.runAt ?? "document-end")},function(){try{(function(${API_NAMES.join(",")},unsafeWindow){
${source}
}).call(window,${API_NAMES.map((name) => `api.${name}`).join(",")},window);}catch(e){console.error("[t3cn userscript] "+info.name,e);}});
})();`;
    })
    .join("\n");
  return `(function(){if(window.top!==window||window.__t3cnUserscripts)return;window.__t3cnUserscripts=1;
var TOKEN=${JSON.stringify(token)};${RUNTIME}
${body}
})();`;
}

export interface GmCallContext {
  readonly meta: UserscriptMeta | undefined;
  readonly pageUrl: string;
  readonly token: string;
  readonly expectedToken: string;
}

/**
 * RN 只替「当前页命中、已启用且声明了对应权限」的脚本办事（发请求、开标签、写剪贴板、通知、下载），
 * 网页伪造的消息带不出正确的 token。
 */
export function gmAllowed(input: GmCallContext, grants: ReadonlyArray<string>): boolean {
  if (input.meta === undefined || input.token !== input.expectedToken) return false;
  if (!input.meta.grants.some((grant) => grants.includes(grant))) return false;
  return patternsMatch(compilePatterns(input.meta), input.pageUrl);
}

export function xhrAllowed(input: GmCallContext & { readonly requestUrl: string }): boolean {
  return gmAllowed(input, XHR_GRANTS) && /^https?:\/\//i.test(input.requestUrl);
}
