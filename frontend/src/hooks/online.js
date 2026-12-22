import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSessao } from '../estado/Sessao.jsx';
import { useToast } from '../ui.jsx';
import * as apiChamada from '../api/chamada.js';
import { lerFila, sincronizarFila } from '../lib/offline.js';
import { dataCurta } from '../lib/format.js';

/* navigator.onLine diz se o aparelho está numa rede, não se a rede chega
   à internet (Wi-Fi do clube sem saída). Por isso ele só decide o aviso e
   o atalho de guardar direto; quem decide de verdade é a falha do pedido
   (ehFalhaDeRede), e a fila trata as duas do mesmo jeito. */
function assinar(funcao) {
  window.addEventListener('online', funcao);
  window.addEventListener('offline', funcao);
  return () => {
    window.removeEventListener('online', funcao);
    window.removeEventListener('offline', funcao);
  };
}

export function useOnline() {
  return useSyncExternalStore(assinar, () => navigator.onLine, () => true);
}

/* Sobe a fila de chamadas guardadas sem sinal: ao abrir o app, quando a
   internet volta e, enquanto houver fila, a cada 30 segundos (o evento
   'online' não dispara quando o Wi-Fi já estava ligado e só a saída
   voltou). Montado uma vez, no Shell. */
export function useSincronizarChamadas() {
  const online = useOnline();
  const { sessao } = useSessao();
  const cliente = useQueryClient();
  const toast = useToast();
  const rodando = useRef(false);
  const perfilId = sessao?.user?.id;

  useEffect(() => {
    if (!online || !perfilId) return;

    const rodar = async () => {
      if (rodando.current || !lerFila().some((i) => i.perfilId === perfilId)) return;
      rodando.current = true;
      try {
        const enviados = await sincronizarFila({
          perfilId,
          salvar: apiChamada.salvar,
          aoEnviar: (i) => toast(`Chamada do ${i.turma} de ${dataCurta(i.data)} enviada`),
          aoRecusar: (i, e) =>
            toast(`Chamada do ${i.turma} de ${dataCurta(i.data)} não subiu: ${e.message} Abra a chamada para corrigir.`),
        });
        if (enviados.length) {
          cliente.invalidateQueries({
            predicate: (q) => ['agenda', 'chamada', 'treinos-turma', 'painel'].includes(q.queryKey[0]),
          });
        }
      } finally {
        rodando.current = false;
      }
    };

    rodar();
    const relogio = setInterval(rodar, 30_000);
    return () => clearInterval(relogio);
  }, [online, perfilId, cliente, toast]);
}
