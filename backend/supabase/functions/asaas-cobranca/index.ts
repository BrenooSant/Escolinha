/* A cobrança do link do responsável.

   O pai abre o link do filho, toca em "Pagar" e esta função devolve
   boleto, Pix e cartão da mensalidade daquele mês. A cobrança nasce na
   conta Asaas da escolinha — o dinheiro é dela desde o começo.

   Nada é criado antes da hora: só existe boleto para quem quis pagar.
   A cobrança já criada é reaproveitada enquanto o valor e o vencimento
   forem os de agora; para não gerar duas em cliques simultâneos, a linha
   de `asaas_cobrancas` é reservada antes de falar com o Asaas.

   Quem chama é o responsável, sem login, com o token do link dele. */
import {
  Asaas, CORS, anotarErro, contaDaEscolinha, ehUuid, emCentavos, emReais, erro, hojeBrasil, json,
  servidor, soDigitos,
} from '../_compartilhado/asaas.ts';

const REAPROVEITA = ['PENDING', 'AWAITING_RISK_ANALYSIS', 'OVERDUE'];
const APAGAVEL = ['PENDING', 'OVERDUE'];
const EM_PAGAMENTO = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH', 'AWAITING_RISK_ANALYSIS'];
// reserva mais velha que isto é de uma execução que morreu no meio
const RESERVA_VENCE_EM = 2 * 60 * 1000;

// quem lê é o responsável, sem login: nada de detalhe interno aqui
const FALHOU = 'Não deu para gerar a cobrança agora. Tente de novo em instantes ou fale com a escolinha.';
const OCUPADA = 'A cobrança está sendo gerada. Espere alguns segundos e toque de novo.';

const cpfValido = (bruto: string) => {
  const d = soDigitos(bruto);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digito = (ate: number) => {
    let soma = 0;
    for (let i = 0; i < ate; i++) soma += Number(d[i]) * (ate + 1 - i);
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
};

// o supabase-js não lança
const conferir = <T>(passo: string, r: { data: T; error: { code?: string; message: string } | null }) => {
  if (r.error) throw new Error(`${passo}: ${r.error.code ?? ''} ${r.error.message}`);
  return r.data;
};

const resposta = (c: {
  invoice_url: string | null; boleto_url: string | null; pix_payload: string | null;
  valor_centavos: number; vencimento: string;
}) =>
  json({
    ok: true,
    cobranca: {
      invoice_url: c.invoice_url,
      boleto_url: c.boleto_url,
      pix_payload: c.pix_payload,
      valor_centavos: c.valor_centavos,
      vencimento: c.vencimento,
    },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return erro('Método não suportado.', 405);

  const { token, mensalidade_id: mensalidadeId, cpf, nome } = await req.json().catch(() => ({}));
  if (!token || !mensalidadeId) return erro('Link inválido.', 400);
  if (!ehUuid(mensalidadeId)) return erro('Cobrança não encontrada.', 404);

  const sb = servidor();
  let escolinhaId: string | null = null;

  try {
    // o token do link diz quem é o responsável; daí em diante só se mexe
    // no que for dos filhos dele
    const responsavel = conferir('responsaveis', await sb
      .from('responsaveis').select('*').eq('token', String(token).trim()).maybeSingle());
    if (!responsavel) return erro('Link inválido.', 404);
    escolinhaId = responsavel.escolinha_id as string;

    const mensalidade = conferir('mensalidades', await sb
      .from('mensalidades')
      .select('*, aluno:alunos!inner(id, nome, responsavel_id)')
      .eq('id', mensalidadeId)
      .eq('aluno.responsavel_id', responsavel.id)
      .maybeSingle());
    if (!mensalidade) return erro('Cobrança não encontrada.', 404);
    if (mensalidade.status !== 'aberta') return erro('Esta cobrança não está em aberto.', 409);

    const conexao = await contaDaEscolinha(sb, escolinhaId);
    if (!conexao) return erro('A escolinha ainda não ativou o pagamento online.', 409);
    const { asaas } = conexao;

    /* O Asaas não aceita vencimento no passado. Vencida sai com data de
       hoje e o valor que o banco calcula (multa e juros já dentro). */
    const hoje = hojeBrasil();
    const vencida = mensalidade.vencimento < hoje;
    const { aluno, ...linha } = mensalidade;
    const valorCentavos = vencida
      ? Number(conferir('valor_atualizado', await sb.rpc('valor_atualizado', { m: linha, p_data: hoje })))
      : Number(mensalidade.valor_centavos);
    const vencimento = vencida ? hoje : mensalidade.vencimento;

    const existente = conferir('asaas_cobrancas', await sb
      .from('asaas_cobrancas').select('*').eq('mensalidade_id', mensalidadeId).maybeSingle());

    // cobrança já criada e ainda válida: devolve a mesma
    if (
      existente && REAPROVEITA.includes(existente.status) &&
      existente.valor_centavos === valorCentavos && existente.vencimento === vencimento
    ) {
      return resposta(existente);
    }
    if (
      existente?.status === 'RESERVADA' &&
      Date.now() - Date.parse(existente.atualizada_em) < RESERVA_VENCE_EM
    ) {
      return erro(OCUPADA, 409);
    }

    /* Daqui para baixo cada chamada cria coisa na conta Asaas da
       escolinha. Teto por responsável: quem paga de verdade toca em
       "Pagar" uma ou duas vezes; um link vazado num laço não esvazia
       nada. Reaproveitar a cobrança pendente (acima) não conta. */
    const liberado = conferir('registrar_tentativa', await sb.rpc('registrar_tentativa', {
      p_acao: 'cobranca',
      p_escolinha: escolinhaId,
      p_chave: `responsavel:${responsavel.id}`,
      p_max: 10,
    }));
    if (liberado === false) {
      return erro('Muitas tentativas de pagamento agora há pouco. Tente de novo em uma hora.', 429);
    }

    // o Asaas exige nome e CPF do pagador; o portal pede uma vez só
    let cadastro = conferir('responsaveis_cobranca', await sb
      .from('responsaveis_cobranca').select('*').eq('responsavel_id', responsavel.id).maybeSingle());

    if (!cadastro) {
      if (!cpf) return json({ precisa_cpf: true, nome_sugerido: responsavel.nome });
      if (!cpfValido(String(cpf))) return erro('CPF inválido — confira os números.', 400);
      cadastro = conferir('responsaveis_cobranca', await sb
        .from('responsaveis_cobranca')
        .upsert({
          responsavel_id: responsavel.id,
          escolinha_id: escolinhaId,
          cpf: soDigitos(String(cpf)),
        })
        .select()
        .single());
    }

    /* Reserva: a chave primária é a mensalidade, então só um clique passa.
       Quem chega junto perde o insert (ou o update condicional). */
    const agora = new Date().toISOString();
    if (existente) {
      const tomada = conferir('reservar', await sb
        .from('asaas_cobrancas')
        .update({ status: 'RESERVADA', atualizada_em: agora })
        .eq('mensalidade_id', mensalidadeId)
        .eq('atualizada_em', existente.atualizada_em)
        .select('mensalidade_id'));
      if (!tomada?.length) return erro(OCUPADA, 409);
    } else {
      const { error } = await sb.from('asaas_cobrancas').insert({
        mensalidade_id: mensalidadeId,
        escolinha_id: escolinhaId,
        asaas_id: `reserva:${crypto.randomUUID()}`,
        status: 'RESERVADA',
        valor_centavos: valorCentavos,
        vencimento,
        atualizada_em: agora,
      });
      if (error?.code === '23505') return erro(OCUPADA, 409);
      if (error) throw new Error(`reservar: ${error.code} ${error.message}`);
    }

    // devolve a linha ao que era, para o próximo clique poder tentar
    const liberar = async () => {
      const tabela = sb.from('asaas_cobrancas');
      const { error } = existente
        ? await tabela
          .update({ status: existente.status, atualizada_em: new Date().toISOString() })
          .eq('mensalidade_id', mensalidadeId).eq('status', 'RESERVADA')
        : await tabela.delete().eq('mensalidade_id', mensalidadeId).eq('status', 'RESERVADA');
      if (error) console.error('cobrança: não liberou a reserva', { mensalidadeId, codigo: error.code });
    };

    try {
      /* O que o Asaas já tem desta mensalidade. Cobre a chamada que criou
         lá e caiu antes de gravar aqui. */
      const lista = await asaas.chamar(`/payments?externalReference=${mensalidadeId}&limit=100`);
      const noAsaas = ((lista?.data ?? []) as Record<string, any>[]).filter((p) => !p.deleted);

      /* A cobrança anterior já foi paga e o aviso ainda não chegou: outra
         agora faria o pai pagar duas vezes. */
      const anterior = noAsaas.find((p) => p.id === existente?.asaas_id);
      if (anterior && EM_PAGAMENTO.includes(anterior.status) && !EM_PAGAMENTO.includes(existente!.status)) {
        await liberar();
        return erro('Já há um pagamento desta cobrança sendo processado.', 409);
      }

      let cobranca: Record<string, any> | undefined;
      for (const p of noAsaas.filter((x) => APAGAVEL.includes(x.status))) {
        if (!cobranca && emCentavos(p.value) === valorCentavos && p.dueDate === vencimento) {
          cobranca = p;
        } else {
          // desatualizada: sai antes da nova, para não ficarem duas pagáveis
          await asaas.chamar(`/payments/${p.id}`, { metodo: 'DELETE' });
        }
      }

      if (!cobranca) {
        let clienteId = cadastro.asaas_customer_id;
        if (!clienteId) {
          const cliente = await asaas.chamar('/customers', {
            metodo: 'POST',
            corpo: {
              name: (typeof nome === 'string' && nome.trim() ? nome.trim() : responsavel.nome).slice(0, 100),
              cpfCnpj: cadastro.cpf,
              mobilePhone: soDigitos(responsavel.telefone ?? '') || undefined,
              email: responsavel.email ?? undefined,
              externalReference: responsavel.id,
              // quem avisa é o link da escolinha, não o Asaas
              notificationDisabled: true,
            },
          });
          clienteId = cliente.id;
          conferir('asaas_customer_id', await sb
            .from('responsaveis_cobranca')
            .update({ asaas_customer_id: clienteId })
            .eq('responsavel_id', responsavel.id));
        }

        /* Em dia: valor e vencimento originais, com desconto, multa e juros
           da escolinha — o Asaas aplica as mesmas regras do banco. Vencida:
           o valor já vem com tudo, e repetir as regras cobraria duas vezes. */
        cobranca = await asaas.chamar('/payments', {
          metodo: 'POST',
          corpo: {
            customer: clienteId,
            billingType: 'UNDEFINED',
            value: emReais(valorCentavos),
            dueDate: vencimento,
            description:
              mensalidade.tipo === 'avulsa'
                ? `${mensalidade.descricao ?? 'Cobrança'} — ${aluno.nome}`
                : `Mensalidade ${mensalidade.competencia.slice(5, 7)}/${mensalidade.competencia.slice(0, 4)} — ${aluno.nome}`,
            externalReference: mensalidade.id,
            discount: !vencida && mensalidade.desconto_centavos > 0
              ? {
                  value: emReais(mensalidade.desconto_centavos),
                  dueDateLimitDays: mensalidade.desconto_dias,
                  type: 'FIXED',
                }
              : undefined,
            fine: !vencida && Number(mensalidade.multa_percentual) > 0
              ? { value: Number(mensalidade.multa_percentual), type: 'PERCENTAGE' }
              : undefined,
            interest: !vencida && Number(mensalidade.juros_mes_percentual) > 0
              ? { value: Number(mensalidade.juros_mes_percentual) }
              : undefined,
          },
        });
      }

      let pix: string | null = null;
      try {
        const qr = await asaas.chamar(`/payments/${cobranca!.id}/pixQrCode`);
        pix = qr?.payload ?? null;
      } catch {
        // nem toda conta tem Pix habilitado; boleto e cartão seguem valendo
      }

      const nova = {
        asaas_id: cobranca!.id,
        status: cobranca!.status ?? 'PENDING',
        valor_centavos: emCentavos(cobranca!.value),
        vencimento: cobranca!.dueDate,
        invoice_url: cobranca!.invoiceUrl ?? null,
        boleto_url: cobranca!.bankSlipUrl ?? null,
        pix_payload: pix,
        atualizada_em: new Date().toISOString(),
      };
      conferir('gravar cobrança', await sb
        .from('asaas_cobrancas').update(nova).eq('mensalidade_id', mensalidadeId)
        .select('mensalidade_id').single());

      /* Baixa manual ou cancelamento enquanto a cobrança nascia: o
         asaas-cancelar não teria o que apagar, então apaga aqui. */
      const atual = conferir('mensalidades', await sb
        .from('mensalidades').select('status').eq('id', mensalidadeId).maybeSingle());
      if (atual?.status !== 'aberta') {
        await asaas.chamar(`/payments/${nova.asaas_id}`, { metodo: 'DELETE' });
        conferir('marcar apagada', await sb
          .from('asaas_cobrancas')
          .update({ status: 'DELETED', atualizada_em: new Date().toISOString() })
          .eq('mensalidade_id', mensalidadeId));
        return erro('Esta cobrança não está em aberto.', 409);
      }

      return resposta(nova);
    } catch (e) {
      await liberar();
      throw e;
    }
  } catch (e) {
    const mensagem = (e as Error).message;
    console.error('cobrança: falhou', { escolinhaId, mensalidadeId, falha: mensagem });
    if (escolinhaId) await anotarErro(sb, escolinhaId, mensagem);
    return erro(FALHOU, 502);
  }
});
