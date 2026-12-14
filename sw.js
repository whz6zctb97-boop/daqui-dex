/* DaQuiDex — service worker (PWA)
 *
 * Strategia prudente:
 * - App shell (index, manifest, icone) in cache: l'app si apre anche offline.
 * - Navigazioni (index.html) NETWORK-FIRST: online si riceve sempre la
 *   versione più recente pubblicata su GitHub Pages; la copia in cache è
 *   solo il fallback offline. Gli aggiornamenti non restano "bloccati".
 * - Icone/manifest: stale-while-revalidate (veloci, si aggiornano da soli).
 * - TUTTO il resto NON viene intercettato né messo in cache: richieste a
 *   Supabase (account, collezione cloud, token), TCGdex/Cardmarket (prezzi,
 *   catalogo, immagini carte), CDN e qualsiasi altra origine vanno dirette
 *   alla rete come prima. Nessun dato personale o sensibile finisce in cache.
 * - Solo richieste GET same-origin dell'app shell vengono gestite.
 *
 * A ogni nuova versione dell'app aggiornare SW_VERSION insieme alla
 * versione in index.html (meta daquidex-version / APP_VERSION): cambia il
 * nome della cache e le copie vecchie vengono eliminate in attivazione.
 */
'use strict';

const SW_VERSION = '2026.12.14.30';
const CACHE_NAME = 'daquidex-shell-' + SW_VERSION;

/* Percorsi relativi allo scope: funzionano sia in locale sia nel
 * sottopercorso di GitHub Pages (es. /daqui-dex/). */
const INDEX_URL = new URL('./index.html', self.registration.scope).href;
const APP_SHELL = [
  './index.html',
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
      await Promise.allSettled(
        APP_SHELL.filter((path) => path !== './index.html')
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
          .filter((name) => name.startsWith('daquidex-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

/* Permette alla pagina di chiedere l'attivazione immediata in futuro,
 * senza ricariche automatiche imposte dal service worker. */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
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
        const cache = await caches.open(CACHE_NAME);
        await cache.put(INDEX_URL, late.clone());
      }
    }).catch(() => {}));
    const response = await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500))
    ]);
    if (response && response.ok) return response;
    const cached = await caches.match(INDEX_URL, { ignoreSearch: true });
    return cached || response;
  } catch (error) {
    const cached = await caches.match(INDEX_URL, { ignoreSearch: true });
    return cached || offlineFallback();
  }
}

/* Icone e manifest: risposta immediata dalla cache, aggiornamento dietro. */
async function handleShellAsset(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request.url, {
    cache: 'no-cache',
    credentials: 'same-origin'
  })
    .then((response) => {
      if (response && response.ok) {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  return response || Response.error();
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

  /* Solo same-origin: Supabase, TCGdex, Cardmarket, CDN e immagini
   * esterne passano dirette alla rete, senza cache. */
  if (url.origin !== self.location.origin) return;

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
      if (prev) {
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
