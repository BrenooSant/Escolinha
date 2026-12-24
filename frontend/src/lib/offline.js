/* Chamada sem internet.

   O campo é onde o sinal some, e é lá que a chamada acontece. Três peças
   moram aqui:

   - a FILA: chamada salva sem sinal fica guardada no aparelho até subir;
   - o RASCUNHO: marcação em andamento, que sobrevive à aba fechada;
   - o CONTEXTO: perfil e escolinhas da última sessão com sinal, para o
     app abrir no campo sem cair em "crie a sua escolinha".

   Tudo em localStorage. Nada disso substitui o banco: a fila só guarda o
   pedido, e quem decide se a chamada vale é salvar_chamada, quando o
   sinal voltar. */

/* ---------- falha de rede ---------- */

/* Distingue "não chegou no servidor" de "o servidor recusou". Só a
   primeira vai para a fila: recusa (atleta bloqueado, sem permissão)
   não melhora esperando. */
export function ehFalhaDeRede(erro) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const textos = [erro?.message, erro?.original?.message, erro?.original?.details, String(erro ?? '')];
  return textos.some((t) =>
    /Failed to fetch|NetworkError|Load failed|fetch failed|Network request failed|Sem conexão com o servidor/i.test(t ?? '')
  );
}

/* Recusa de verdade é o banco dizendo "essa chamada não vale": dado
   inválido (22xxx), restrição (23xxx), raise das funções (P0xxx) e
   permissão (42501). 5xx, timeout e login vencido não entram — melhoram
   sozinhos, e a chamada fica na fila. */
export function ehRecusaDoBanco(erro) {
  const original = erro?.original ?? erro;
  const codigo = String(original?.code ?? '');
  // sessão vencida cai como anônimo, que não pode nem executar a função
  if (codigo === '42501' && /permission denied for function/i.test(original?.message ?? '')) return false;
  return /^(22|23|P0)[0-9A-Z]{3}$/.test(codigo) || codigo === '42501';
}

/* ---------- armazenamento que não derruba a tela ---------- */

function ler(chave, padrao) {
  try {
    const bruto = localStorage.getItem(chave);
    return bruto ? JSON.parse(bruto) : padrao;
  } catch {
    return padrao; // aba anônima, storage cheio, JSON quebrado
  }
}

function gravar(chave, valor) {
  try {
    localStorage.setItem(chave, JSON.stringify(valor));
    return true;
  } catch {
    return false;
  }
}

function apagar(chave) {
  try {
    localStorage.removeItem(chave);
  } catch { /* nada a fazer */ }
}

/* ---------- rascunho ----------

   Marcar 20 atletas leva minutos, e no meio disso o celular toca, chega
   notificação, o dedo encosta numa aba de baixo. Quando o iOS descarta a
   aba em segundo plano, não há diálogo que salve — só ter guardado.
   Uma semana de validade: rascunho de treino de mês passado é lixo. */
const CHAVE_RASCUNHO = (treinoId) => `chamada:rascunho:${treinoId}`;
const VALIDADE_RASCUNHO = 7 * 864e5;

export function lerRascunho(treinoId) {
  const r = ler(CHAVE_RASCUNHO(treinoId), null);
  if (!r) return null;
  if (!r.em || Date.now() - r.em > VALIDADE_RASCUNHO) {
    apagar(CHAVE_RASCUNHO(treinoId));
    return null;
  }
  return { marcas: r.marcas ?? {}, motivos: r.motivos ?? {} };
}

export function gravarRascunho(treinoId, marcas, motivos) {
  gravar(CHAVE_RASCUNHO(treinoId), { marcas, motivos, em: Date.now() });
}

export function apagarRascunho(treinoId) {
  apagar(CHAVE_RASCUNHO(treinoId));
}

/* ---------- fila ----------

   Um item por treino: salvar de novo sem sinal substitui o anterior. A
   fila não expira — é chamada que o professor já deu como feita, e
   perder em silêncio é o pior desfecho. Cada item leva o perfil de quem
   marcou: em celular emprestado, a sessão de outra pessoa não sobe a
   chamada no nome errado. */
const CHAVE_FILA = 'chamada:fila';
const ouvintes = new Set();
let ultimoBruto;
let instantanea = [];

function avisar() {
  for (const f of ouvintes) f();
}

/* Mesma lista enquanto o texto guardado não mudar: o useSyncExternalStore
   exige referência estável, e reler o texto pega até limpeza feita por
   fora (outra aba, localStorage.clear). */
export function lerFila() {
  let bruto = null;
  try {
    bruto = localStorage.getItem(CHAVE_FILA);
  } catch { /* sem storage: fila vazia */ }
  if (bruto !== ultimoBruto) {
    ultimoBruto = bruto;
    try {
      const v = bruto ? JSON.parse(bruto) : [];
      instantanea = Array.isArray(v) ? v : [];
    } catch {
      instantanea = [];
    }
  }
  return instantanea;
}

export function assinarFila(funcao) {
  ouvintes.add(funcao);
  const deOutraAba = (e) => { if (e.key === CHAVE_FILA) avisar(); };
  window.addEventListener('storage', deOutraAba);
  return () => {
    ouvintes.delete(funcao);
    window.removeEventListener('storage', deOutraAba);
  };
}

export function itemDaFila(treinoId) {
  return lerFila().find((i) => i.treinoId === treinoId) ?? null;
}

/* Devolve false se o aparelho não deixou guardar (storage cheio): quem
   chama precisa avisar, porque aí a chamada NÃO está a salvo. */
export function porNaFila(item) {
  const fila = lerFila().filter((i) => i.treinoId !== item.treinoId);
  /* `em` é a versão do item: sempre cresce, mesmo em dois toques no mesmo
     milissegundo, para o envio saber se ele mudou enquanto subia. */
  const em = Math.max(Date.now(), (itemDaFila(item.treinoId)?.em ?? 0) + 1);
  const ok = gravar(CHAVE_FILA, [...fila, { ...item, em }]);
  avisar();
  return ok;
}

export function tirarDaFila(treinoId) {
  gravar(CHAVE_FILA, lerFila().filter((i) => i.treinoId !== treinoId));
  avisar();
}

/* Sobe a fila de quem está logado, em ordem. Para na primeira falha de
   rede (o sinal caiu de novo; tenta depois). Recusa do banco tira da
   fila e devolve como rascunho, para o professor abrir e corrigir —
   ficar tentando para sempre algo que o banco recusa não ajuda ninguém.
   Qualquer outra falha deixa o item na fila.

   Um item só sai se ainda for o mesmo que foi enviado: a correção salva
   durante o envio fica para a próxima rodada.

   `salvar(treinoId, marcas, motivos)` é injetado para dar para testar. */
export async function sincronizarFila({ perfilId, salvar, aoEnviar, aoRecusar }) {
  const enviados = [];
  for (const { treinoId } of lerFila()) {
    // relido a cada volta: pode ter mudado enquanto os anteriores subiam
    const item = itemDaFila(treinoId);
    if (!item || item.perfilId !== perfilId) continue;
    const intacto = () => itemDaFila(treinoId)?.em === item.em;
    try {
      await salvar(item.treinoId, item.marcas, item.motivos);
      if (intacto()) tirarDaFila(item.treinoId);
      enviados.push(item);
      aoEnviar?.(item);
    } catch (e) {
      if (ehFalhaDeRede(e)) break;
      if (!ehRecusaDoBanco(e) || !intacto()) continue;
      tirarDaFila(item.treinoId);
      gravarRascunho(item.treinoId, item.marcas, item.motivos);
      aoRecusar?.(item, e);
    }
  }
  return enviados;
}

/* ---------- contexto da sessão ---------- */

const CHAVE_CONTEXTO = 'sessao:contexto';

export function guardarContexto(perfilId, perfil, escolinhas) {
  gravar(CHAVE_CONTEXTO, { perfilId, perfil, escolinhas });
}

export function contextoGuardado(perfilId) {
  const c = ler(CHAVE_CONTEXTO, null);
  return c && c.perfilId === perfilId ? c : null;
}

export function esquecerContexto() {
  apagar(CHAVE_CONTEXTO);
}
