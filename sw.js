/* DaQuiDex — service worker (PWA)
 *
 * Strategia prudente:
 * - App shell (index, manifest, icone) in cache: l'app si apre anche offline.
 * - Navigazioni (index.html) CACHE-FIRST con rivalidazione in
 *   background: apertura immediata, nuova versione dal banner o alla
 *   riapertura, copia in cache come fallback offline.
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

const SW_VERSION = '2026.12.25.137';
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
     * La navigazione è cache-first con rivalidazione in background: la nuova versione arriva dal banner o alla riapertura. */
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

/* Navigazione: cache immediata (velocità) + aggiornamento in background;
 * la nuova versione arriva alla riapertura o dal banner aggiornamento. */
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
    const _shellCache = await caches.open(CACHE_NAME);
    const cachedFirst = await _shellCache.match(INDEX_URL, { ignoreSearch: true });
    if (cachedFirst) return cachedFirst;
    const response = await Promise.race([
      network,
      new Promise((resolve) => setTimeout(() => resolve(null), 1200))
    ]);
    if (response && response.ok) return response;
    const cached = await (await caches.open(CACHE_NAME)).match(INDEX_URL, { ignoreSearch: true });
    if (cached) return cached;
    if (response) return response;
    /* Rete lenta e nessuna cache: aspetta la rete vera, niente
       pagina offline artificiale mentre sta ancora arrivando. */
    const late = await network;
    return late && late.ok ? late : (late || offlineFallback());
  } catch (error) {
    const cached = await (await caches.open(CACHE_NAME)).match(INDEX_URL, { ignoreSearch: true });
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
  const isReel = /\/latest-reel(?:-cover)?\.(?:json|jpg)$/.test(keyUrl.pathname);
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
    /* Reel: rete prima con timeout breve, così un nuovo Reel non resta
       nascosto dalla cache; fallback alla copia salvata se offline/lento. */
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
  'images.pokemontcg.io',
  /* Immagini pubbliche delle prossime uscite: solo host scelti nel
     calendario curato, cache limitata e senza dati personali. */
  'www.pokemon.com',
  'cdn.shopify.com',
  'www.gamelife.it',
  'ebicollectibles.com',
  'cdn.prod.website-files.com',
  'www.pokecado.ch',
  'boosterboyz.com',
  'tcgeurope.it',
  'collectorsedge.co.uk',
  'df91xcjifaff3.cloudfront.net',
  'www.miniaturemarket.com',
  'amazingtoys.cstatic.io',
  'www.kantopost.com',
  'billsarchive.com'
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
    handlePublicImage._puts = (handlePublicImage._puts || 0) + 1;
    const shouldTrim = handlePublicImage._puts % 20 === 0;
    event.waitUntil(cache.put(request, response.clone())
      .then(() => shouldTrim ? trimRuntimeCache(cache, 180) : null).catch(() => {}));
  }
  return response;
}

/* Catalogo/prezzi pubblici: rete prima (dati freschi), cache solo se
 * la rete è lenta/offline. Mai usato per account o dati personali. */
function shouldCachePublicApi(url) {
  /* Mai cacheare ricerche libere: i termini resterebbero nelle chiavi
   * Cache Storage sul dispositivo. Solo catalogo/set/serie/prezzi. */
  if ([...url.searchParams.keys()].some((k) => !/^(?:page|pageSize|include|days)$/i.test(k))) return false;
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
  const network = fetch(request).then((response) => {
    if (response && response.ok && event) {
      const clone = response.clone();
      event.waitUntil((async () => {
        const headers = new Headers(clone.headers);
        headers.delete('content-encoding');headers.delete('content-length');
        headers.set('x-daquidex-cached-at', String(Date.now()));
        const copy = new Response(await clone.arrayBuffer(), {
          status: clone.status, statusText: clone.statusText, headers
        });
        await cache.put(apiCacheKey(request), copy).catch(() => {});
        if (++runtimePuts % 20 === 0) await trimRuntimeCache(cache, 160).catch(() => {});
      })().catch(() => {}));
    }
    return response;
  });
  const response = await Promise.race([
    network.catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), 6000))
  ]);
  if (response) return response; /* anche 404/500: mai mascherati da cache vecchia */
  const cached = await cachedApiResponse(cache, request);
  if (cached) { event.waitUntil(network.catch(() => {})); return cached; }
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
      const cache = await caches.open('daquidex-notif-state');
      const notifyRes = await cache.match('notify-new-sets');
      const notifyOn = !notifyRes || (await notifyRes.json().catch(() => true)) !== false;
      /* Le fiere salvate avvisano anche se gli avvisi novità sono spenti. */
      if (notifyOn) {

      /* Nuovi set in tutti i cataloghi IT/EN/JP/ZH. La prima lettura registra
         soltanto lo stato iniziale, senza avvisi a raffica. */
      const langs = ['it', 'en', 'ja', 'zh-tw', 'zh-cn'];
      const results = await Promise.all(langs.map(async (lang) => {
        try {
          const res = await fetch('https://api.tcgdex.net/v2/' + lang + '/sets');
          if (!res.ok) return null;
          const sets = await res.json();
          return Array.isArray(sets) ? sets.map((set) => lang + ':' + String(set.id)) : null;
        } catch (e) { return null; }
      }));
      if (results.every(Boolean)) {
        const ids = results.flat();
        const prevRes = await cache.match('known-sets-all');
        const prev = prevRes ? await prevRes.json().catch(() => null) : null;
        await cache.put('known-sets-all', new Response(JSON.stringify(ids), { headers: { 'Content-Type': 'application/json' } }));
        if (Array.isArray(prev) && prev.length) {
          const prevSet = new Set(prev);
          const fresh = ids.filter((id) => !prevSet.has(id));
          if (fresh.length && self.registration.showNotification) {
            await self.registration.showNotification('🗂️ Novità in DaQuiDex', {
              body: fresh.length + (fresh.length === 1 ? ' nuovo set Pokémon da vedere.' : ' nuovi set Pokémon da vedere.'),
              tag: 'daquidex-new-sets', icon: 'icons/icon-192.png'
            });
          }
        }
      }

      /* Date del calendario curato: avviso locale a 7, 1 e 0 giorni.
         Questa lista minima va tenuta allineata a RELEASE_CALENDAR in index.html. */
      const calendar = [{"id":"valentines-box-2027","name":"Valentine's Box","date":"2027-01-15","confidence":"official"},{"id":"collezione-san-valentino-it-2027","name":"Collezione San Valentino con buste Colleziona e condividi","date":"2027-01-15","confidence":"reported"},{"id":"zh-cn-chaoqun-huakong-2027","name":"超群划空","date":"2027-01-15","confidence":"official"},{"id":"zh-cn-juesheng-paidang-2027","name":"决胜拍档 · confezioni regalo","date":"2027-01-15","confidence":"reported"},{"id":"colpi-danzanti-prerelease-2027","name":"Tornei prerelease · Megaevoluzione - Colpi Danzanti","date":"2027-01-23","confidence":"official"},{"id":"pokemon-day-2027-collection","name":"Pokémon Day 2027 Collection","date":"2027-01-29","confidence":"reported"},{"id":"wonderful-waters-mini-tins-2027","name":"Mini Tin Splendide Acque / Wonderful Waters Mini Tins","date":"2027-01-29","confidence":"reported"},{"id":"colpi-danzanti-live-2027","name":"Megaevoluzione - Colpi Danzanti su GCC Pokémon Live","date":"2027-02-04","confidence":"official"},{"id":"colpi-danzanti-it-2027","name":"Megaevoluzione - Colpi Danzanti","date":"2027-02-06","confidence":"official"},{"id":"flowing-fists-en-2027","name":"Mega Evolution—Flowing Fists","date":"2027-02-06","confidence":"official"},{"id":"mega-rayquaza-premium-tournament-2027","name":"Mega Rayquaza ex Premium Tournament Collection","date":"2027-02-12","confidence":"official"},{"id":"collezione-torneo-premium-mega-rayquaza-it-2027","name":"Collezione torneo premium Mega Rayquaza-ex","date":"2027-02-13","confidence":"reported"},{"id":"heroic-charge-tins-2027","name":"Heroic Charge Tins","date":"2027-02-12","confidence":"reported"},{"id":"carica-eroica-it-2027","name":"Scatola da collezione Carica Eroica","date":"2027-02-13","confidence":"reported"},{"id":"mega-x-mega-parade-jp-2027","name":"MEGA×MEGAパレード / MEGA x MEGA Parade","date":"2027-02-19","confidence":"rumor"},{"id":"mega-attack-special-set-jp-2027","name":"メガアタックスペシャルセット / MEGA Attack Special Set","date":"2027-03-19","confidence":"rumor"},{"id":"magma-heartbeat-jp-2027","name":"マグマの鼓動 / Magma Heartbeat","date":"2027-05-21","confidence":"rumor"},{"id":"lightning-impact-jp-2027","name":"イナズマの衝撃 / Lightning Impact","date":"2027-05-21","confidence":"rumor"},{"id":"aurora-ripples-jp-2027","name":"オーロラの波紋 / Aurora Ripples","date":"2027-05-21","confidence":"rumor"},{"id":"battle-start-decks-jp-2027","name":"Battle Start Decks Pokémon ex★","date":"2027-05-21","confidence":"rumor"}];
      const notifiedRes = await cache.match('calendar-notified');
      const notified = new Set(notifiedRes ? await notifiedRes.json().catch(() => []) : []);
      const now = new Date();
      const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
      let changed = false;
      for (const item of calendar) {
        const days = Math.round((Date.parse(item.date + 'T00:00:00Z') - todayUtc) / 86400000);
        if (![7, 1, 0].includes(days)) continue;
        const key = item.id + ':' + days;
        if (notified.has(key)) continue;
        notified.add(key); changed = true;
        if (self.registration.showNotification) {
          await self.registration.showNotification('🗓️ Prossima uscita Pokémon', {
            body: (days === 0 ? 'Esce oggi' : days === 1 ? 'Esce domani' : 'Esce tra 7 giorni') + ': ' + item.name + ' · ' + (item.confidence === 'official' ? 'confermata' : 'da confermare'),
            tag: 'daquidex-calendar-' + key, icon: 'icons/icon-192.png'
          });
        }
      }
      if (changed) {
        await cache.put('calendar-notified', new Response(JSON.stringify([...notified].slice(-200)), { headers: { 'Content-Type': 'application/json' } }));
      }
      }

      /* Fiere in Italia salvate dall'utente: la pagina sincronizza in
         Cache Storage solo id, nome, date e città. Avvisi locali a
         30, 7, 1 e 0 giorni; nessuna posizione e nessun dato personale. */
      const fairsRes = await cache.match('fairs-saved');
      const savedFairs = fairsRes ? await fairsRes.json().catch(() => []) : [];
      if (Array.isArray(savedFairs) && savedFairs.length) {
        const fairNotifiedRes = await cache.match('fairs-notified');
        const fairNotified = new Set(fairNotifiedRes ? await fairNotifiedRes.json().catch(() => []) : []);
        let fairChanged = false;
        const fairNow = new Date();
        const fairTodayUtc = Date.UTC(fairNow.getFullYear(), fairNow.getMonth(), fairNow.getDate());
        for (const fair of savedFairs.slice(0, 100)) {
          if (!fair || !fair.id || !fair.start) continue;
          const days = Math.round((Date.parse(fair.start + 'T00:00:00Z') - fairTodayUtc) / 86400000);
          if (![30, 7, 1, 0].includes(days)) continue;
          const key = fair.id + ':' + fair.start + ':' + days;
          if (fairNotified.has(key)) continue;
          fairNotified.add(key); fairChanged = true;
          if (self.registration.showNotification) {
            await self.registration.showNotification('🎪 Fiera salvata', {
              body: (days === 0 ? 'Inizia oggi' : days === 1 ? 'Inizia domani' : 'Inizia tra ' + days + ' giorni') + ': ' + fair.name + (fair.city ? ' · ' + fair.city : ''),
              tag: 'daquidex-fair-' + key, icon: 'icons/icon-192.png'
            });
          }
        }
        if (fairChanged) {
          await cache.put('fairs-notified', new Response(JSON.stringify([...fairNotified].slice(-200)), { headers: { 'Content-Type': 'application/json' } }));
        }
      }
      /* Prezzi giornalieri: pre-scarico best-effort (Android/Chrome decide
         quando; NON è un'esecuzione garantita alle 06:00). La pagina
         sincronizza in Cache Storage solo lingua+id carta e id sigillati,
         nessun dato personale. I valori grezzi restano in cache locale e
         DaQuiDex li applica con il riferimento prudente all'apertura;
         il service worker non può scrivere nel localStorage dell'app. */
      try {
        const watchRes = await cache.match('price-watchlist');
        const watch = watchRes ? await watchRes.json().catch(() => null) : null;
        if (watch && ((watch.cards || []).length || (watch.sealed || []).length)) {
          const cards = {}, sealed = {};
          const queue = (watch.cards || []).slice(0, 600);
          let idx = 0;
          const worker = async () => {
            while (idx < queue.length) {
              const item = queue[idx++];
              try {
                const res = await fetch('https://api.tcgdex.net/v2/' + encodeURIComponent(item.lang || 'it') + '/cards/' + encodeURIComponent(item.id));
                if (!res.ok) continue;
                const d = await res.json();
                if (d && d.pricing) cards[(item.lang || 'it') + '::' + item.id] = {
                  id: d.id, pricing: d.pricing, variants: d.variants || null,
                  variants_detailed: Array.isArray(d.variants_detailed) ? d.variants_detailed : []
                };
              } catch (e) { /* singola carta saltata */ }
            }
          };
          await Promise.all([worker(), worker(), worker(), worker()]);
          const sQueue = (watch.sealed || []).slice(0, 300);
          let sIdx = 0;
          const sWorker = async () => {
            while (sIdx < sQueue.length) {
              const id = sQueue[sIdx++];
              try {
                const res = await fetch('https://api.carddex.dev/v1/sealed/' + encodeURIComponent(id));
                if (!res.ok) continue;
                const d = await res.json();
                if (d && d.data && d.data.latest_price) sealed[id] = d.data.latest_price;
              } catch (e) { /* singolo sigillato saltato */ }
            }
          };
          await Promise.all([sWorker(), sWorker(), sWorker(), sWorker()]);
          if (Object.keys(cards).length || Object.keys(sealed).length) {
            await cache.put('price-prefetch', new Response(
              JSON.stringify({ at: Date.now(), cards, sealed }),
              { headers: { 'Content-Type': 'application/json' } }));
          }
        }
      } catch (e) { /* best-effort */ }
    } catch (e) { /* best-effort: nessun errore all'utente */ }
  })());
});
