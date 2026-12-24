import { QueryClient, onlineManager } from '@tanstack/react-query';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';

/* Cache das consultas guardado no aparelho, para a chamada abrir no campo
   sem sinal. Só o que a chamada precisa: agenda, a chamada de cada
   treino (elenco e marcas) e o histórico da turma. Financeiro, leads e
   o resto ficam de fora — não ajudam a marcar presença e não precisam
   morar no celular. Sai tudo no logout (limparCacheLocal). */
export const GUARDAR_NO_APARELHO = new Set(['agenda', 'chamada', 'treinos-turma', 'turmas']);

const SETE_DIAS = 7 * 864e5;

/* O react-query 5 começa achando que há internet e só muda no evento
   'offline' — que não dispara quando o app já ABRE sem sinal. Aí cada
   consulta tentava a rede e ficava esperando o Supabase desistir de
   renovar o token. Começar com o estado real faz as consultas pausarem
   e o app usar o que está guardado. */
if (typeof navigator !== 'undefined') onlineManager.setOnline(navigator.onLine);

export const clienteConsultas = new QueryClient({
  defaultOptions: {
    queries: {
      // o professor abre e fecha o app o tempo todo no celular; meio
      // minuto de cache evita recarregar tudo a cada troca de aba
      staleTime: 30_000,
      // consulta que sai da memória antes disso não chega ao aparelho
      gcTime: SETE_DIAS,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const persistidor =
  typeof window !== 'undefined' && window.localStorage
    ? createSyncStoragePersister({ storage: window.localStorage, key: 'consultas:cache' })
    : undefined;

export const opcoesDePersistencia = {
  persister: persistidor,
  maxAge: SETE_DIAS,
  // muda quando o formato dos dados mudar, para não abrir cache velho
  buster: 'v1',
  dehydrateOptions: {
    /* Pelo dado, não pelo status: um refetch que falha deixa a consulta
       em 'error' com o dado bom, e ele não pode sumir do aparelho. */
    shouldDehydrateQuery: (q) =>
      q.state.data !== undefined && GUARDAR_NO_APARELHO.has(q.queryKey[0]),
  },
};

export function limparCacheLocal() {
  clienteConsultas.clear();
  try {
    persistidor?.removeClient();
  } catch { /* nada a fazer */ }
}
