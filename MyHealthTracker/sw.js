// Offline shell. Pages come from the network first, so a new deploy is
// used at once. Hashed files are served from the cache and updated in the
// background. Raise VERSION to drop old caches.
const VERSION = 'v17';
const TIMEOUT = 4000;
const CACHE = 'my-health-tracker-' + VERSION;
const SHELL = new URL('./', self.location.href).href;

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

/**
 * Save index.html and every local file it names. One visit is then enough
 * for the app to open with no network, even though this worker only takes
 * control after the page has loaded its files.
 */
async function precache() {
  try {
    const cache = await caches.open(CACHE);
    const response = await fetch(SHELL, { cache: 'reload' });
    if (!response.ok) return;
    const text = await response.clone().text();
    await put(cache, SHELL, response);

    const urls = new Set();
    const pattern = /(?:src|href)="([^"]+)"/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const url = match[1];
      if (!url || url.startsWith('data:') || url.startsWith('http')) continue;
      urls.add(new URL(url, SHELL).href);
    }

    await Promise.all(
      [...urls].map(async (url) => {
        try {
          const file = await fetch(url, { cache: 'reload' });
          await put(cache, url, file);
        } catch {
          // Skip a file that did not load. The next visit tries again.
        }
      })
    );
  } catch {
    // No network at install time. The next visit caches the files.
  }
}

/**
 * Save a response without its Vary header. Some servers vary on headers
 * that a script request sends and a page request does not, and that makes
 * the saved file impossible to find later.
 */
async function put(cache, request, response) {
  if (!response.ok) return;
  const headers = new Headers(response.headers);
  headers.delete('vary');
  try {
    const body = await response.clone().blob();
    await cache.put(
      request,
      new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    );
  } catch {
    // For example an opaque response. Save it unchanged.
    try {
      await cache.put(request, response.clone());
    } catch {
      // Nothing more to do.
    }
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(request.mode === 'navigate' ? page(request) : asset(request));
});

async function page(request) {
  const cache = await caches.open(CACHE);
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT));
  try {
    const response = await Promise.race([fetch(request), timeout]);
    if (response.ok) await put(cache, request, response);
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match(SHELL)) || Response.error();
  }
}

async function asset(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const fresh = fetch(request)
    .then(async (response) => {
      await put(cache, request, response);
      return response;
    })
    .catch(() => cached || Response.error());
  return cached || fresh;
}
