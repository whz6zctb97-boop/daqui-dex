/* DaQuiDex — service worker (PWA)
 *
 * Strategia prudente:
 * - App shell (index, manifest, icone) in cache: l'app si apre anche offline.
 * - Navigazioni (index.html) NETWORK-FIRST: online si riceve sempre la
 *   versione più recente pubblicata su GitHub Pages; la copia in cache è
 *   solo il fallback offline. Gli aggiornamenti non restano "bloccati".
 * - Icone/manifest: stale-while-revalidate (veloci, si aggiornano da soli).
 * - Runtime cache SOLO per contenuti pubblici: immagini carte/loghi e GET
 *   catalogo/prezzi TCGdex/CardDex (rete prima, cache solo fallback).
 * - Supabase (account, collezione cloud, token), posizione/negozi, CDN JS
 *   e qualsiasi altra origine NON vengono intercettati. Nessun dato
 *   personale o sensibile finisce in cache.
 *
 * A ogni nuova versione dell'app aggiornare SW_VERSION insieme alla
 * versione in index.html (meta daquidex-version / APP_VERSION): cambia il
 * nome della cache e le copie vecchie vengono eliminate in attivazione.
 */
'use strict';

const SW_VERSION = '2026.12.16.93';
const CACHE_NAME = 'daquidex-shell-' + SW_VERSION;
const RUNTIME_CACHE = 'daquidex-images-v3';
const API_CACHE = 'daquidex-api-v3';
let runtimePuts=0;

/* Percorsi relativi allo scope: funzionano sia in locale sia nel
 * sottopercorso di GitHub Pages (es. /daqui-dex/). */
const INDEX_URL = new URL('./index.html', self.registration.scope).href;
const APP_SHELL = [
  './index.html',
  './latest-reel.json',
  './latest-reel-cover.jpg',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png'
];
const SHELL_URLS = new Set(
  APP_SHELL.map((path) => new URL(path, self.registration.scope).href)
);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      /* L'index è indispensabile per l'offline: se manca, l'installazione
       * deve fallire e riprovare, non attivarsi con shell incompleta. */
      await cache.add(new Request('./index.html', { cache: 'reload' }));
      /* Solo essenziale in installazione: icone grandi si salvano quando
       * servono (stale-while-revalidate), senza rallentare il primo avvio. */
      await Promise.allSettled(
        ['./manifest.webmanifest', './icons/icon-192.png', './latest-reel.json', './latest-reel-cover.jpg']
          .map((path) => cache.add(new Request(path, { cache: 'reload' })))
      );
    })
    /* Niente skipWaiting forzato qui: la nuova versione si attiva alla
     * chiusura/riapertura dell'app, senza interrompere chi la sta usando.
     * L'index è comunque network-first, quindi i contenuti sono freschi. */
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) =>
            (name.startsWith('daquidex-shell-') && name !== CACHE_NAME) ||
            (name.startsWith('daquidex-runtime-') && name !== RUNTIME_CACHE) ||
            (name.startsWith('daquidex-images-') && name !== RUNTIME_CACHE) ||
            (name.startsWith('daquidex-api-') && name !== API_CACHE))
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

/* La pagina chiede l'attivazione immediata solo dopo il tap su
 * "Aggiorna ora": nessuna ricarica automatica imposta dal service worker.
 * GET_VERSION permette di riconoscere/deduplicare la versione in attesa. */
self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ type: 'VERSION', version: SW_VERSION });
  }
});

function offlineFallback() {
  return new Response(
    '<!doctype html><html lang="it"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>DaQuiDex — Offline</title></head>' +
    '<body style="margin:0;background:#17191d;color:#f7f7f4;' +
    'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;' +
    'display:grid;place-items:center;min-height:100dvh;text-align:center;padding:24px">' +
    '<main><div style="font-size:44px;font-weight:900;color:#ffda45">D</div>' +
    '<h1 style="font-size:22px">Sei offline</h1>' +
    '<p style="color:#a5aab4;line-height:1.55">DaQuiDex non è ancora stata ' +
    'salvata su questo dispositivo. Riconnettiti e aprila una volta: ' +
    'poi l’app e i dati salvati sul dispositivo si apriranno offline. Ricerca, prezzi, login, sincronizzazione e OCR richiedono internet.</p></main></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

/* Navigazione: rete prima (aggiornamenti immediati), cache solo offline. */
async function handleNavigation(request, event) {
  try {
    /* no-cache: rivalida con il server, niente index vecchio dalla
     * cache HTTP di GitHub Pages. Si usa l'URL (non la Request di
     * navigazione, che non può essere ricostruita con opzioni). */
    const network = fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' });
    /* Anche se rispondiamo dalla cache per timeout, la rete lenta deve
     * aggiornare la copia offline per la prossima apertura. */
    if (event) event.waitUntil(network.then(async (late) => {
      if (late && late.ok) {
        const copy = late.clone();
        const cache = await caches.open(CACHE_NAME);
        await cache.put(INDEX_URL, copy);
      }
    }).catch(() => {}));
    const response = await Promise.race([
      network,
      new Promise((resolve) => setTimeout(() => resolve(null), 1200))
    ]);
    if (response && response.ok) return response;
    const cached = await caches.match(INDEX_URL, { ignoreSearch: true });
    if (cached) return cached;
    if (response) return response;
    /* Rete lenta e nessuna cache: aspetta la rete vera, niente
       pagina offline artificiale mentre sta ancora arrivando. */
    const late = await network;
    return late && late.ok ? late : (late || offlineFallback());
  } catch (error) {
    const cached = await caches.match(INDEX_URL, { ignoreSearch: true });
    return cached || offlineFallback();
  }
}

/* Icone e manifest: risposta immediata dalla cache, aggiornamento dietro. */
async function handleShellAsset(request, event) {
  const cache = await caches.open(CACHE_NAME);
  /* Chiave normalizzata senza query: ?v=timestamp non deve creare
     copie duplicate né far rispondere la copia vecchia. */
  const keyUrl = new URL(request.url);
  keyUrl.search = '';
  const key = keyUrl.href;
  const isReel = /\/latest-reel\.(?:json|jpg)$/.test(keyUrl.pathname);
  const cached = await cache.match(key);
  const network = fetch(request.url, {
    cache: 'no-cache',
    credentials: 'same-origin'
  })
    .then((response) => {
      if (response && response.ok) {
        const put = cache.put(key, response.clone()).catch(() => {});
        if (event) event.waitUntil(put);
      }
      return response;
    })
    .catch(() => null);
  if (isReel) {
    /* Reel: network-first (il cron aggiorna json/cover), cache solo
       fallback se la rete è lenta o assente. Senza cache si aspetta
       la rete: niente errore artificiale. */
    const fresh = await Promise.race([
      network,
      new Promise((resolve) => setTimeout(() => resolve(null), 2500))
    ]);
    if (fresh && fresh.ok) return fresh;
    if (cached) { if (event) event.waitUntil(network); return cached; }
    const late = fresh || await network;
    return late || Response.error();
  }
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  return response || Response.error();
}

const PUBLIC_IMAGE_HOSTS = new Set([
  'assets.tcgdex.net',
  'tcgplayer-cdn.tcgplayer.com',
  'images.pokemontcg.io'
]);
const PUBLIC_API_HOSTS = new Set(['api.tcgdex.net', 'api.carddex.dev']);

async function trimRuntimeCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  await Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)));
}

/* Immagini pubbliche: cache-first (URL quasi immutabili), niente
 * riscaricamento a ogni apertura. Limite numerico anti-crescita. */
async function handlePublicImage(request, event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request, { ignoreSearch: false });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    event.waitUntil(cache.put(request, response.clone())
      .then(() => trimRuntimeCache(cache, 180)).catch(() => {}));
  }
  return response;
}

/* Catalogo/prezzi pubblici: rete prima (dati freschi), cache solo se
 * la rete è lenta/offline. Mai usato per account o dati personali. */
function shouldCachePublicApi(url) {
  /* Mai cacheare ricerche libere: i termini resterebbero nelle chiavi
   * Cache Storage sul dispositivo. Solo catalogo/set/serie/prezzi. */
  if (url.searchParams.has('name') || url.searchParams.has('q')) return false;
  if (url.hostname === 'api.tcgdex.net') {
    return /^\/v2\/(?:it|en|ja|zh-tw|zh-cn)\/(?:sets|series)(?:\/|$)/.test(url.pathname) ||
      /^\/v2\/(?:it|en|ja|zh-tw|zh-cn)\/cards\/[^/]+$/.test(url.pathname);
  }
  if (url.hostname === 'api.carddex.dev') {
    return /^\/v1\/sealed(?:\/[^/]+(?:\/prices)?)?$/.test(url.pathname) &&
      !url.searchParams.has('search');
  }
  return false;
}

function apiCacheKey(request) {
  const url = new URL(request.url);
  const params = [...url.searchParams.entries()]
    .filter(([k]) => !/^(?:v|t|_|utm_.*|cache|ts)$/i.test(k))
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  url.search = '';
  params.forEach(([k, v]) => url.searchParams.append(k, v));
  return url.href;
}

async function cachedApiResponse(cache, request) {
  const cached = await cache.match(apiCacheKey(request));
  if (!cached) return null;
  const at = Number(cached.headers.get('x-daquidex-cached-at') || 0);
  if (!at || Date.now() - at > 7 * 24 * 3600 * 1000) {
    await cache.delete(apiCacheKey(request)).catch(() => {});
    return null;
  }
  return cached;
}

async function handlePublicApi(request, event) {
  const cache = await caches.open(API_CACHE);
  const network = fetch(request).then(async (response) => {
    if (response && response.ok) {
      const headers = new Headers(response.headers);
      headers.delete('content-encoding');headers.delete('content-length');
      headers.set('x-daquidex-cached-at', String(Date.now()));
      const copy = new Response(await response.clone().arrayBuffer(), {
        status: response.status,
        statusText: response.statusText,
        headers
      });
      await cache.put(apiCacheKey(request), copy).catch(() => {});
      if (++runtimePuts % 20 === 0 && event) {
        event.waitUntil(trimRuntimeCache(cache, 160).catch(() => {}));
      }
    }
    return response;
  });
  const response = await Promise.race([
    network.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), 2500))
  ]);
  if (response && response.ok) return response;
  const cached = await cachedApiResponse(cache, request);
  if (cached) { event.waitUntil(network.catch(() => {})); return cached; }
  if (response) return response;
  /* Rete lenta e nessuna cache: aspetta la risposta vera invece di
     inventare un errore di timeout. */
  const late = await network;
  return late;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;

  /* Solo GET: POST/PUT/DELETE (Supabase, sync, auth) mai intercettati. */
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  /* Cross-origin: solo immagini/catalogo pubblici noti. Supabase, CDN JS,
   * mappe/posizione e tutto il resto passano diretti, senza cache. */
  if (url.origin !== self.location.origin) {
    if (PUBLIC_IMAGE_HOSTS.has(url.hostname) &&
        (request.destination === 'image' || /\.(?:webp|png|jpe?g|gif)$/i.test(url.pathname))) {
      event.respondWith(handlePublicImage(request, event));
    } else if (PUBLIC_API_HOSTS.has(url.hostname) && shouldCachePublicApi(url)) {
      event.respondWith(handlePublicApi(request, event));
    }
    return;
  }

  /* Navigazioni verso l'app (root o index.html dello scope). */
  if (request.mode === 'navigate') {
    const scopePath = new URL(self.registration.scope).pathname;
    if (url.pathname === scopePath || url.pathname === scopePath + 'index.html') {
      event.respondWith(handleNavigation(request, event));
    }
    return;
  }

  /* Solo i file noti dell'app shell; il resto non viene toccato. */
  const cleanUrl = url.origin + url.pathname;
  if (SHELL_URLS.has(cleanUrl) && cleanUrl !== INDEX_URL &&
      !cleanUrl.endsWith('/')) {
    event.respondWith(handleShellAsset(request, event));
  }
});

/* Avvisi locali: click notifica e controllo periodico Android (best-effort). */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clientsList) { if ('focus' in client) return client.focus(); }
    return self.clients.openWindow('./index.html');
  })());
});
self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'daquidex-daily-check') return;
  event.waitUntil((async () => {
    try {
      const res = await fetch('https://api.tcgdex.net/v2/it/sets');
      if (!res.ok) return;
      const sets = await res.json();
      const ids = (sets || []).map((s) => String(s.id));
      const cache = await caches.open('daquidex-notif-state');
      const prevRes = await cache.match('known-sets');
      const prev = prevRes ? await prevRes.json() : null;
      await cache.put('known-sets', new Response(JSON.stringify(ids), { headers: { 'Content-Type': 'application/json' } }));
      const notifyRes=await cache.match('notify-new-sets');const notifyOn=!notifyRes||(await notifyRes.json().catch(()=>true))!==false;
      if (prev&&prev.length&&notifyOn) {
        const fresh = ids.filter((id) => !prev.includes(id));
        if (fresh.length && self.registration.showNotification) {
          await self.registration.showNotification('🗂️ Novità in DaQuiDex', {
            body: fresh.length + ' nuovi set Pokémon da vedere.',
            tag: 'daquidex-new-sets', icon: 'icons/icon-192.png'
          });
        }
      }
    } catch (e) { /* best-effort: nessun errore all'utente */ }
  })());
});
