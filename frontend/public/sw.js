/* Service worker do app: só para ele ABRIR sem sinal.

   - Página (navegação): rede primeiro. Com sinal, vem sempre a versão
     nova; sem sinal, a última que funcionou.
   - Arquivos do build (/assets/*, nome com hash): do cache primeiro. O
     hash muda a cada versão, então um arquivo nunca fica velho — só
     acumula, e por isso o cache guarda os 80 mais recentes. Resposta
     HTML nunca entra aqui: seria uma página no lugar de um script.
   - Todo o resto (Supabase, fontes, Asaas, ícones) passa direto. Dado do
     banco fica a cargo do app (cache das consultas e fila da chamada),
     não daqui: resposta de API guardada aqui viraria dado velho sem
     aviso. */
const VERSAO = 'v2';
const PAGINA = `pagina-${VERSAO}`;
const ARQUIVOS = `arquivos-${VERSAO}`;
const LIMITE_ARQUIVOS = 80;

const ehHtml = (resp) => (resp.headers.get('content-type') ?? '').includes('text/html');

/* Guarda os arquivos que a página pede e SÓ DEPOIS a página. Na ordem
   inversa, uma queda de sinal no meio deixava a página nova no cache sem
   os arquivos dela, e o app abria em branco no campo. Qualquer falha
   lança, e a página anterior continua valendo.

   Precisa ser feito aqui porque, na primeira visita, os arquivos são
   baixados antes de o service worker existir. */
async function guardarVersaoAtual(resp) {
  resp = resp ?? (await fetch('/', { cache: 'no-store' }));
  if (!resp.ok || !ehHtml(resp)) throw new Error('página indisponível');
  const html = await resp.clone().text();
  const usados = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  // página sem nenhum arquivo do build não é o app
  if (!usados.length) throw new Error('página sem arquivos do build');

  const cache = await caches.open(ARQUIVOS);
  for (const u of usados) {
    if (await cache.match(u)) continue;
    const arquivo = await fetch(u);
    if (!arquivo.ok || ehHtml(arquivo)) throw new Error(`arquivo indisponível: ${u}`);
    await cache.put(u, arquivo);
  }
  await (await caches.open(PAGINA)).put('/', resp);
  await aparar(cache, usados);
}

/* Se a instalação falha, o service worker anterior (e o cache dele)
   continua no lugar, e o navegador tenta de novo na próxima visita. */
self.addEventListener('install', (e) => {
  e.waitUntil(guardarVersaoAtual().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== PAGINA && n !== ARQUIVOS).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

/* Apaga os mais antigos, nunca os que a página atual usa. */
async function aparar(cache, emUso = []) {
  const chaves = await cache.keys();
  const sobra = chaves.length - LIMITE_ARQUIVOS;
  if (sobra <= 0) return;
  const velhos = chaves.filter((k) => !emUso.includes(new URL(k.url).pathname));
  for (const k of velhos.slice(0, sobra)) await cache.delete(k);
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
          if (resp.ok && url.pathname === '/') {
            e.waitUntil(guardarVersaoAtual(resp.clone()).catch(() => {}));
          }
          return resp;
        })
        .catch(() => caches.match('/', { cacheName: PAGINA }).then((r) => r || Response.error()))
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.open(ARQUIVOS).then(async (cache) => {
        const guardado = await cache.match(req);
        if (guardado) return guardado;
        const resp = await fetch(req);
        if (resp.ok && !ehHtml(resp)) {
          await cache.put(req, resp.clone());
          aparar(cache);
        }
        return resp;
      })
    );
  }
});
