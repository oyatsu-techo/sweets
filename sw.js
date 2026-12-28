// 版を上げるときは version.js と必ず同じ番号にする（test\ui-check.py が食い違いを調べる）
const VERSION='sweets-mobile-v1.0.12';
const FILES=['./','./index.html','./style.css','./app.js','./core.js','./db.js','./version.js','./manifest.webmanifest','./icon-180.png','./icon-512.png'];
const ASSETS=new Set(FILES.map(path=>new URL(path,self.registration.scope).pathname));
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(VERSION);for(const path of FILES){const res=await fetch(new Request(path,{cache:'reload'}));if(!res.ok)throw Error(`cache fetch failed: ${path}`);const copy=res.clone();await c.put(path,copy)}})()));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('sweets-mobile-')&&k!==VERSION).map(k=>caches.delete(k))))));
self.addEventListener('message',e=>{if(e.data==='SKIP_WAITING')self.skipWaiting()});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.origin!==location.origin||e.request.method!=='GET'||!ASSETS.has(u.pathname))return;e.respondWith(caches.match(e.request).then(cached=>cached||fetch(e.request).then(res=>{if(res.ok){const copy=res.clone();caches.open(VERSION).then(c=>c.put(e.request,copy))}return res}).catch(()=>caches.match('./index.html'))))});
