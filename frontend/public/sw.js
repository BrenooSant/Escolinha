/* Service worker do app: só para ele ABRIR sem sinal.

   - Página (navegação): rede primeiro. Com sinal, vem sempre a versão
     nova; sem sinal, a última que funcionou.
   - Arquivos do build (/assets/*, nome com hash): do cache primeiro. O
     hash muda a cada versão, então um arquivo nunca fica velho — só
     acumula, e por isso o cache guarda os 80 mais recentes.
   - Todo o resto (Supabase, fontes, Asaas) passa direto. Dado do banco
     fica a cargo do app (cache das consultas e fila da chamada), não
     daqui: resposta de API guardada aqui viraria dado velho sem aviso. */
const VERSAO = 'v1';
const PAGINA = `pagina-${VERSAO}`;
const ARQUIVOS = `arquivos-${VERSAO}`;
const LIMITE_ARQUIVOS = 80;

/* Guarda a página e os arquivos que ela pede. Sem isto, a primeira
   visita só deixava a página no cache: os arquivos já tinham sido
   baixados antes de o service worker existir, e o app abria em branco
   no campo. */
async function guardarVersaoAtual(resp) {
  resp = resp ?? (await fetch('/', { cache: 'no-store' }));
  if (!resp.ok) return;
  const html = await resp.clone().text();
  await (await caches.open(PAGINA)).put('/', resp);
  const usados = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  const cache = await caches.open(ARQUIVOS);
  const faltam = [];
  for (const u of usados) if (!(await cache.match(u))) faltam.push(u);
  if (faltam.length) await cache.addAll(faltam);
  await aparar(cache);
}

self.addEventListener('install', (e) => {
  e.waitUntil(guardarVersaoAtual().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== PAGINA && n !== ARQUIVOS).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

async function aparar(cache) {
  const chaves = await cache.keys();
  for (const k of chaves.slice(0, Math.max(0, chaves.length - LIMITE_ARQUIVOS))) await cache.delete(k);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((resp) => {
          // versão nova publicada: guarda a página e os arquivos dela
          if (resp.ok) e.waitUntil(guardarVersaoAtual(resp.clone()).catch(() => {}));
          return resp;
        })
        .catch(() => caches.match('/', { cacheName: PAGINA }).then((r) => r || Response.error()))
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || /\.(png|svg|ico|webmanifest)$/.test(url.pathname)) {
    e.respondWith(
      caches.open(ARQUIVOS).then(async (cache) => {
        const guardado = await cache.match(req);
        if (guardado) return guardado;
        const resp = await fetch(req);
        if (resp.ok) {
          await cache.put(req, resp.clone());
          aparar(cache);
        }
        return resp;
      })
    );
  }
});
