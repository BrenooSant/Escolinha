import { supabase } from '../lib/supabase.js';
import { exec, rpc, todas } from './cliente.js';
import { cancelarNoAsaas } from './cobranca.js';

export async function mensalidades(escolinhaId, { competencia, status } = {}) {
  return todas(() => {
    let q = supabase.from('vw_mensalidades').select('*').eq('escolinha_id', escolinhaId);
    if (competencia) q = q.eq('competencia', competencia);
    if (status) q = q.eq('status', status);
    return q.order('vencimento').order('id');
  });
}

/* Vencidas de qualquer mês — é o que a tela de cobrança mostra. */
export async function emAtraso(escolinhaId) {
  return todas(() =>
    supabase
      .from('vw_mensalidades')
      .select('*')
      .eq('escolinha_id', escolinhaId)
      .eq('status', 'aberta')
      .lt('vencimento', new Date().toISOString().slice(0, 10))
      .order('vencimento')
      .order('id')
  );
}

export async function gerarDoMes(escolinhaId, competencia = null) {
  return rpc('gerar_mensalidades', { p_escolinha: escolinhaId, p_competencia: competencia });
}

/* Sem data e valor, o banco usa hoje e o valor atualizado de hoje. */
export async function registrarPagamento(mensalidadeId, { metodo = 'pix', data = null, valor = null } = {}) {
  const pago = await rpc('registrar_pagamento', {
    p_mensalidade: mensalidadeId,
    p_metodo: metodo,
    p_data: data,
    p_valor: valor,
  });
  cancelarNoAsaas(mensalidadeId);
  return pago;
}

export async function estornarPagamento(mensalidadeId) {
  return rpc('estornar_pagamento', { p_mensalidade: mensalidadeId });
}

/* O responsável avisou, mas o dinheiro não apareceu no extrato: tira a
   marca e a mensalidade volta para a fila normal de cobrança. */
export async function limparAviso(mensalidadeId) {
  return exec(
    supabase
      .from('mensalidades')
      .update({ avisado_em: null, aviso_obs: null })
      .eq('id', mensalidadeId)
      .select()
      .single()
  );
}

export async function registrarLembrete(escolinhaId, mensalidadeId, mensagem) {
  return exec(
    supabase
      .from('lembretes')
      .insert({ escolinha_id: escolinhaId, mensalidade_id: mensalidadeId, mensagem })
      .select()
      .single()
  );
}

/* O caixa: só o que foi pago ou recebido. Conta pendente mora em contas(). */
export async function lancamentos(escolinhaId, { de, ate } = {}) {
  /* Inteiro: os cartões somam e o CSV exporta o período todo. Com o
     antigo limite de 200, um mês movimentado somava só os 200 últimos. */
  return todas(() => {
    let q = supabase.from('lancamentos').select('*').eq('escolinha_id', escolinhaId).eq('pago', true);
    if (de) q = q.gte('data', de);
    if (ate) q = q.lte('data', ate);
    return q.order('data', { ascending: false }).order('id');
  });
}

/* Contas a pagar e a receber ainda pendentes, da que vence antes. */
export async function contas(escolinhaId) {
  return todas(() =>
    supabase
      .from('lancamentos')
      .select('*')
      .eq('escolinha_id', escolinhaId)
      .eq('pago', false)
      .order('vencimento')
      .order('id')
  );
}

/* Devolve o id da próxima, quando a conta é recorrente. */
export async function pagarConta(id, { data = null, valor = null } = {}) {
  return rpc('pagar_conta', { p_lancamento: id, p_data: data, p_valor: valor });
}

export async function criarLancamento(escolinhaId, dados) {
  return exec(
    supabase.from('lancamentos').insert({ escolinha_id: escolinhaId, ...dados }).select().single()
  );
}

export async function salvarLancamento(id, dados) {
  return exec(supabase.from('lancamentos').update(dados).eq('id', id).select().single());
}

export async function obter(mensalidadeId) {
  return exec(supabase.from('vw_mensalidades').select('*').eq('id', mensalidadeId).single());
}

/* Mensalidades de um atleta, da mais nova para a mais antiga —
   alimenta o histórico da ficha. */
export async function doAluno(alunoId, limite = 12) {
  return exec(
    supabase
      .from('vw_mensalidades')
      .select('*')
      .eq('aluno_id', alunoId)
      .order('competencia', { ascending: false })
      .limit(limite)
  );
}

/* O responsável avisou que pagou e ainda não foi confirmado. */
export async function avisados(escolinhaId) {
  return todas(() =>
    supabase
      .from('vw_mensalidades')
      .select('*')
      .eq('escolinha_id', escolinhaId)
      .eq('status', 'aberta')
      .not('avisado_em', 'is', null)
      .order('avisado_em', { ascending: false })
      .order('id')
  );
}

export async function apagarLancamento(id) {
  return exec(supabase.from('lancamentos').delete().eq('id', id));
}
