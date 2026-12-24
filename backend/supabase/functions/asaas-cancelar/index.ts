/* Apagar no Asaas a cobrança pendente de uma mensalidade que saiu do ar
   por aqui (baixa à mão ou cancelamento), para o pai não pagar duas vezes.

   POST { mensalidade_id }, com o login do gestor.

   200 { ok: true, cancelada: true }
   200 { ok: true, cancelada: false, motivo, status? }
       motivo: 'sem_cobranca'  nunca houve cobrança online
               'ja_cancelada'  já estava apagada
               'nao_pendente'  paga, estornada etc.; `status` é o do Asaas
               'em_geracao'    o responsável está gerando agora; a própria
                               geração apaga se a mensalidade não estiver aberta
               'sem_conta'     a escolinha desconectou o Asaas
   400 / 401 / 403 / 404 / 405 / 500 / 502 { erro }

   Idempotente: chamar de novo não muda nada. */
import {
  CORS, ErroAsaas, anotarErro, contaDaEscolinha, ehDono, ehUuid, erro, json, servidor,
} from '../_compartilhado/asaas.ts';

const APAGAVEL = ['PENDING', 'OVERDUE'];
const PAGA = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

const nada = (motivo: string, status?: string) => json({ ok: true, cancelada: false, motivo, status });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return erro('Método não suportado.', 405);

  const autorizacao = req.headers.get('Authorization') ?? '';
  if (!autorizacao) return erro('Entre na sua conta.', 401);

  const { mensalidade_id: mensalidadeId } = await req.json().catch(() => ({}));
  if (!ehUuid(mensalidadeId)) return erro('Informe a mensalidade.');

  const sb = servidor();
  const { data: mensalidade, error: erroMensalidade } = await sb
    .from('mensalidades').select('escolinha_id').eq('id', mensalidadeId).maybeSingle();
  if (erroMensalidade) {
    console.error('cancelar: não leu a mensalidade', { mensalidadeId, codigo: erroMensalidade.code });
    return erro('Não deu para cancelar a cobrança online agora.', 500);
  }
  if (!mensalidade) return erro('Mensalidade não encontrada.', 404);

  const escolinhaId: string = mensalidade.escolinha_id;
  if (!(await ehDono(autorizacao, escolinhaId))) {
    return erro('Só o gestor cancela cobrança.', 403);
  }

  try {
    const { data: cobranca, error } = await sb
      .from('asaas_cobrancas')
      .select('asaas_id, status')
      .eq('mensalidade_id', mensalidadeId)
      .eq('escolinha_id', escolinhaId)
      .maybeSingle();
    if (error) throw new Error('asaas_cobrancas: ' + error.message);
    if (!cobranca) return nada('sem_cobranca');
    if (cobranca.status === 'RESERVADA') return nada('em_geracao');
    if (cobranca.status === 'DELETED') return nada('ja_cancelada');
    if (PAGA.includes(cobranca.status)) return nada('nao_pendente', cobranca.status);

    const conexao = await contaDaEscolinha(sb, escolinhaId);
    if (!conexao) return nada('sem_conta');
    const { asaas } = conexao;

    // o status de lá é o que vale: o aviso de pagamento pode não ter chegado
    let remota = null;
    try {
      remota = await asaas.chamar(`/payments/${cobranca.asaas_id}`);
    } catch (e) {
      if (!(e instanceof ErroAsaas) || e.status !== 404) throw e;
    }

    if (remota && !remota.deleted) {
      if (!APAGAVEL.includes(remota.status)) return nada('nao_pendente', remota.status);
      await asaas.chamar(`/payments/${cobranca.asaas_id}`, { metodo: 'DELETE' });
    }

    const { error: erroMarca } = await sb
      .from('asaas_cobrancas')
      .update({ status: 'DELETED', atualizada_em: new Date().toISOString() })
      .eq('mensalidade_id', mensalidadeId)
      .eq('asaas_id', cobranca.asaas_id);
    if (erroMarca) throw new Error('marcar apagada: ' + erroMarca.message);

    return json({ ok: true, cancelada: true });
  } catch (e) {
    const mensagem = (e as Error).message;
    console.error('cancelar: falhou', { escolinhaId, mensalidadeId, falha: mensagem });
    await anotarErro(sb, escolinhaId, mensagem);
    return erro('Não deu para cancelar a cobrança online agora. Apague no painel do Asaas.', 502);
  }
});
