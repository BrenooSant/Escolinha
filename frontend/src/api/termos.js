import { supabase } from '../lib/supabase.js';
import { exec, rpc } from './cliente.js';

/* O aceite fica no banco com a hora do servidor; a tela só pergunta se
   já existe e pede para registrar. A RLS só mostra os próprios aceites. */
export async function aceitou(versao) {
  const linhas = await exec(supabase.from('aceites_termos').select('aceito_em').eq('versao', versao).limit(1));
  return linhas?.[0]?.aceito_em ?? null;
}

export async function aceitar(versao) {
  return rpc('aceitar_termos', { p_versao: versao });
}
