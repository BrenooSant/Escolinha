import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { configurado } from '../lib/supabase.js';
import * as apiAuth from '../api/auth.js';
import { minhasEscolinhas } from '../api/escolinha.js';
import { contextoGuardado, ehFalhaDeRede, esquecerContexto, guardarContexto } from '../lib/offline.js';
import { limparCacheLocal } from '../lib/cacheLocal.js';

const Ctx = createContext(null);
export const useSessao = () => useContext(Ctx);

const CHAVE_ESCOLINHA = 'escolinha:ativa';

export function ProvedorSessao({ children }) {
  const [carregando, setCarregando] = useState(true);
  const [sessao, setSessao] = useState(null);
  const [perfil, setPerfil] = useState(null);
  const [escolinhas, setEscolinhas] = useState([]);
  const [escolinhaId, setEscolinhaId] = useState(() => localStorage.getItem(CHAVE_ESCOLINHA));

  /* Duas cargas podem correr ao mesmo tempo. No cadastro é o que acontece
     sempre: o signUp dispara o onAuthStateChange, que começa a ler as
     escolinhas ANTES de `criar_escolinha` rodar e enxerga lista vazia; o
     Login pede outra carga logo depois, já com a escolinha criada. Sem
     ordenar as respostas, a primeira pode chegar por último e sobrescrever
     a segunda — e o professor cai em "crie a sua escolinha" com a
     escolinha dele já existindo no banco. */
  const carga = useRef(0);
  const [semSinal, setSemSinal] = useState(false);

  /* Enquanto o contexto não chegou, lista vazia não quer dizer "conta sem
     escolinha": sem estes dois, o app piscava "crie a sua escolinha" no
     login e ficava nela quando a consulta falhava. Releitura em segundo
     plano (token renovado, aba que volta) não mexe neles, para não
     desmontar a tela que a pessoa está preenchendo. */
  const [carregandoContexto, setCarregandoContexto] = useState(false);
  const [erroContexto, setErroContexto] = useState(null);
  const carregado = useRef(false);
  const temEscolinha = useRef(false);
  // cadastro em andamento: a conta já existe, a escolinha ainda não
  const [cadastrando, setCadastrando] = useState(false);

  const aplicar = useCallback((p, lista) => {
    carregado.current = true;
    temEscolinha.current = lista.length > 0;
    setErroContexto(null);
    setCarregandoContexto(false);
    setPerfil(p);
    setEscolinhas(lista);

    // se a escolinha guardada sumiu (saiu da equipe, por exemplo), cai na primeira
    setEscolinhaId((atual) => {
      const valida = lista.some((e) => e.id === atual);
      const proxima = valida ? atual : (lista[0]?.id ?? null);
      if (proxima) localStorage.setItem(CHAVE_ESCOLINHA, proxima);
      else localStorage.removeItem(CHAVE_ESCOLINHA);
      return proxima;
    });
  }, []);

  /* Sem sinal, vale o que foi carregado na última vez com sinal, desde
     que seja da mesma pessoa. Sem isto o app abria no campo com lista
     de escolinhas vazia — e mandava o professor criar uma. */
  const carregarContexto = useCallback(async (s, { pedido = false } = {}) => {
    const minha = ++carga.current;
    const primeira = !carregado.current;
    if (primeira) {
      setErroContexto(null);
      setCarregandoContexto(true);
    }
    /* Sem rede nenhuma, nem tenta: cada pedido esperaria o Supabase
       desistir de renovar o token. Vai direto ao que ficou guardado. */
    const guardadoJa = !navigator.onLine && s?.user ? contextoGuardado(s.user.id) : null;
    if (guardadoJa) {
      setSemSinal(true);
      aplicar(guardadoJa.perfil, guardadoJa.escolinhas);
      return;
    }
    try {
      const [p, lista] = await Promise.all([apiAuth.meuPerfil(), minhasEscolinhas()]);
      if (minha !== carga.current) return; // chegou atrasada: já há resposta mais nova
      // perfil nulo com lista vazia é o getUser sem rede, não conta nova
      if (!p && s?.user && !navigator.onLine) throw new Error('Failed to fetch');
      setSemSinal(false);
      if (p?.id) guardarContexto(p.id, p, lista);
      aplicar(p, lista);
    } catch (e) {
      if (minha !== carga.current) return;
      const guardado = s?.user && ehFalhaDeRede(e) ? contextoGuardado(s.user.id) : null;
      if (!guardado) {
        setCarregandoContexto(false);
        if ((primeira || pedido) && !temEscolinha.current) setErroContexto(e);
        throw e;
      }
      setSemSinal(true);
      aplicar(guardado.perfil, guardado.escolinhas);
    }
  }, [aplicar]);

  /* Sinal de volta: recarrega o contexto de verdade. */
  useEffect(() => {
    if (!semSinal) return;
    const voltou = () => carregarContexto(sessao).catch(() => {});
    window.addEventListener('online', voltou);
    return () => window.removeEventListener('online', voltou);
  }, [semSinal, sessao, carregarContexto]);

  useEffect(() => {
    if (!configurado) {
      setCarregando(false);
      return;
    }

    let vivo = true;

    apiAuth.sessaoAtual().then(async (s) => {
      if (!vivo) return;
      setSessao(s);
      if (s) await carregarContexto(s).catch(() => {});
      if (vivo) setCarregando(false);
    });

    return apiAuth.aoMudarSessao(async (s, evento) => {
      if (!vivo) return;
      /* Sessão nula só é saída quando é SIGNED_OUT. Sem sinal e com o
         token vencido, o INITIAL_SESSION chega nulo — tratar como logout
         apagaria a chamada guardada e jogaria o professor no login no
         meio do campo. A sessão de partida é a de sessaoAtual(). */
      if (!s && evento !== 'SIGNED_OUT') {
        if (vivo) setCarregando(false);
        return;
      }
      setSessao(s);
      if (s) {
        await carregarContexto(s).catch(() => {});
      } else {
        carga.current++; // carga em voo não pode repovoar depois da saída
        carregado.current = false;
        temEscolinha.current = false;
        setCarregandoContexto(false);
        setErroContexto(null);
        setPerfil(null);
        setEscolinhas([]);
        setEscolinhaId(null);
        localStorage.removeItem(CHAVE_ESCOLINHA);
        // celular emprestado: o próximo a entrar não herda o que estava guardado
        esquecerContexto();
        limparCacheLocal();
      }
      if (vivo) setCarregando(false);
    });
  }, [carregarContexto]);

  const trocarEscolinha = useCallback((id) => {
    localStorage.setItem(CHAVE_ESCOLINHA, id);
    setEscolinhaId(id);
  }, []);

  const escolinha = useMemo(
    () => escolinhas.find((e) => e.id === escolinhaId) ?? null,
    [escolinhas, escolinhaId]
  );

  const valor = useMemo(
    () => ({
      carregando,
      sessao,
      perfil,
      escolinhas,
      escolinha,
      escolinhaId,
      /* Gestor é o papel `dono` do banco. O professor fica só com agenda,
         chamada e avaliações — a RLS barra o resto de qualquer jeito;
         aqui é para não mostrar tela que só daria erro ou zero. */
      gestor: escolinha?.papel === 'dono',
      trocarEscolinha,
      semSinal,
      carregandoContexto,
      erroContexto,
      cadastrando,
      setCadastrando,
      recarregar: () => carregarContexto(sessao, { pedido: true }),
      sair: () => apiAuth.sair(),
    }),
    [carregando, sessao, perfil, escolinhas, escolinha, escolinhaId, trocarEscolinha, semSinal, carregarContexto,
      carregandoContexto, erroContexto, cadastrando]
  );

  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}
