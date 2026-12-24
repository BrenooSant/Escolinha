/* Conectar a conta Asaas da escolinha.

   A escolinha cria a conta dela no Asaas, gera a chave de API e cola
   aqui. Esta função confere a chave, guarda e registra o webhook — a
   partir daí o pagamento do responsável dá baixa sozinho.

   Quem chama é o gestor, com o login dele: a função confere isso antes
   de qualquer coisa. */
import {
  Asaas, CORS, ErroAsaas, ambienteDaChave, ehDono, ehUuid, erro, json, servidor,
} from '../_compartilhado/asaas.ts';

// só o que o webhook trata; nome que não existe faz o Asaas recusar tudo
const EVENTOS = [
  'PAYMENT_CREATED',
  'PAYMENT_UPDATED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_RECEIVED',
  'PAYMENT_OVERDUE',
  'PAYMENT_DELETED',
  'PAYMENT_RESTORED',
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_RECEIVED_IN_CASH_UNDONE',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'INVOICE_CREATED',
  'INVOICE_UPDATED',
  'INVOICE_SYNCHRONIZED',
  'INVOICE_AUTHORIZED',
  'INVOICE_PROCESSING_CANCELLATION',
  'INVOICE_CANCELED',
  'INVOICE_CANCELLATION_DENIED',
  'INVOICE_ERROR',
];

/* Deixa o webhook da conta apontando para cá, com o token desta
   escolinha. Devolve o id dele. */
async function registrarWebhook(asaas: Asaas, idAtual: string | null, corpo: Record<string, unknown>) {
  const atualizar = async (id: string) => {
    await asaas.chamar(`/webhooks/${id}`, { metodo: 'PUT', corpo });
    return id;
  };

  // reconexão: atualiza o que já é nosso em vez de criar um segundo
  if (idAtual) {
    try {
      return await atualizar(idAtual);
    } catch (e) {
      // apagado no painel, ou a chave nova é de outra conta
      if (!(e instanceof ErroAsaas) || ![400, 404].includes(e.status)) throw e;
    }
  }

  try {
    const criado = await asaas.chamar('/webhooks', { metodo: 'POST', corpo });
    if (!criado?.id) throw new ErroAsaas('O Asaas não confirmou o webhook.', 502, criado);
    return criado.id as string;
  } catch (e) {
    if (!(e instanceof ErroAsaas) || e.status !== 400) throw e;

    const lista = await asaas.chamar('/webhooks?limit=100');
    const igual = (lista?.data ?? []).find((w: { url?: string }) => w.url === corpo.url);
    if (!igual) {
      throw new ErroAsaas(
        `O Asaas não deixou criar o aviso de pagamento: ${e.message}`,
        400,
        e.dados,
      );
    }
    return await atualizar(igual.id);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return erro('Método não suportado.', 405);

  const autorizacao = req.headers.get('Authorization') ?? '';
  if (!autorizacao) return erro('Entre na sua conta.', 401);

  const { escolinha_id: escolinhaId, api_key: chaveBruta } = await req.json().catch(() => ({}));
  const chave = typeof chaveBruta === 'string' ? chaveBruta.trim() : '';
  if (!ehUuid(escolinhaId) || !chave) return erro('Informe a escolinha e a chave de API.');

  // o gestor precisa ser dono desta escolinha — quem responde é a RLS
  if (!(await ehDono(autorizacao, escolinhaId))) return erro('Só o gestor conecta a conta.', 403);

  const ambiente = ambienteDaChave(chave);
  if (!ambiente) {
    return erro('Isso não parece uma chave de API do Asaas. Ela começa com $aact_.');
  }

  const asaas = new Asaas(chave, ambiente);
  const sb = servidor();

  /* O que já existia. Sem isto uma chave errada na reconexão derrubaria
     a conexão que estava funcionando. */
  const [antes, segredoAntes] = await Promise.all([
    sb.from('asaas_conta').select('*').eq('escolinha_id', escolinhaId).maybeSingle(),
    sb.from('asaas_segredo').select('escolinha_id').eq('escolinha_id', escolinhaId).maybeSingle(),
  ]);
  if (antes.error || segredoAntes.error) {
    console.error('conectar: não leu a conexão atual', {
      escolinhaId, codigo: antes.error?.code ?? segredoAntes.error?.code,
    });
    return erro('Não deu para conectar agora. Tente de novo.', 500);
  }
  const conectadaAntes = antes.data && segredoAntes.data ? antes.data : null;
  let gravou = false;

  try {
    const conta = await asaas.chamar('/myAccount');

    // a linha nasce antes do webhook: é dela que sai o token que
    // identifica a escolinha nas notificações
    const { data: linha, error: erroLinha } = await sb
      .from('asaas_conta')
      .upsert({
        escolinha_id: escolinhaId,
        ambiente,
        chave_final: chave.slice(-4),
        conta_nome: conta?.name ?? null,
        conta_email: conta?.email ?? null,
        wallet_id: conta?.walletId ?? null,
        ultimo_erro: null,
        ultimo_erro_em: null,
      })
      .select()
      .single();
    if (erroLinha) throw new Error('asaas_conta: ' + erroLinha.message);
    gravou = true;

    const webhookId = await registrarWebhook(asaas, linha.webhook_id, {
      name: 'Escolinha — baixa automática',
      url: `${Deno.env.get('SUPABASE_URL')}/functions/v1/asaas-webhook`,
      email: conta?.email ?? undefined,
      enabled: true,
      interrupted: false,
      authToken: linha.webhook_token,
      sendType: 'SEQUENTIALLY',
      events: EVENTOS,
    });

    const { error: erroSegredo } = await sb
      .from('asaas_segredo')
      .upsert({ escolinha_id: escolinhaId, api_key: chave, atualizada_em: new Date().toISOString() });
    if (erroSegredo) throw new Error('asaas_segredo: ' + erroSegredo.message);

    const { error: erroWebhookId } = await sb
      .from('asaas_conta').update({ webhook_id: webhookId }).eq('escolinha_id', escolinhaId);
    if (erroWebhookId) throw new Error('asaas_conta.webhook_id: ' + erroWebhookId.message);

    return json({
      ok: true,
      ambiente,
      conta: { nome: conta?.name ?? null, email: conta?.email ?? null },
    });
  } catch (e) {
    console.error('conectar: falhou', { escolinhaId, falha: (e as Error).message });
    const mensagem = e instanceof ErroAsaas
      ? (e.status === 401 ? 'O Asaas recusou a chave. Confira se copiou inteira e do ambiente certo.' : e.message)
      : 'Não deu para conectar agora. Tente de novo.';

    if (conectadaAntes) {
      // volta ao que era; a chave antiga só é trocada depois do webhook
      if (gravou) {
        const { error } = await sb.from('asaas_conta').upsert(conectadaAntes);
        if (error) console.error('conectar: não restaurou a conexão', { escolinhaId, codigo: error.code });
      }
    } else {
      // conexão que não completou não fica de pé pela metade
      for (const tabela of ['asaas_conta', 'asaas_segredo']) {
        const { error } = await sb.from(tabela).delete().eq('escolinha_id', escolinhaId);
        if (error) console.error('conectar: não limpou', { escolinhaId, tabela, codigo: error.code });
      }
    }
    return erro(mensagem, 400);
  }
});
