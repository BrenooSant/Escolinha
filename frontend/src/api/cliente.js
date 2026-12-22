import { supabase, mensagemDeErro } from '../lib/supabase.js';

/* Todo acesso ao banco passa por aqui. O resto do app só vê dados ou
   uma exceção com mensagem pronta para mostrar na tela. */
export async function exec(consulta) {
  const { data, error } = await consulta;
  if (error) {
    const e = new Error(mensagemDeErro(error));
    e.original = error;
    throw e;
  }
  return data;
}

/* O PostgREST devolve no máximo 1000 linhas por pedido (max_rows, em
   backend/supabase/config.toml; o padrão da nuvem é o mesmo) e corta o
   resto SEM avisar. Para lista que a tela soma, filtra ou exporta inteira,
   use todas(): pede de 1000 em 1000 até vir uma página incompleta.
   `montar` devolve uma consulta nova a cada chamada (a do supabase-js só
   roda uma vez) e precisa de ordem total — termine com .order('id') —
   senão a mesma linha pode cair em duas páginas e outra em nenhuma. */
export const PAGINA = 1000;

export async function todas(montar) {
  const linhas = [];
  for (let de = 0; ; de += PAGINA) {
    const pagina = (await exec(montar().range(de, de + PAGINA - 1))) ?? [];
    linhas.push(...pagina);
    if (pagina.length < PAGINA) return linhas;
  }
}

export async function rpc(nome, args) {
  return exec(supabase.rpc(nome, args));
}

export { supabase };
