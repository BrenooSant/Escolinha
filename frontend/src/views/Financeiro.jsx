import { useMemo, useState } from 'react';
import {
  Alerta, Btn, Confirmar, Espera, Field, Input, Panel, Select, Sheet,
  SheetFoot, Tag, Tile, Vazio, useToast,
} from '../ui.jsx';
import { PageHead } from '../Shell.jsx';
import { useAcao, useContas, useLancamentos, useMensalidades, usePainel, useTurmas } from '../hooks/dados.js';
import { useSessao } from '../estado/Sessao.jsx';
import * as apiFinanceiro from '../api/financeiro.js';
import {
  brl, brlCurto, dataBR, dataCurta, deCentavos, hojeISO, mesCurto, mesExtenso, paraCentavos, paraData,
} from '../lib/format.js';
import { exportarCSV } from '../lib/csv.js';

const CATEGORIAS_SAIDA = ['Estrutura', 'Material', 'Competição', 'Pessoal', 'Transporte', 'Outros'];
const CATEGORIAS_ENTRADA = ['Mensalidade', 'Uniforme', 'Evento', 'Patrocínio', 'Outros'];

/* Seletor do período. "Mês" é o uso do dia a dia — as setas andam de mês
   em mês, e "Hoje" volta para o corrente. "Período" é para o que não cabe
   num mês: um semestre, ou a temporada inteira. */
function Periodo({ modo, setModo, mes, setMes, de, setDe, ate, setAte }) {
  const hoje = hojeISO().slice(0, 7);
  const andar = (passo) => setMes(recuarMeses(mes, -passo));

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-2.5">
      <div className="flex rounded-lg bg-surface2 p-0.5">
        {[['mes', 'Mês'], ['periodo', 'Período']].map(([valor, rotulo]) => (
          <button
            key={valor}
            onClick={() => setModo(valor)}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              modo === valor ? 'bg-surface text-ink shadow-sm' : 'text-ink3 hover:text-ink2'
            }`}
          >
            {rotulo}
          </button>
        ))}
      </div>

      {modo === 'mes' ? (
        <div className="flex flex-1 items-center gap-2">
          <button
            onClick={() => andar(-1)}
            aria-label="Mês anterior"
            className="grid size-9 place-items-center rounded-lg border border-line text-ink2 transition hover:bg-surface2"
          >
            ‹
          </button>
          <Input
            type="month"
            value={mes}
            max={hoje}
            onChange={(e) => e.target.value && setMes(e.target.value)}
            className="!min-h-9 max-w-[11rem] flex-1 !py-1.5 text-[13px]"
          />
          <button
            onClick={() => andar(1)}
            disabled={mes >= hoje}
            aria-label="Próximo mês"
            className="grid size-9 place-items-center rounded-lg border border-line text-ink2 transition hover:bg-surface2 disabled:opacity-35 disabled:hover:bg-transparent"
          >
            ›
          </button>
          {mes !== hoje && (
            <button onClick={() => setMes(hoje)} className="text-xs font-semibold text-accent">
              Hoje
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <Input
            type="date"
            value={de}
            max={ate || undefined}
            onChange={(e) => setDe(e.target.value)}
            className="!min-h-9 max-w-[10.5rem] flex-1 !py-1.5 text-[13px]"
          />
          <span className="text-xs text-ink3">até</span>
          <Input
            type="date"
            value={ate}
            min={de || undefined}
            onChange={(e) => setAte(e.target.value)}
            className="!min-h-9 max-w-[10.5rem] flex-1 !py-1.5 text-[13px]"
          />
        </div>
      )}
    </div>
  );
}

/* Datas em 'AAAA-MM' e 'AAAA-MM-DD', montadas na mão: new Date('2026-09-01')
   é meia-noite em UTC e volta dia 31/08 no Brasil. */
const primeiroDia = (mes) => `${mes}-01`;

const ultimoDia = (mes) => {
  const [a, m] = mes.split('-').map(Number);
  return `${mes}-${String(new Date(a, m, 0).getDate()).padStart(2, '0')}`;
};

const recuarMeses = (mes, quantos) => {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1 - quantos, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function Financeiro() {
  const toast = useToast();
  const { escolinhaId } = useSessao();
  const painel = usePainel();
  const turmas = useTurmas();
  const [novo, setNovo] = useState(false);
  const [editando, setEditando] = useState(null);
  /* A soma usa o período inteiro; a lista mostra de 40 em 40. */
  const [mostrados, setMostrados] = useState(40);
  const [apagando, setApagando] = useState(null);

  /* O caixa nasce no mês corrente, mas o professor precisa olhar para
     trás — fechar o mês passado, conferir o semestre. Dois modos: pular
     de mês em mês, ou marcar um intervalo qualquer. */
  const [modo, setModo] = useState('mes');
  const [mes, setMes] = useState(() => hojeISO().slice(0, 7));
  const [de, setDe] = useState(() => primeiroDia(hojeISO().slice(0, 7)));
  const [ate, setAte] = useState(hojeISO);

  const periodo = useMemo(
    () => (modo === 'mes' ? { de: primeiroDia(mes), ate: ultimoDia(mes) } : { de, ate }),
    [modo, mes, de, ate]
  );

  /* A competência das mensalidades é sempre um mês. Num intervalo solto,
     vale a do mês em que ele termina. */
  const competencia = primeiroDia(modo === 'mes' ? mes : (ate || hojeISO()).slice(0, 7));

  /* Seis meses até o fim do período alimentam o gráfico; o segundo
     intervalo é o do período em si, que move os cartões e a lista. */
  const inicioSerie = useMemo(() => primeiroDia(recuarMeses(periodo.ate.slice(0, 7), 5)), [periodo.ate]);

  const daSerie = useLancamentos(inicioSerie, periodo.ate);
  const lancamentos = useLancamentos(periodo.de, periodo.ate);
  const mensalidades = useMensalidades(competencia);

  const serie = useMemo(() => {
    const mapa = new Map();
    for (let i = 5; i >= 0; i--) {
      const m = recuarMeses(periodo.ate.slice(0, 7), i);
      mapa.set(m, { mes: primeiroDia(m), entrada: 0, saida: 0 });
    }
    for (const l of daSerie.data ?? []) {
      const item = mapa.get(l.data.slice(0, 7));
      if (!item) continue;
      if (l.tipo === 'entrada') item.entrada += l.valor_centavos;
      else item.saida += l.valor_centavos;
    }
    return [...mapa.values()];
  }, [daSerie.data, periodo.ate]);

  /* As barras são empilhadas, então o teto tem de ser o maior TOTAL do
     mês. Com o maior segmento isolado, entrada + saída passava de 100% e
     o flex encolhia as duas para caber — toda barra saía do mesmo
     tamanho, e o gráfico virava proporção em vez de valor. */
  const teto = Math.max(...serie.map((s) => s.entrada + s.saida), 1);

  /* Os totais saem dos lançamentos do período. Os do painel são sempre
     do mês corrente e mentiriam ao olhar para trás. */
  const totais = useMemo(() => {
    let entradas = 0;
    let saidas = 0;
    for (const l of lancamentos.data ?? []) {
      if (l.tipo === 'entrada') entradas += l.valor_centavos;
      else saidas += l.valor_centavos;
    }
    return { entradas, saidas, saldo: entradas - saidas };
  }, [lancamentos.data]);

  const aReceber = useMemo(() => {
    const abertas = (mensalidades.data ?? []).filter((m) => m.status === 'aberta');
    return { total: abertas.reduce((s, m) => s + m.valor_centavos, 0), quantas: abertas.length };
  }, [mensalidades.data]);

  const gerar = useAcao(() => apiFinanceiro.gerarDoMes(escolinhaId, competencia), {
    sucesso: (n) =>
      toast(n > 0 ? `${n} mensalidade${n > 1 ? 's' : ''} gerada${n > 1 ? 's' : ''}` : 'Todas as mensalidades do mês já existiam'),
  });

  const apagar = useAcao(() => apiFinanceiro.apagarLancamento(apagando.id), {
    sucesso: () => { toast('Lançamento removido'); setApagando(null); },
  });

  if (painel.data === undefined) return <Espera de={painel} linhas={6} />;

  /* Sem o dado, traço — zero seria afirmar que não entrou nada. */
  const temCaixa = lancamentos.data !== undefined;
  const temMensalidades = mensalidades.data !== undefined;

  const exportar = () => {
    exportarCSV(
      modo === 'mes' ? `caixa-${mes}.csv` : `caixa-${periodo.de}-a-${periodo.ate}.csv`,
      ['Data', 'Descrição', 'Tipo', 'Categoria', 'Valor'],
      (lancamentos.data ?? []).map((l) => [
        dataCurta(l.data), l.descricao, l.tipo, l.categoria || '',
        (l.tipo === 'saida' ? '-' : '') + (l.valor_centavos / 100).toFixed(2).replace('.', ','),
      ])
    );
    toast('Caixa exportado');
  };

  return (
    <>
      <PageHead
        titulo="Financeiro"
        sub={
          modo === 'mes'
            ? `Caixa de ${mesExtenso(primeiroDia(mes))}`
            : `Caixa de ${dataCurta(periodo.de)} a ${dataCurta(periodo.ate)}`
        }
      >
        <Btn variante="ghost" onClick={exportar} disabled={!temCaixa}>Exportar CSV</Btn>
        <Btn onClick={() => setNovo(true)}>+ Lançamento</Btn>
      </PageHead>

      <Periodo
        modo={modo} setModo={setModo}
        mes={mes} setMes={setMes}
        de={de} setDe={setDe}
        ate={ate} setAte={setAte}
      />

      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        <Tile rotulo="Entradas" valor={temCaixa ? brlCurto(totais.entradas) : '—'} nota="mensalidades e outras receitas" cor="text-ok" />
        <Tile rotulo="Saídas" valor={temCaixa ? brlCurto(totais.saidas) : '—'} nota="campo, material, arbitragem" />
        <Tile
          rotulo="Saldo"
          valor={temCaixa ? brlCurto(totais.saldo) : '—'}
          cor={totais.saldo < 0 ? 'text-bad' : ''}
          nota={!temCaixa ? 'sem dados' : totais.saldo < 0 ? 'no vermelho' : 'no azul'}
        />
        <Tile
          rotulo="A receber"
          valor={temMensalidades ? brlCurto(aReceber.total) : '—'}
          nota={temMensalidades ? `${aReceber.quantas} mensalidade${aReceber.quantas === 1 ? '' : 's'} em aberto` : 'sem dados'}
          alerta
        />
      </div>

      <Contas onEditar={setEditando} onApagar={setApagando} onNova={() => setNovo(true)} />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr] lg:items-start">
        <Panel titulo="Entradas x saídas" extra={<Tag>6 meses até {mesCurto(periodo.ate)}</Tag>} corpo>
          {daSerie.data === undefined ? (
            <Espera de={daSerie} linhas={2} className="!p-0" />
          ) : (
            <>
              <div className="grid h-44 grid-cols-6 items-end gap-2 pt-2 sm:gap-3.5">
                {serie.map((s) => (
                  <div key={s.mes} className="flex h-full flex-col justify-end gap-1.5 text-center">
                    <b className="tnum text-[11px] font-semibold text-ink2">
                      {(s.entrada / 100000).toFixed(1)}
                    </b>
                    {/* shrink-0: sem isso o flex encolhe as duas barras para
                        caber na coluna, e todo mês sai da mesma altura. */}
                    <span className="flex h-full flex-col justify-end gap-0.5">
                      <i className="block shrink-0 rounded-t-sm bg-accent" style={{ height: `${(s.entrada / teto) * 100}%` }} />
                      <i className="block shrink-0 rounded-b-sm bg-ink3/40" style={{ height: `${(s.saida / teto) * 100}%` }} />
                    </span>
                    <span className="text-[11px] tracking-wide text-ink3 uppercase">{mesCurto(s.mes)}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3.5 flex gap-4 text-xs text-ink3">
                <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-xs bg-accent" />Entradas</span>
                <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-xs bg-ink3/40" />Saídas</span>
                <span className="ml-auto">valores em R$ mil</span>
              </div>
            </>
          )}
        </Panel>

        <Panel titulo="Últimos lançamentos" extra={<Tag>{lancamentos.data?.length ?? '—'}</Tag>}>
          {!temCaixa ? (
            <Espera de={lancamentos} linhas={5} />
          ) : lancamentos.data.length ? (
            <>
            <ul className="max-h-96 overflow-y-auto">
              {lancamentos.data.slice(0, mostrados).map((l) => (
                <li key={l.id} className="group flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
                  {/* mensalidade não se edita aqui: ela vem da baixa do pagamento */}
                  <button
                    onClick={() => !l.mensalidade_id && setEditando(l)}
                    disabled={Boolean(l.mensalidade_id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
                  >
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13px] font-semibold">{l.descricao}</b>
                      <small className="text-xs text-ink3">
                        {dataCurta(l.data)}{l.categoria ? ` · ${l.categoria}` : ''}
                      </small>
                    </span>
                    <span className={`tnum shrink-0 text-[13px] font-semibold ${l.tipo === 'entrada' ? 'text-ok' : 'text-ink2'}`}>
                      {l.tipo === 'entrada' ? '+ ' : '− '}{brl(l.valor_centavos)}
                    </span>
                  </button>
                  {!l.mensalidade_id && (
                    <button
                      onClick={() => setApagando(l)}
                      title="Apagar lançamento"
                      aria-label={`Apagar ${l.descricao}`}
                      className="-mr-3 grid size-11 shrink-0 place-items-center text-ink3 transition hover:text-bad lg:opacity-0 lg:group-hover:opacity-100"
                    >
                      ✕
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {lancamentos.data.length > mostrados && (
              <div className="border-t border-line p-3 text-center">
                <Btn variante="ghost" onClick={() => setMostrados((n) => n + 40)}>
                  Ver mais ({lancamentos.data.length - mostrados})
                </Btn>
              </div>
            )}
            </>
          ) : (
            <Vazio icone="🧾" titulo="Caixa vazio" texto="Registre aluguel do campo, compra de material e outras receitas.">
              <Btn variante="ghost" onClick={() => setNovo(true)}>+ Lançamento</Btn>
            </Vazio>
          )}
        </Panel>
      </div>

      <Panel
        className="mt-4"
        titulo="Mensalidades por turma"
        extra={
          <Btn variante="ghost" className="!min-h-8 !px-3 !text-xs" onClick={() => gerar.mutate()} carregando={gerar.isPending}>
            Gerar as do mês
          </Btn>
        }
      >
        {!temMensalidades || turmas.data === undefined ? (
          <Espera de={[mensalidades, turmas]} linhas={4} />
        ) : !mensalidades.data.length ? (
          <Vazio
            icone="💸"
            titulo="Nenhuma mensalidade neste mês"
            texto="Gere as mensalidades do mês para acompanhar quem pagou e quem falta."
          >
            <Btn onClick={() => gerar.mutate()} carregando={gerar.isPending}>Gerar mensalidades</Btn>
          </Vazio>
        ) : (
          <ul>
            {(turmas.data ?? []).map((t) => {
              // só mensalidade: avulsa (uniforme, taxa) não é "atleta da turma"
              const dela = mensalidades.data.filter(
                (m) => m.turma_nome === t.nome && m.tipo === 'mensalidade' && m.status !== 'cancelada'
              );
              if (!dela.length) return null;
              const pagas = dela.filter((m) => m.status === 'paga');
              const totalPago = pagas.reduce((s, m) => s + (m.valor_pago_centavos ?? m.valor_centavos), 0);
              const total = dela.reduce((s, m) => s + m.valor_centavos, 0);
              return (
                <li key={t.id} className="border-b border-line px-4 py-3 last:border-b-0">
                  <div className="flex items-center justify-between gap-3">
                    <b className="text-[13px] font-semibold">{t.nome}</b>
                    <span className="tnum text-[13px]">
                      <b>{brl(totalPago)}</b>
                      <span className="text-ink3"> de {brl(total)}</span>
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink3">
                    <span className="tnum">{brl(t.mensalidade_centavos)} · {dela.length} atletas</span>
                    <Tag tom="ok">{pagas.length} pagas</Tag>
                    <Tag tom={dela.length - pagas.length ? 'warn' : 'ok'}>
                      {dela.length - pagas.length} em aberto
                    </Tag>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <FormLancamento
        key={editando?.id ?? 'novo'}
        aberto={novo || Boolean(editando)}
        lancamento={editando}
        onFechar={() => { setNovo(false); setEditando(null); }}
      />

      <Confirmar
        aberto={Boolean(apagando)}
        titulo="Apagar lançamento?"
        texto={apagando ? `"${apagando.descricao}" sai do caixa do mês.` : ''}
        rotulo="Apagar"
        carregando={apagar.isPending}
        onConfirmar={() => apagar.mutate()}
        onFechar={() => setApagando(null)}
      />
    </>
  );
}

function FormLancamento({ aberto, lancamento, onFechar }) {
  const toast = useToast();
  const { escolinhaId } = useSessao();
  const [tipo, setTipo] = useState(lancamento?.tipo ?? 'saida');
  const [pago, setPago] = useState(lancamento?.pago ?? true);
  const [erro, setErro] = useState(null);
  const editando = Boolean(lancamento);

  const salvar = useAcao(
    (dados) =>
      editando
        ? apiFinanceiro.salvarLancamento(lancamento.id, dados)
        : apiFinanceiro.criarLancamento(escolinhaId, dados),
    { silencioso: true, sucesso: () => { toast(editando ? 'Lançamento atualizado' : 'Lançamento registrado'); onFechar(); } }
  );

  const enviar = (e) => {
    e.preventDefault();
    setErro(null);
    const f = new FormData(e.currentTarget);
    const centavos = paraCentavos(f.get('valor'));
    if (centavos <= 0) return setErro('Informe um valor maior que zero.');

    // pendente: a data do caixa acompanha o vencimento até ser paga
    const vencimento = pago ? null : f.get('vencimento');
    salvar.mutate(
      {
        descricao: f.get('descricao').trim(),
        tipo,
        valor_centavos: centavos,
        data: pago ? f.get('data') : vencimento,
        categoria: f.get('categoria'),
        pago,
        vencimento,
        recorrente: !pago && f.get('recorrente') === 'on',
      },
      { onError: (err) => setErro(err.message) }
    );
  };

  return (
    <Sheet aberto={aberto} onFechar={onFechar} rotulo={editando ? 'Editar lançamento' : 'Novo lançamento'}>
      <header className="px-4 pt-4 sm:px-5 sm:pt-5">
        <h3 className="text-lg sm:text-xl">{editando ? 'Editar lançamento' : 'Novo lançamento'}</h3>
        <p className="mt-1 text-[13px] text-ink3">
          As mensalidades pagas entram sozinhas — aqui vão as outras contas. Deixe como pendente o que
          ainda vai vencer.
        </p>
      </header>

      <form onSubmit={enviar} className="flex min-h-0 flex-1 flex-col">
        <div className="grid flex-1 grid-cols-1 gap-3 overflow-y-auto p-4 sm:grid-cols-2 sm:px-5">
          <div className="col-span-full flex gap-0.5 rounded-xl bg-surface2 p-1">
            {[['saida', 'Saída'], ['entrada', 'Entrada']].map(([v, rot]) => (
              <button
                key={v}
                type="button"
                onClick={() => setTipo(v)}
                className={`min-h-10 flex-1 rounded-lg text-[13px] font-semibold transition ${
                  tipo === v ? 'bg-surface text-ink shadow-sm' : 'text-ink2'
                }`}
              >
                {rot}
              </button>
            ))}
          </div>

          <Field label="Descrição" className="sm:col-span-2">
            <Input name="descricao" required minLength={2} defaultValue={lancamento?.descricao ?? ''} placeholder="Aluguel do campo" />
          </Field>
          <Field label="Valor">
            <Input
              name="valor"
              required
              inputMode="decimal"
              defaultValue={lancamento ? deCentavos(lancamento.valor_centavos) : ''}
              placeholder="900,00"
            />
          </Field>
          <label className="col-span-full flex items-center gap-2.5 text-[13px] text-ink2">
            <input
              type="checkbox"
              checked={pago}
              onChange={(e) => setPago(e.target.checked)}
              className="size-4 accent-accent"
            />
            {tipo === 'saida' ? 'Já foi pago' : 'Já foi recebido'}
          </label>
          {pago ? (
            <Field label={tipo === 'saida' ? 'Pago em' : 'Recebido em'}>
              <Input type="date" name="data" required defaultValue={lancamento?.pago ? lancamento.data : hojeISO()} />
            </Field>
          ) : (
            <>
              <Field label="Vence em">
                <Input type="date" name="vencimento" required defaultValue={lancamento?.vencimento ?? hojeISO()} />
              </Field>
              <label className="col-span-full flex items-center gap-2.5 text-[13px] text-ink2">
                <input
                  type="checkbox"
                  name="recorrente"
                  defaultChecked={lancamento?.recorrente ?? false}
                  className="size-4 accent-accent"
                />
                Repete todo mês — ao pagar, a do mês seguinte já fica lançada
              </label>
            </>
          )}
          <Field label="Categoria" className="sm:col-span-2">
            <Select name="categoria" defaultValue={lancamento?.categoria ?? (tipo === 'saida' ? 'Estrutura' : 'Uniforme')}>
              {(tipo === 'saida' ? CATEGORIAS_SAIDA : CATEGORIAS_ENTRADA).map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <div className="col-span-full"><Alerta>{erro}</Alerta></div>
        </div>

        <SheetFoot>
          <Btn type="button" variante="ghost" onClick={onFechar}>Cancelar</Btn>
          <Btn type="submit" carregando={salvar.isPending}>{editando ? 'Salvar' : 'Registrar'}</Btn>
        </SheetFoot>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- */
/* Contas a pagar e a receber: o que foi combinado e ainda não saiu nem
   entrou. Fica fora do caixa até o gestor marcar como pago. */
function Contas({ onEditar, onApagar, onNova }) {
  const toast = useToast();
  const contas = useContas();
  const hoje = hojeISO();

  const pagar = useAcao((c) => apiFinanceiro.pagarConta(c.id), {
    sucesso: (proxima, c) =>
      toast(
        `${c.tipo === 'saida' ? 'Pagamento' : 'Recebimento'} registrado no caixa` +
          (proxima ? ' — a do mês que vem já está lançada' : '')
      ),
  });

  if (contas.data === undefined) return <Panel titulo="Contas a pagar e receber" className="mb-4"><Espera de={contas} linhas={2} /></Panel>;
  const lista = contas.data;
  const aPagar = lista.filter((c) => c.tipo === 'saida').reduce((t, c) => t + c.valor_centavos, 0);
  const aReceber = lista.filter((c) => c.tipo === 'entrada').reduce((t, c) => t + c.valor_centavos, 0);

  return (
    <Panel
      titulo="Contas a pagar e receber"
      className="mb-4"
      extra={<Btn variante="ghost" className="!min-h-8 !px-3 !text-xs" onClick={onNova}>+ Conta</Btn>}
    >
      {!lista.length ? (
        <p className="px-4 py-3.5 text-[13px] text-ink3">
          Nada pendente. Lance o aluguel do campo, o salário do auxiliar ou um patrocínio que vai entrar
          como pendente, com o vencimento — o painel avisa quando vencer.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line px-4 py-2.5 text-xs text-ink3">
            <span>A pagar <b className="tnum text-ink">{brl(aPagar)}</b></span>
            <span>A receber <b className="tnum text-ok">{brl(aReceber)}</b></span>
          </div>
          <ul>
            {lista.map((c) => {
              const dias = Math.round((paraData(c.vencimento) - paraData(hoje)) / 864e5);
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 last:border-b-0">
                  <button onClick={() => onEditar(c)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13px] font-semibold">{c.descricao}</b>
                      <small className="text-xs text-ink3">
                        vence {dataBR(c.vencimento)}
                        {c.recorrente ? ' · todo mês' : ''}
                        {c.categoria ? ` · ${c.categoria}` : ''}
                      </small>
                    </span>
                    <span className={`tnum shrink-0 text-[13px] font-semibold ${c.tipo === 'entrada' ? 'text-ok' : 'text-ink2'}`}>
                      {c.tipo === 'entrada' ? '+ ' : '− '}{brl(c.valor_centavos)}
                    </span>
                  </button>
                  <div className="flex w-full items-center gap-2 sm:w-auto">
                    {dias < 0 ? (
                      <Tag tom="bad">venceu há {-dias} dia{dias < -1 ? 's' : ''}</Tag>
                    ) : dias === 0 ? (
                      <Tag tom="warn">vence hoje</Tag>
                    ) : (
                      <Tag>em {dias} dia{dias > 1 ? 's' : ''}</Tag>
                    )}
                    <span className="flex-1" />
                    <button
                      onClick={() => onApagar(c)}
                      className="grid size-11 shrink-0 place-items-center text-ink3 transition hover:text-bad"
                      aria-label={`Apagar ${c.descricao}`}
                    >
                      ✕
                    </button>
                    <Btn
                      variante="ghost"
                      className="!min-h-9 !text-xs"
                      onClick={() => pagar.mutate(c)}
                      carregando={pagar.isPending && pagar.variables?.id === c.id}
                    >
                      {c.tipo === 'saida' ? 'Paguei' : 'Recebi'}
                    </Btn>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}
