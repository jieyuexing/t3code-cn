// 注入网页的代码写成字符串：Hermes 下 `fn.toString()` 拿不到源码。
// 只在 X（mediaViewer / immersive_timeline / 帖子）与 YouTube 播放页保存极简进度，
// 仅用同标签 sessionStorage，不存网址参数、标题、字幕、用户名或私密页面。

export const VIDEO_RESUME_STORAGE_KEY = "__t3cn_video_resume_v1";

/**
 * 锁屏/前后台/同标签刷新视频续播修复脚本（可重复注入，靠 window 标记去重）。
 * 只监听文档捕获阶段媒体与生命周期事件，无 MutationObserver、无轮询定时器、不自动 play。
 */
export const VIDEO_RESUME_SCRIPT = `(function(){
if(window.top!==window||window.__t3cnVideoResume)return;
window.__t3cnVideoResume=1;

var KEY=${JSON.stringify(VIDEO_RESUME_STORAGE_KEY)};
var TTL=2*60*60*1000;
var MAX_ITEMS=24;
var MIN_DURATION=5;
var MIN_SAVE=2;
var ZERO_MAX=1;
var SAVE_INTERVAL=2000;
var RESUME_WINDOW=30000;
var GESTURE_WINDOW=2500;
var SEEK_ECHO_WINDOW=2000;

var X_HOSTS={"x.com":1,"www.x.com":1,"mobile.x.com":1,"twitter.com":1,"www.twitter.com":1,"mobile.twitter.com":1};
var YT_HOSTS={"youtube.com":1,"www.youtube.com":1,"m.youtube.com":1,"youtu.be":1};
var X_PRIV={"messages":1,"notifications":1,"settings":1,"compose":1,"login":1,"logout":1,"account":1,"bookmarks":1,"lists":1,"verified-choose":1,"premium":1};
var X_PRIV_I=["/i/chat","/i/grok","/i/flow","/i/bookmarks","/i/lists"];
var X_RESERVED={"i":1,"home":1,"explore":1,"search":1,"hashtag":1,"messages":1,"notifications":1,"settings":1,"compose":1,"login":1,"logout":1,"account":1,"bookmarks":1,"lists":1,"jobs":1,"tos":1,"privacy":1,"intent":1,"share":1,"premium":1,"communities":1,"verified":1,"download":1,"support":1,"about":1};
var YT_PRIV=["/account","/feed/history","/feed/library","/feed/playlists","/paid_memberships","/studio"];
var X_HANDLE=/^[A-Za-z0-9_]{1,15}$/;
var X_STATUS=/^\\d{5,25}$/;
var YT_ID=/^[A-Za-z0-9_-]{6,20}$/;
var SAFE_KEY=/^(?:x:\\d{5,25}(?::v\\d{1,2})?|yt:[A-Za-z0-9_-]{6,20})$/;

var initial=safeParseUrl(location.href);
if(!initial||(!X_HOSTS[initial.hostname]&&!YT_HOSTS[initial.hostname]))return;
var memoryItems={};
var lastWriteAt={};
var lastKeyTime={};
var lastActiveKey="";
var lastActiveAt=0;
var lastGestureAt=0;
var lastScriptSeek=null;
var retriedKey="";
var armUntil=0;
var bootUntil=Date.now()+RESUME_WINDOW;
var recoveryUntil=bootUntil;

function now(){return Date.now();}
function round1(n){return Math.round(n*10)/10;}
function endMargin(d){return d>0?Math.min(2,d*0.1):2;}

function safeParseUrl(raw){
try{
var u=new URL(raw);
if(u.protocol!=="https:"&&u.protocol!=="http:")return null;
return u;
}catch(e){return null;}
}

function allowedPage(u){
if(!u)return false;
var host=(u.hostname||"").toLowerCase();
var path=(u.pathname.replace(/\\/+$/,"")||"/").toLowerCase();
if(X_HOSTS[host]){
var first=path.split("/")[1]||"";
if(X_PRIV[first])return false;
for(var i=0;i<X_PRIV_I.length;i++){
var p=X_PRIV_I[i];
if(path===p||path.indexOf(p+"/")===0)return false;
}
return true;
}
if(host==="studio.youtube.com")return false;
if(YT_HOSTS[host]){
for(var j=0;j<YT_PRIV.length;j++){
var yp=YT_PRIV[j];
if(path===yp||path.indexOf(yp+"/")===0)return false;
}
return true;
}
return false;
}

function pathParts(pathname){
var raw=pathname.replace(/\\/+$/,"").split("/");
var out=[];
for(var i=0;i<raw.length;i++){if(raw[i])out.push(raw[i]);}
return out;
}

function parseYouTubeId(u){
var host=(u.hostname||"").toLowerCase();
if(!YT_HOSTS[host]||!allowedPage(u))return "";
var parts=pathParts(u.pathname);
var id="";
if(host==="youtu.be")id=parts[0]||"";
else if(parts[0]==="watch")id=u.searchParams.get("v")||"";
else if(parts[0]==="shorts"&&parts[1])id=parts[1];
else if((parts[0]==="live"||parts[0]==="embed")&&parts[1])id=parts[1];
return YT_ID.test(id)?id:"";
}

function parseXStatus(u){
if(!u||!X_HOSTS[(u.hostname||"").toLowerCase()])return null;
var parts=pathParts(u.pathname);
var statusId="",rest=[];
if(parts[0]==="i"&&parts[1]==="web"&&parts[2]==="status"&&parts[3]){
statusId=parts[3];rest=parts.slice(4);
}else if(parts[0]==="i"&&parts[1]==="status"&&parts[2]){
statusId=parts[2];rest=parts.slice(3);
}else if(parts[0]&&parts[1]==="status"&&parts[2]){
if(!X_HANDLE.test(parts[0])||X_RESERVED[parts[0].toLowerCase()])return null;
statusId=parts[2];rest=parts.slice(3);
}else{return null;}
if(!X_STATUS.test(statusId))return null;
var mediaViewer=rest[0]==="mediaViewer";
var urlVideo=rest[0]==="video"&&/^\\d+$/.test(rest[1]||"")?parseInt(rest[1],10):0;
return {id:statusId,mediaViewer:mediaViewer,urlVideo:urlVideo};
}

function isImmersive(u){
var path=(u.pathname.replace(/\\/+$/,"")||"/").toLowerCase();
return path==="/i/immersive_timeline"||path.indexOf("/i/immersive_timeline/")===0;
}

function readCurrentTweet(u){
var raw=u.searchParams.get("currentTweet")||"";
return X_STATUS.test(raw)?raw:"";
}

function isYtAd(){
try{
var player=document.getElementById("movie_player")||document.querySelector(".html5-video-player");
if(!player||!player.classList)return false;
return player.classList.contains("ad-showing")||player.classList.contains("ad-interrupting");
}catch(e){return false;}
}

function readArticleInfo(v){
var article=v.closest?v.closest("article"):null;
if(!article)return null;
var all=article.querySelectorAll("video");
var count=all.length||1;
var index=-1;
for(var i=0;i<all.length;i++){if(all[i]===v){index=i;break;}}
var isQuoted=false;
var quoteBox=v.closest?v.closest('[data-testid="quoteTweet"],[role="link"][tabindex="0"]'):null;
if(quoteBox&&article.contains(quoteBox)&&quoteBox!==article&&quoteBox.querySelector('a[href*="/status/"]')){
isQuoted=true;
}
var root=isQuoted?quoteBox:article;
var links=root.querySelectorAll('a[href*="/status/"]');
var statusId="";
for(var j=0;j<links.length;j++){
var a=links[j];
if(!isQuoted){
var qb=a.closest?a.closest('[data-testid="quoteTweet"],[role="link"][tabindex="0"]'):null;
if(qb&&article.contains(qb)&&qb!==article)continue;
}
if(a.querySelector("time")){
var parsed=parseXStatus(safeParseUrl(a.href||""));
if(parsed){statusId=parsed.id;break;}
}
}
return {statusId:statusId,isQuoted:isQuoted,index:index,count:count};
}

function withSlot(base,index,count,urlVideo){
if(count>1){
if(index<0||index>=count)return "";
return base+":v"+index;
}
if(urlVideo>1)return base+":v"+(urlVideo-1);
return base;
}

function resolveKey(v){
var u=safeParseUrl(location.href);
if(!u||!allowedPage(u))return "";
var host=(u.hostname||"").toLowerCase();
if(YT_HOSTS[host]){
if(isYtAd())return "";
var ytId=parseYouTubeId(u);
if(!ytId)return "";
var ytKey="yt:"+ytId;
return SAFE_KEY.test(ytKey)?ytKey:"";
}
if(!X_HOSTS[host])return "";
var pageStatus=parseXStatus(u);
var queryTweet=readCurrentTweet(u);
var info=readArticleInfo(v);
if((pageStatus&&pageStatus.mediaViewer)||isImmersive(u)){
if(u.searchParams.has("currentTweet")&&!queryTweet)return "";
if(queryTweet&&info&&info.statusId&&queryTweet!==info.statusId)return "";
}
var index=info?info.index:0;
var count=info?info.count:1;
var key="";
if(pageStatus&&pageStatus.mediaViewer){
if(info&&info.statusId){
key=withSlot("x:"+info.statusId,index,count,info.statusId===pageStatus.id?pageStatus.urlVideo:0);
}else if(queryTweet){
key=withSlot("x:"+queryTweet,index,count,queryTweet===pageStatus.id?pageStatus.urlVideo:0);
}else{
key=withSlot("x:"+pageStatus.id,index,count,pageStatus.urlVideo);
}
}else if(isImmersive(u)){
if(info&&info.statusId){
key=withSlot("x:"+info.statusId,index,count,0);
}else if(queryTweet){
key=withSlot("x:"+queryTweet,index,count,0);
}else{return "";}
}else if(pageStatus){
if(info&&info.statusId&&info.statusId!==pageStatus.id){
key=withSlot("x:"+info.statusId,index,count,0);
}else if(info&&info.isQuoted&&!info.statusId){
return "";
}else{
key=withSlot("x:"+pageStatus.id,index,count,pageStatus.urlVideo);
}
}else{
if(!info||!info.statusId)return "";
key=withSlot("x:"+info.statusId,index,count,0);
}
return SAFE_KEY.test(key)?key:"";
}

function cleanMap(raw){
var out={};
if(!raw||typeof raw!=="object")return out;
var t=now();
var keys=Object.keys(raw);
for(var i=0;i<keys.length;i++){
var k=keys[i];
if(!SAFE_KEY.test(k))continue;
var e=raw[k];
if(!e||typeof e!=="object")continue;
if(typeof e.t!=="number"||!isFinite(e.t)||e.t<MIN_SAVE)continue;
if(typeof e.at!=="number"||!isFinite(e.at)||t-e.at>TTL||e.at>t+60000)continue;
var d=typeof e.d==="number"&&isFinite(e.d)&&e.d>0?round1(e.d):0;
out[k]={t:round1(e.t),d:d,at:e.at,a:e.a===1?1:0,c:e.c===1?1:0};
}
var kept=Object.keys(out);
if(kept.length>MAX_ITEMS){
kept.sort(function(x,y){return out[y].at-out[x].at;});
var trimmed={};
for(var j=0;j<MAX_ITEMS;j++){trimmed[kept[j]]=out[kept[j]];}
return trimmed;
}
return out;
}

function readStore(){
try{
var raw=window.sessionStorage.getItem(KEY);
if(!raw)return cleanMap(memoryItems);
var parsed=JSON.parse(raw);
if(!parsed||parsed.v!==1||typeof parsed.items!=="object")return cleanMap(memoryItems);
var items=cleanMap(parsed.items);
memoryItems=items;
return items;
}catch(e){return cleanMap(memoryItems);}
}

function writeStore(items){
var cleaned=cleanMap(items);
memoryItems=cleaned;
try{
if(!Object.keys(cleaned).length)window.sessionStorage.removeItem(KEY);
else window.sessionStorage.setItem(KEY,JSON.stringify({v:1,items:cleaned}));
}catch(e){}
}

function getEntry(key){
if(!SAFE_KEY.test(key))return null;
var items=readStore();
return items[key]||null;
}

function setEntry(key,entry){
if(!SAFE_KEY.test(key))return;
var items=readStore();
items[key]=entry;
writeStore(items);
}

function deleteEntry(key){
if(!SAFE_KEY.test(key))return;
var items=readStore();
if(!items[key])return;
delete items[key];
delete lastWriteAt[key];
writeStore(items);
}

function videoTime(v){
return typeof v.currentTime==="number"&&isFinite(v.currentTime)?Math.max(0,v.currentTime):0;
}

function videoDuration(v){
return typeof v.duration==="number"&&isFinite(v.duration)&&v.duration>0?v.duration:0;
}

function isMediaVideo(node){
return node&&node.tagName==="VIDEO";
}

function saveVideo(v,arm,force){
var key=resolveKey(v);
if(!key)return false;
if(v.duration===Infinity)return false;
var cur=videoTime(v);
var dur=videoDuration(v);
if(dur<MIN_DURATION){
if(arm&&dur===0){
var prev=getEntry(key);
if(prev&&prev.c===0&&prev.t>=MIN_SAVE&&prev.d>=MIN_DURATION){
setEntry(key,{t:prev.t,d:prev.d,at:now(),a:1,c:0});
lastActiveKey=key;
lastActiveAt=now();
return true;
}
}
return false;
}
if(v.ended||(dur>0&&cur>=dur-endMargin(dur))){
deleteEntry(key);
return false;
}
if(cur<MIN_SAVE){
if(arm){
var existing=getEntry(key);
if(existing&&existing.c===0&&existing.t>=MIN_SAVE){
setEntry(key,{t:existing.t,d:existing.d||round1(dur),at:now(),a:1,c:0});
lastActiveKey=key;
lastActiveAt=now();
return true;
}
}
return false;
}
var t=now();
if(!force&&!arm&&t-(lastWriteAt[key]||0)<SAVE_INTERVAL)return false;
var keepArm=arm||t<=armUntil;
lastWriteAt[key]=t;
lastKeyTime[key]=cur;
lastActiveKey=key;
lastActiveAt=t;
setEntry(key,{t:round1(cur),d:round1(dur),at:t,a:keepArm?1:0,c:0});
return true;
}

function isDurationCompatible(savedDur,curDur){
if(savedDur<=0||curDur<=0)return true;
var tol=Math.max(3,savedDur*0.15);
return Math.abs(savedDur-curDur)<=tol;
}

function isSeekable(v,target){
try{
var sk=v.seekable;
if(!sk||!sk.length)return true;
var end=sk.end(sk.length-1);
return typeof end!=="number"||!isFinite(end)||end>=target-0.5;
}catch(e){return true;}
}

function markConsumed(key,entry){
setEntry(key,{t:entry.t,d:entry.d,at:now(),a:0,c:1});
}

function tryRestore(v){
if(!isMediaVideo(v))return false;
var t=now();
if(t>recoveryUntil)return false;
var key=resolveKey(v);
if(!key)return false;
var entry=getEntry(key);
if(!entry||entry.c===1||document.hidden||pickDominantVideo()!==v)return false;
if(entry.a!==1&&t>bootUntil)return false;
var cur=videoTime(v);
if(cur>=ZERO_MAX)return false;
if(v.ended)return false;
var dur=videoDuration(v);
if(typeof v.readyState==="number"&&v.readyState<1)return false;
if(dur<=0||dur<MIN_DURATION)return false;
if(!isDurationCompatible(entry.d,dur))return false;
if(entry.t<MIN_SAVE||entry.t>=dur-endMargin(dur))return false;
if(!isSeekable(v,entry.t))return false;
lastScriptSeek={video:v,key:key,target:entry.t,at:t};
lastKeyTime[key]=entry.t;
try{v.currentTime=entry.t;}catch(e){lastScriptSeek=null;return false;}
markConsumed(key,entry);
return true;
}

function pickDominantVideo(){
var videos=document.querySelectorAll("video");
if(!videos||!videos.length)return null;
var vw=window.innerWidth||0,vh=window.innerHeight||0;
var cands=[];
for(var i=0;i<videos.length&&i<20;i++){
var v=videos[i];
if(v.ended)continue;
var st=null;
try{st=window.getComputedStyle(v);}catch(e){}
if(st&&(st.display==="none"||st.visibility==="hidden"||parseFloat(st.opacity||"1")<=0.05))continue;
var r=v.getBoundingClientRect?v.getBoundingClientRect():{left:0,top:0,right:0,bottom:0,width:0,height:0};
var w=r.width||0,h=r.height||0;
var area=0;
if(vw>0&&vh>0){
var left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(vw,r.right),bottom=Math.min(vh,r.bottom);
area=Math.max(0,right-left)*Math.max(0,bottom-top);
}else if(videos.length===1){
area=Math.max(0,w)*Math.max(0,h);
}
if(w<120||h<80||area<120*80)continue;
cands.push({v:v,area:area,playing:!v.paused&&!v.ended});
}
if(!cands.length){
var u=safeParseUrl(location.href);
if(u&&YT_HOSTS[(u.hostname||"").toLowerCase()]&&!isYtAd()&&parseYouTubeId(u)){
var main=document.querySelector(".html5-main-video");
if(main&&!main.ended)return main;
}
return null;
}
var playing=[];
for(var j=0;j<cands.length;j++){if(cands[j].playing)playing.push(cands[j]);}
var pool=playing.length?playing:cands;
if(playing.length>=2)return null;
pool.sort(function(a,b){return b.area-a.area;});
if(pool.length>=2&&pool[0].area>0&&pool[1].area/pool[0].area>=0.85)return null;
return pool[0].v;
}

function captureAll(){
var u=safeParseUrl(location.href);
if(!u||!allowedPage(u))return;
retriedKey="";
armUntil=now()+2000;
var dom=pickDominantVideo();
if(dom&&saveVideo(dom,true,true))return;
if(lastActiveKey&&now()-lastActiveAt<=TTL){
var existing=getEntry(lastActiveKey);
if(existing&&existing.c===0&&existing.t>=MIN_SAVE){
var samePage=!YT_HOSTS[(u.hostname||"").toLowerCase()]||lastActiveKey==="yt:"+parseYouTubeId(u);
if(samePage){setEntry(lastActiveKey,{t:existing.t,d:existing.d,at:now(),a:1,c:0});}
}
}
}

function wakeAndScan(){
armUntil=0;
recoveryUntil=now()+RESUME_WINDOW;
var u=safeParseUrl(location.href);
if(!u||!allowedPage(u))return;
tryRestore(pickDominantVideo());
}

function onGesture(){lastGestureAt=now();}

function onTimeUpdate(e){
var v=e.target;
if(!isMediaVideo(v))return;
var key=resolveKey(v);
if(!key)return;
var cur=videoTime(v);
var dur=videoDuration(v);
var prev=lastKeyTime[key]||0;
if(cur>=MIN_SAVE&&cur<dur-endMargin(dur)&&now()-(lastWriteAt[key]||0)<SAVE_INTERVAL)return;
if(dur>0&&prev>=dur-endMargin(dur)&&cur<ZERO_MAX){
lastKeyTime[key]=cur;
deleteEntry(key);
return;
}
if(cur>=MIN_SAVE&&!document.hidden){
var entry=getEntry(key);
if(entry&&entry.a===1&&cur>=entry.t+1.5){
saveVideo(v,false,true);
return;
}
}
saveVideo(v,false,false);
}

function onPause(e){
var v=e.target;
if(!isMediaVideo(v))return;
saveVideo(v,!!document.hidden,true);
}

function onEnded(e){
var v=e.target;
if(!isMediaVideo(v))return;
var key=resolveKey(v);
if(!key)return;
lastKeyTime[key]=0;
deleteEntry(key);
}

function onSeeking(e){
var v=e.target;
if(!isMediaVideo(v))return;
var key=resolveKey(v);
if(!key)return;
var cur=videoTime(v);
var t=now();
if(lastScriptSeek&&lastScriptSeek.key===key&&t-lastScriptSeek.at<=SEEK_ECHO_WINDOW&&Math.abs(cur-lastScriptSeek.target)<=2){
return;
}
var entry=getEntry(key);
if(cur<ZERO_MAX){
var recentGesture=t-lastGestureAt<=GESTURE_WINDOW;
var waitingRecovery=(document.hidden||t<=recoveryUntil)&&entry&&entry.a===1&&entry.c===0;
if(recentGesture||!waitingRecovery){
lastKeyTime[key]=cur;
deleteEntry(key);
}
return;
}
if(!document.hidden&&cur>=MIN_SAVE){
lastWriteAt[key]=t;
lastKeyTime[key]=cur;
setEntry(key,{t:round1(cur),d:round1(videoDuration(v)),at:t,a:0,c:1});
}
}

function onSeeked(e){
var v=e.target;
if(!isMediaVideo(v))return;
var key=resolveKey(v);
if(!key)return;
if(lastScriptSeek&&lastScriptSeek.key===key){
lastScriptSeek=null;
return;
}
var cur=videoTime(v);
if(cur<ZERO_MAX){
var t=now();
var entry=getEntry(key);
var waitingRecovery=(document.hidden||t<=recoveryUntil)&&entry&&entry.a===1&&entry.c===0;
if(t-lastGestureAt<=GESTURE_WINDOW||!waitingRecovery){
lastKeyTime[key]=cur;
deleteEntry(key);
return;
}
tryRestore(v);
return;
}
saveVideo(v,false,true);
}

// 播放器在首次 seeked 前再次设置 src，WebView 会派发 emptied，前一次跳转会被取消。
function onEmptied(e){
var pending=lastScriptSeek;
if(!pending||pending.video!==e.target||pending.key===retriedKey||now()-pending.at>SEEK_ECHO_WINDOW)return;
lastScriptSeek=null;
var entry=getEntry(pending.key);
if(entry&&entry.c===1&&entry.t===pending.target&&lastGestureAt<pending.at){
retriedKey=pending.key;
setEntry(pending.key,{t:entry.t,d:entry.d,at:entry.at,a:1,c:0});
}
}

function onReady(e){
var v=e.target;
if(!isMediaVideo(v))return;
tryRestore(v);
}

document.addEventListener("pointerdown",onGesture,{capture:true,passive:true});
document.addEventListener("touchstart",onGesture,{capture:true,passive:true});
document.addEventListener("keydown",onGesture,{capture:true,passive:true});
document.addEventListener("timeupdate",onTimeUpdate,true);
document.addEventListener("pause",onPause,true);
document.addEventListener("ended",onEnded,true);
document.addEventListener("seeking",onSeeking,true);
document.addEventListener("seeked",onSeeked,true);
document.addEventListener("emptied",onEmptied,true);
document.addEventListener("loadedmetadata",onReady,true);
document.addEventListener("loadeddata",onReady,true);
document.addEventListener("canplay",onReady,true);
document.addEventListener("durationchange",onReady,true);

document.addEventListener("visibilitychange",function(){
if(document.hidden)captureAll();
else wakeAndScan();
},true);
window.addEventListener("pagehide",captureAll,true);
window.addEventListener("freeze",captureAll,true);
window.addEventListener("pageshow",wakeAndScan,true);

window.__t3cnVideoResumeApi={capture:captureAll,wake:wakeAndScan};
})();`;

/** 可选：面板切走/遮挡/进后台时，在 PAUSE_MEDIA_SCRIPT 之前调用以锁定当前视频快照。 */
export const VIDEO_RESUME_CAPTURE_SCRIPT = `(function(){try{if(window.__t3cnVideoResumeApi)window.__t3cnVideoResumeApi.capture();}catch(e){}})();true;`;

/** 可选：面板切回前台/重新可见时调用，打开恢复窗口并检查已归零的视频。 */
export const VIDEO_RESUME_WAKE_SCRIPT = `(function(){try{if(window.__t3cnVideoResumeApi)window.__t3cnVideoResumeApi.wake();}catch(e){}})();true;`;
