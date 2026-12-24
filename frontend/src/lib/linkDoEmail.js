/* Link que o Supabase manda por e-mail (trocar senha, confirmar conta).

   Ele volta para o site com os tokens no `#`, que é justamente o que o
   HashRouter usa como rota: se o router montar primeiro, o token vira
   "rota que não existe" e a pessoa cai no login. Por isso isto roda no
   boot, ANTES do render (ver main.jsx). O cliente está com
   `detectSessionInUrl: false` pelo mesmo motivo: quem lê a URL é aqui.

   O projeto usa o fluxo implícito (padrão do supabase-js), não o PKCE. */
import { entrarComTokens } from '../api/auth.js';
import { ehFalhaDeRede } from './offline.js';

export function lerLinkDoEmail(href) {
  const url = new URL(href);
  const trecho = url.hash.slice(1);
  // `#/...` é rota do app, não resposta do Supabase
  const noHash = new URLSearchParams(trecho.startsWith('/') ? '' : trecho);

  if (noHash.get('access_token') && noHash.get('refresh_token')) {
    return {
      tipo: noHash.get('type'),
      access_token: noHash.get('access_token'),
      refresh_token: noHash.get('refresh_token'),
    };
  }
  // link vencido ou já usado: vem o erro no lugar dos tokens
  if (noHash.get('error_code') || url.searchParams.get('error_code')) return { erro: true };
  return null;
}

export async function tratarLinkDoEmail(janela = window) {
  const link = lerLinkDoEmail(janela.location.href);
  if (!link) return;

  let destino = '#/';
  if (link.erro) {
    destino = '#/nova-senha?link=vencido';
  } else {
    const trocaDeSenha = link.tipo === 'recovery';
    try {
      await entrarComTokens(link);
      if (trocaDeSenha) destino = '#/nova-senha';
    } catch (e) {
      if (trocaDeSenha) destino = `#/nova-senha?link=${ehFalhaDeRede(e) ? 'sem-conexao' : 'vencido'}`;
    }
  }

  // tira os tokens da barra de endereço e do histórico
  janela.history.replaceState(null, '', janela.location.pathname + destino);
}
