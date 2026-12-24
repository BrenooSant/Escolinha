import { supabase, mensagemDeErro } from '../lib/supabase.js';
import { exec, rpc } from './cliente.js';
import { ehFalhaDeRede } from '../lib/offline.js';

const falhar = (erro) => {
  throw new Error(mensagemDeErro(erro));
};

export async function sessaoAtual() {
  /* Sem sinal e com o token vencido, o getSession fica tentando renovar
     (com espera crescente) antes de responder, e o app parava em "Abrindo
     a escolinha…". Sem rede, nem tenta; com rede ruim, espera 4 s. */
  if (!navigator.onLine) return (await sessaoValidaGuardada()) ?? sessaoGuardada();
  const resposta = await Promise.race([
    supabase.auth.getSession(),
    new Promise((ok) => setTimeout(() => ok({ data: {}, error: new Error('Failed to fetch') }), 4000)),
  ]);
  const { data, error } = resposta;
  if (data?.session) return data.session;
  /* Sem sinal e com o token vencido (passa de uma hora parado), o
     Supabase não consegue renovar e devolve sessão nula — mas não apaga
     a sessão guardada. Sem isto, o professor que abre o app no campo
     cairia no login, onde também não entra sem sinal. A sessão guardada
     segura a tela; nenhuma consulta passa com ela até o sinal voltar, e
     aí o próprio Supabase renova. */
  if (error && ehFalhaDeRede(error)) return sessaoGuardada();
  return null;
}

/* Token guardado ainda dentro da validade: é a sessão de verdade, sem
   precisar de rede. */
async function sessaoValidaGuardada() {
  const s = sessaoGuardada();
  return s?.expires_at && s.expires_at * 1000 > Date.now() ? s : null;
}

function sessaoGuardada() {
  try {
    const bruto = localStorage.getItem(supabase.auth.storageKey);
    const s = bruto ? JSON.parse(bruto) : null;
    return s?.user && s?.refresh_token ? s : null;
  } catch {
    return null;
  }
}

export function aoMudarSessao(callback) {
  const { data } = supabase.auth.onAuthStateChange((evento, sessao) => callback(sessao, evento));
  return () => data.subscription.unsubscribe();
}

export async function entrar({ email, senha }) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password: senha });
  if (error) falhar(error);
  return data.session;
}

/* Cadastro: cria a conta e, em seguida, a escolinha. As duas coisas são
   separadas de propósito — a escolinha nasce por RPC, que já registra o
   dono e as turmas iniciais. Se o projeto exigir confirmação de e-mail,
   não há sessão ainda e a criação fica para o primeiro login.

   Devolve o id da escolinha porque quem chama precisa recarregar a
   sessão depois: o `onAuthStateChange` dispara no signUp e lê a lista de
   escolinhas antes desta RPC terminar, então a lista chega vazia. */
export async function cadastrar({ email, senha, nome, escolinha, cidade }) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password: senha,
    options: {
      data: escolinha ? { nome, escolinha_pendente: escolinha, cidade_pendente: cidade || null } : { nome },
    },
  });
  if (error) falhar(error);

  if (!data.session) return { confirmarEmail: true };

  // professor convidado: a conta não ganha escolinha própria
  if (!escolinha) return { confirmarEmail: false, escolinhaId: null };

  const escolinhaId = await rpc('criar_escolinha', { p_nome: escolinha, p_cidade: cidade || null });
  return { confirmarEmail: false, escolinhaId };
}

/* Chamado no primeiro login de quem se cadastrou com confirmação de
   e-mail ligada e ainda não tem escolinha nenhuma. */
export async function criarEscolinha({ nome, cidade }) {
  return rpc('criar_escolinha', { p_nome: nome, p_cidade: cidade || null });
}

/* Sessão a partir dos tokens que vieram no link do e-mail. */
export async function entrarComTokens({ access_token, refresh_token }) {
  const { error } = await supabase.auth.setSession({ access_token, refresh_token });
  if (error) falhar(error);
}

export async function sair() {
  await supabase.auth.signOut();
}

export async function recuperarSenha(email, redirectTo) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) falhar(error);
}

export async function trocarSenha(novaSenha) {
  const { error } = await supabase.auth.updateUser({ password: novaSenha });
  if (error) falhar(error);
}

export async function meuPerfil() {
  const { data } = await supabase.auth.getUser();
  if (!data?.user) return null;
  const perfil = await exec(
    supabase.from('perfis').select('id, nome, telefone').eq('id', data.user.id).maybeSingle()
  );
  return perfil ? { ...perfil, email: data.user.email } : null;
}

export async function salvarPerfil({ nome, telefone }) {
  const { data } = await supabase.auth.getUser();
  return exec(
    supabase.from('perfis').update({ nome, telefone }).eq('id', data.user.id).select().single()
  );
}
