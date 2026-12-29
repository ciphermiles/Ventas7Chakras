"use strict";
// Solo recursos estáticos propios. Datos, sesión y configuración siempre por red.
const CACHE_NAME="7-chakras-pos-v24";
const SHELL=["./","./index.html","./styles.css?v=24","./supabase/functions/pos-v20/finance.js?v=21","./treasury.js?v=24","./app.js?v=24","./manifest.webmanifest","./icon-192.png","./icon-512.png","./apple-touch-icon.png","./logo-cliente-original.png"];
const URLs=new Set(SHELL.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener("install",e=>e.waitUntil(caches.open(CACHE_NAME).then(c=>c.addAll(SHELL))));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("7-chakras-pos-")&&k!==CACHE_NAME).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{
  if(e.request.method!=="GET" || !URLs.has(e.request.url)) return;
  e.respondWith(fetch(e.request,{cache:"no-cache"}).catch(()=>caches.match(e.request)));
});
