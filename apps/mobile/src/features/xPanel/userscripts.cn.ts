// 电脑 /api/cn/browser/userscripts 下发的脚本元数据，以及注入网页的轻量 GM_* 垫片。

export interface UserscriptMeta {
  readonly id: string;
  readonly fileName: string;
  readonly name: string;
  readonly version: string | null;
  readonly description: string | null;
  readonly matches: ReadonlyArray<string>;
  readonly excludes: ReadonlyArray<string>;
  readonly grants: ReadonlyArray<string>;
  readonly runAt: string | null;
  readonly sha256: string;
  readonly bytes: number;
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

export function compilePatterns(meta: Pick<UserscriptMeta, "matches" | "excludes">) {
  return {
    matches: meta.matches.flatMap((pattern) => matchPatternSource(pattern) ?? []),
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
window.__t3cnGm={
xhr:function(id,r){var d=pending[id];if(!d)return;delete pending[id];
var res={status:r.status||0,statusText:r.statusText||"",responseText:r.responseText||"",responseHeaders:r.responseHeaders||"",finalUrl:r.finalUrl||d.url,readyState:4,context:d.context};
res.response=res.responseText;if(d.responseType==="json"){try{res.response=JSON.parse(res.responseText);}catch(e){res.response=null;}}
var fire=function(n,a){if(typeof d[n]==="function"){try{d[n](a);}catch(e){console.error(e);}}};
if(r.error){fire(r.error==="timeout"?"ontimeout":"onerror",res);}else{fire("onreadystatechange",res);fire("onload",res);}fire("onloadend",res);},
menu:function(sid,cid){var m=menus[sid]&&menus[sid][cid];if(m){try{m.fn();}catch(e){console.error(e);}}}
};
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
return {abort:function(){if(pending[id]){delete pending[id];if(typeof d.onabort==="function")d.onabort({});}}};};
var promised=function(fn){return function(){var a=arguments;return new Promise(function(ok,no){try{ok(fn.apply(null,a));}catch(e){no(e);}});};};
api.GM={info:api.GM_info,getValue:promised(api.GM_getValue),setValue:promised(api.GM_setValue),deleteValue:promised(api.GM_deleteValue),listValues:promised(api.GM_listValues),
addValueChangeListener:promised(api.GM_addValueChangeListener),removeValueChangeListener:promised(api.GM_removeValueChangeListener),registerMenuCommand:promised(api.GM_registerMenuCommand),
unregisterMenuCommand:promised(api.GM_unregisterMenuCommand),addStyle:promised(api.GM_addStyle),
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

/** RN 只替「当前页命中、已启用且声明了 xhr 权限」的脚本发请求，网页伪造的消息带不出正确的 token。 */
export function xhrAllowed(input: {
  readonly meta: UserscriptMeta | undefined;
  readonly pageUrl: string;
  readonly requestUrl: string;
  readonly token: string;
  readonly expectedToken: string;
}): boolean {
  if (input.meta === undefined || input.token !== input.expectedToken) return false;
  if (!input.meta.grants.some((grant) => XHR_GRANTS.includes(grant))) return false;
  if (!patternsMatch(compilePatterns(input.meta), input.pageUrl)) return false;
  return /^https?:\/\//i.test(input.requestUrl);
}
