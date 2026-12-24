import { useMemo, useState } from 'react';
import { Btn, Chips, Espera, Jersey, Panel, Tag, Tile, Vazio, useToast } from '../ui.jsx';
import ConfirmarPagamento from './ConfirmarPagamento.jsx';
import { PageHead } from '../Shell.jsx';
import { useAcao, useAtrasos, useAvisados, useMensalidades, usePainel } from '../hooks/dados.js';
import * as apiFinanceiro from '../api/financeiro.js';
import { brl, brlCurto, dataBR, hojeISO } from '../lib/format.js';
import { exportarCSV } from '../lib/csv.js';
import { valorCobranca } from '../lib/constantes.js';
import ModalCobranca, { cobrancaDeMensalidade } from './ModalCobranca.jsx';

const ABAS = ['Atrasadas', 'A vencer', 'Pagas'];

export default function Cobrancas() {
  const toast = useToast();
  const painel = usePainel();
  const atrasos = useAtrasos();
  const [aba, setAba] = useState('Atrasadas');
  const [cobranca, setCobranca] = useState(null);
  const [confirmando, setConfirmando] = useState(null);

  const competencia = painel.data?.competencia;
  const doMes = useMensalidades(competencia);
  const hoje = hojeISO();

  const avisados = useAvisados();

  const baixar = useAcao((id) => apiFinanceiro.registrarPagamento(id), {
    sucesso: () => toast('Pagamento registrado — já entrou no caixa'),
  });

  const negar = useAcao((id) => apiFinanceiro.limparAviso(id), {
    sucesso: () => toast('Aviso descartado — a mensalidade voltou para a fila'),
  });

  const lista = useMemo(() => {
    if (aba === 'Atrasadas') return atrasos.data ?? [];
    const mes = doMes.data ?? [];
    if (aba === 'A vencer') return mes.filter((m) => m.status === 'aberta' && m.vencimento >= hoje);
    return mes.filter((m) => m.status === 'paga');
  }, [aba, atrasos.data, doMes.data, hoje]);

  /* As abas do mês dependem da competência que vem do painel: se ele
     falhar, é o erro dele que aparece. */
  const consulta = aba === 'Atrasadas' ? atrasos : painel.data === undefined ? painel : doMes;
  const semDados = consulta.data === undefined || consulta === painel;

  const exportar = () => {
    exportarCSV(
      `cobrancas-${aba.toLowerCase()}-${hoje}.csv`,
      ['Atleta', 'Turma', 'Responsável', 'WhatsApp', 'Vencimento', 'Dias de atraso', 'Valor', 'Lembretes'],
      lista.map((m) => [
        m.aluno_nome, m.turma_nome, m.responsavel_nome, m.responsavel_telefone,
        dataBR(m.vencimento), m.dias_atraso || 0,
        (valorCobranca(m).valor / 100).toFixed(2).replace('.', ','), m.lembretes,
      ])
    );
    toast(`${lista.length} cobranças exportadas`);
  };

  const r = painel.data;

  return (
    <>
      <PageHead
        titulo="Cobranças"
        sub={
          r
            ? r.devedores > 0
              ? `${r.devedores} responsáve${r.devedores === 1 ? 'l' : 'is'} com mensalidade vencida — ${brlCurto(r.atrasado)} em aberto`
              : 'Nenhuma mensalidade vencida. Bom trabalho.'
            : painel.isError || painel.fetchStatus === 'paused'
              ? 'Resumo indisponível agora.'
              : 'carregando…'
        }
      >
        <Btn variante="ghost" onClick={exportar} disabled={!lista.length}>Exportar CSV</Btn>
      </PageHead>

      {r && (
        <div className="mb-4 grid grid-cols-3 gap-2.5 sm:gap-3">
          <Tile rotulo="Em atraso" valor={brlCurto(r.atrasado)} nota={`${r.devedores} responsáveis`} alerta />
          <Tile rotulo="A vencer" valor={brlCurto(Math.max(r.aberto - r.atrasado, 0))} nota="ainda no prazo" />
          <Tile rotulo="Recebido" valor={brlCurto(r.recebido)} nota={`${r.pagas} mensalidades`} cor="text-ok" />
        </div>
      )}

      {/* sem isto, uma falha aqui esconderia os avisos em silêncio */}
      {avisados.isError && avisados.data === undefined && (
        <Panel className="mb-4" titulo="Responsáveis avisaram que pagaram">
          <Espera de={avisados} />
        </Panel>
      )}

      {avisados.data?.length > 0 && (
        <Panel
          className="mb-4 !border-warn"
          titulo="Responsáveis avisaram que pagaram"
          extra={<Tag tom="warn">{avisados.data.length}</Tag>}
        >
          <p className="border-b border-line px-4 py-2.5 text-xs text-ink3">
            Confira no extrato antes de confirmar. Confirmar dá baixa e lança a entrada no caixa.
          </p>
          <ul>
            {avisados.data.map((m) => (
              <li key={m.id} className="border-b border-line p-3 last:border-b-0 sm:px-4">
                <div className="flex items-start gap-3">
                  <Jersey num={m.aluno_numero ?? '·'} />
                  <div className="min-w-0 flex-1">
                    <b className="block truncate text-[13.5px] font-semibold">
                      {m.aluno_nome}
                      {m.tipo === 'avulsa' && <span className="font-normal text-ink3"> · {m.descricao}</span>}
                    </b>
                    <small className="block text-xs text-ink3">
                      {[m.turma_nome, m.responsavel_nome].filter(Boolean).join(' · ')}
                    </small>
                    <small className="block text-xs text-ink3">
                      avisou em {dataBR(m.avisado_em)} · venceu em {dataBR(m.vencimento)}
                    </small>
                    {m.aviso_obs && (
                      <p className="mt-1.5 rounded-lg bg-surface2 px-2.5 py-1.5 text-[12px] text-ink2">
                        “{m.aviso_obs}”
                      </p>
                    )}
                  </div>
                  <ValorCobranca m={m} />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:ml-12 sm:flex">
                  <Btn onClick={() => setConfirmando(m)}>Confirmar pagamento</Btn>
                  <Btn
                    variante="ghost"
                    onClick={() => negar.mutate(m.id)}
                    carregando={negar.isPending && negar.variables === m.id}
                  >
                    Não caiu ainda
                  </Btn>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel
        titulo={<Chips opcoes={ABAS} valor={aba} onChange={setAba} />}
        extra={
          <Tag tom={aba === 'Atrasadas' ? 'bad' : aba === 'Pagas' ? 'ok' : 'warn'}>
            {semDados ? '—' : lista.length}
          </Tag>
        }
      >
        {semDados ? (
          <Espera de={consulta === painel ? [painel] : consulta} linhas={4} />
        ) : lista.length === 0 ? (
          <Vazio
            icone={aba === 'Atrasadas' ? '🎉' : aba === 'Pagas' ? '💤' : '👌'}
            titulo={
              aba === 'Atrasadas'
                ? 'Ninguém em atraso'
                : aba === 'Pagas'
                ? 'Nenhuma mensalidade paga ainda neste mês'
                : 'Nada a vencer'
            }
            texto={
              aba === 'Atrasadas'
                ? 'Todas as mensalidades vencidas foram quitadas.'
                : 'As mensalidades do mês aparecem aqui assim que forem geradas.'
            }
          />
        ) : (
          <ul>
            {lista.map((m) => (
              <li key={m.id} className="border-b border-line p-3 last:border-b-0 sm:px-4">
                <div className="flex items-start gap-3">
                  <Jersey num={m.aluno_numero ?? '·'} />
                  <div className="min-w-0 flex-1">
                    <b className="block truncate text-[13.5px] font-semibold">
                      {m.aluno_nome}
                      {m.tipo === 'avulsa' && <span className="font-normal text-ink3"> · {m.descricao}</span>}
                    </b>
                    <small className="block text-xs text-ink3">
                      {[m.turma_nome, m.responsavel_nome].filter(Boolean).join(' · ')}
                    </small>
                    {m.responsavel_telefone && (
                      <small className="tnum block text-xs text-ink3">{m.responsavel_telefone}</small>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {m.dias_atraso > 0 ? (
                        <Tag tom={m.dias_atraso > 14 ? 'bad' : 'warn'}>{m.dias_atraso} dias</Tag>
                      ) : m.status === 'paga' ? (
                        <Tag tom="ok">paga em {dataBR(m.pago_em)}</Tag>
                      ) : (
                        <Tag tom="warn">vence {dataBR(m.vencimento)}</Tag>
                      )}
                      {m.dias_atraso > 0 && (
                        <span className="text-[11px] text-ink3">venceu em {dataBR(m.vencimento)}</span>
                      )}
                      {m.avisado_em && (
                        <Tag tom="warn">responsável avisou que pagou</Tag>
                      )}
                      {m.lembretes > 0 && (
                        <span className="text-[11px] text-ink3">
                          {m.lembretes} lembrete{m.lembretes > 1 ? 's' : ''} enviado{m.lembretes > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                  <ValorCobranca m={m} />
                </div>

                {m.status === 'aberta' && (
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:ml-12 sm:flex">
                    <Btn variante="ghost" onClick={() => setCobranca(cobrancaDeMensalidade(m))}>
                      Enviar lembrete
                    </Btn>
                    <Btn
                      variante="ghost"
                      onClick={() => (m.avisado_em ? setConfirmando(m) : baixar.mutate(m.id))}
                      carregando={baixar.isPending && baixar.variables === m.id}
                    >
                      Marcar como paga
                    </Btn>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {aba === 'Atrasadas' && lista.length > 0 && (
        <p className="mt-2.5 px-1 text-xs text-ink3">
          O lembrete abre o WhatsApp do responsável com a mensagem pronta — e fica registrado aqui,
          para você saber quem já foi cobrado.
        </p>
      )}

      {cobranca && <ModalCobranca cobranca={cobranca} onFechar={() => setCobranca(null)} />}
      {confirmando && (
        <ConfirmarPagamento
          key={confirmando.id}
          mensalidade={confirmando}
          onFechar={() => setConfirmando(null)}
        />
      )}
    </>
  );
}

/* Valor de hoje, com a explicação quando mudou (multa, desconto). */
function ValorCobranca({ m }) {
  const { valor, nota } = valorCobranca(m);
  return (
    <div className="shrink-0 text-right">
      <b className="tnum block text-[15px]">{brl(valor)}</b>
      {nota && <small className="block max-w-32 text-[11px] leading-tight text-ink3">{nota}</small>}
    </div>
  );
}
