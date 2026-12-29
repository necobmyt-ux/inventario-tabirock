// Guarda la app en el celular para que abra sin internet.
// Los datos no pasan por aquí: los maneja index.html.
const CACHE = 'tabirock-v1';
const FIREBASE = 'https://www.gstatic.com/firebasejs/10.12.0/';
const NECESARIOS = ['./', FIREBASE + 'firebase-app.js', FIREBASE + 'firebase-database.js'];
const OPCIONALES = ['https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js'];
const FUENTES = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

self.addEventListener('install', ev => ev.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(NECESARIOS.map(u => new Request(u, { cache: 'reload' })));
  await Promise.all(OPCIONALES.map(u => cache.add(u).catch(() => {})));
  await self.skipWaiting();
})()));

self.addEventListener('activate', ev => ev.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('tabirock-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', ev => {
  if (ev.request.method !== 'GET') return;
  if (ev.request.mode === 'navigate') { ev.respondWith(pagina(ev.request)); return; }
  const url = ev.request.url;
  if (NECESARIOS.includes(url) || OPCIONALES.includes(url) || FUENTES.includes(new URL(url).origin)) ev.respondWith(guardado(ev.request));
});

// La página: primero la versión nueva; si no hay red o tarda, la guardada
async function pagina(req) {
  const cache = await caches.open(CACHE);
  const red = fetch(req.url, { cache: 'no-cache' }).then(async r => {
    if (r.ok) await cache.put('./', r.clone());
    return r;
  });
  red.catch(() => {});
  const copia = await cache.match('./');
  if (!copia) return red;
  const espera = new Promise(ok => setTimeout(() => ok(copia), 4000));
  return Promise.race([red.then(r => r.ok ? r : copia).catch(() => copia), espera]);
}

// Librerías y letra: no cambian, se usa la copia guardada
async function guardado(req) {
  const cache = await caches.open(CACHE);
  const copia = await cache.match(req.url);
  if (copia) return copia;
  const r = await fetch(req);
  if (r.ok || r.type === 'opaque') await cache.put(req.url, r.clone());
  return r;
}
