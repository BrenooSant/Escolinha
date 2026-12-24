/* Webhook do Asaas: é aqui que a baixa acontece sozinha.

   O Asaas reenvia o mesmo evento até receber uma resposta 2xx. O evento é
   gravado por id antes de qualquer coisa, e só conta como repetido depois
   de processado sem erro — se algo falhar, a resposta é 500 e o reenvio
   processa de novo.

   O endereço é o mesmo para todas as escolinhas; quem diz de qual
   escolinha é o token no cabeçalho `asaas-access-token`, que foi
   sorteado na conexão — e tudo daqui para baixo só mexe no que é
   DESSA escolinha. Procurar a cobrança só pelo id do Asaas deixaria
   quem tem o token de uma escolinha dar baixa na mensalidade de outra. */
import { anotarErro, emCentavos, erro, hojeBrasil, json, servidor } from '../_compartilhado/asaas.ts';

const RECEBEU = ['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'];

/* Nota fiscal tem fluxo próprio: criada → sincronizada com a
   prefeitura → autorizada. Número, PDF e XML só existem no fim. */
const NOTA = [
  'INVOICE_CREATED',
  'INVOICE_UPDATED',
  'INVOICE_SYNCHRONIZED',
  'INVOICE_AUTHORIZED',
  'INVOICE_PROCESSING_CANCELLATION',
  'INVOICE_CANCELED',
  'INVOICE_CANCELLATION_DENIED',
  'INVOICE_ERROR',
];
const DESFEZ = [
  'PAYMENT_REFUNDED',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_RECEIVED_IN_CASH_UNDONE',
  'PAYMENT_DELETED',
];

// o supabase-js não lança: sem isto a falha passa por sucesso
const conferir = <T>(passo: string, r: { data: T; error: { code?: string; message: string } | null }) => {
  if (r.error) throw new Error(`${passo}: ${r.error.code ?? ''} ${r.error.message}`);
  return r.data;
};

const falhou = () => erro('Não deu para processar o evento.', 500);

Deno.serve(async (req) => {
  if (req.method !== 'POST') return erro('Método não suportado.', 405);

  const token = req.headers.get('asaas-access-token');
  if (!token) return erro('Sem token.', 401);

  const sb = servidor();
  const { data: conta, error: erroConta } = await sb
    .from('asaas_conta').select('escolinha_id').eq('webhook_token', token).maybeSingle();
  if (erroConta) {
    console.error('webhook: não leu a conta', { codigo: erroConta.code });
    return falhou();
  }
  if (!conta) return erro('Token não confere.', 401);

  const evento = await req.json().catch(() => null);
  if (!evento?.event) return erro('Evento inválido.', 400);

  const escolinhaId = conta.escolinha_id;
  const pagamento = evento.payment ?? {};
  const nota = evento.invoice ?? {};
  const idEvento = evento.id
    ?? `${evento.event}:${pagamento.id ?? nota.id}:${pagamento.status ?? nota.status}`;
  const contexto = { escolinhaId, evento: idEvento, tipo: evento.event };

  const { error: erroEvento } = await sb.from('asaas_eventos').insert({
    escolinha_id: escolinhaId,
    evento_id: idEvento,
    tipo: evento.event,
    payload: evento,
  });
  if (erroEvento && erroEvento.code !== '23505') {
    console.error('webhook: não registrou o evento', { ...contexto, codigo: erroEvento.code });
    return falhou();
  }
  if (erroEvento) {
    // já recebido: só é repetido se terminou bem da outra vez
    const { data: anterior, error } = await sb
      .from('asaas_eventos')
      .select('processado_em, erro')
      .eq('escolinha_id', escolinhaId)
      .eq('evento_id', idEvento)
      .maybeSingle();
    if (error) {
      console.error('webhook: não leu o evento anterior', { ...contexto, codigo: error.code });
      return falhou();
    }
    if (anterior?.processado_em && !anterior.erro) return json({ ok: true, repetido: true });
  }

  let resultado: unknown = null;
  let falha: string | null = null;

  try {
    if (NOTA.includes(evento.event)) {
      resultado = conferir('nf_atualizar', await sb.rpc('nf_atualizar', {
        p_escolinha: escolinhaId,
        p_asaas_id: nota.id,
        // o evento é mais confiável que o status quando ele vem vazio
        p_status: nota.status ?? evento.event.replace('INVOICE_', ''),
        p_numero: nota.number ?? null,
        p_pdf: nota.pdfUrl ?? null,
        p_xml: nota.xmlUrl ?? null,
        p_codigo: nota.validationCode ?? null,
        p_erro: nota.statusDescription ?? nota.error ?? null,
      }));
    } else if (RECEBEU.includes(evento.event)) {
      // o que entrou de fato: o Asaas já somou multa e juros ou tirou o desconto
      const valor = emCentavos(pagamento.netValue ?? pagamento.value ?? 0);
      resultado = conferir('asaas_dar_baixa', await sb.rpc('asaas_dar_baixa', {
        p_escolinha: escolinhaId,
        p_asaas_id: pagamento.id,
        p_valor_centavos: emCentavos(pagamento.value ?? 0) || valor,
        p_data: (pagamento.paymentDate ?? pagamento.confirmedDate ?? hojeBrasil()).slice(0, 10),
        p_metodo: (pagamento.billingType ?? 'asaas').toLowerCase(),
      }));
      // cobrança criada por nós (tem referência) que não achamos: alguém precisa olhar
      if (!resultado && pagamento.externalReference) {
        console.error('webhook: pagamento sem cobrança local', { ...contexto, cobranca: pagamento.id });
        await anotarErro(sb, escolinhaId,
          `Pagamento ${pagamento.id} recebido no Asaas sem cobrança correspondente aqui. Confira e dê baixa à mão.`);
      }
    } else if (evento.event === 'PAYMENT_PARTIALLY_REFUNDED') {
      /* Devolução de parte do valor não reabre a mensalidade inteira.
         Não há RPC para estorno parcial: fica o aviso para o gestor. */
      console.error('webhook: estorno parcial, sem baixa desfeita', { ...contexto, cobranca: pagamento.id });
      await anotarErro(sb, escolinhaId,
        `Estorno parcial no Asaas (cobrança ${pagamento.id}). A mensalidade continua paga: ajuste o caixa à mão.`);
    } else if (DESFEZ.includes(evento.event)) {
      resultado = conferir('asaas_desfazer_baixa', await sb.rpc('asaas_desfazer_baixa', {
        p_escolinha: escolinhaId,
        p_asaas_id: pagamento.id,
        // cobrança apagada ainda chega com status PENDING: vale o evento
        p_status: evento.event === 'PAYMENT_DELETED' ? 'DELETED' : pagamento.status ?? evento.event,
      }));
    } else if (pagamento.id) {
      conferir('asaas_cobrancas', await sb
        .from('asaas_cobrancas')
        .update({
          status: pagamento.deleted ? 'DELETED' : pagamento.status ?? evento.event,
          atualizada_em: new Date().toISOString(),
        })
        .eq('asaas_id', pagamento.id)
        .eq('escolinha_id', escolinhaId));
    }

    conferir('asaas_conta', await sb
      .from('asaas_conta')
      .update({ ultimo_evento_em: new Date().toISOString() })
      .eq('escolinha_id', escolinhaId));
  } catch (e) {
    falha = (e as Error).message;
    console.error('webhook: falha ao processar', { ...contexto, falha });
  }

  const { error: erroMarca } = await sb
    .from('asaas_eventos')
    .update({ processado_em: new Date().toISOString(), erro: falha })
    .eq('escolinha_id', escolinhaId)
    .eq('evento_id', idEvento);
  if (erroMarca) console.error('webhook: não marcou o evento', { ...contexto, codigo: erroMarca.code });

  // 500 faz o Asaas reenviar
  if (falha || erroMarca) return falhou();

  return json({ ok: true, mensalidade: resultado, erro: null });
});
