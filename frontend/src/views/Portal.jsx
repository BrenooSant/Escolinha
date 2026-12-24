import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Alerta, Btn, Carregando, Erro, Field, Input, Jersey, Sheet, SheetFoot, Tag, Textarea, useToast } from '../ui.jsx';
import { AvisoDePrivacidade } from './Juridico.jsx';
import { FalarComEscolinha } from './Matricula.jsx';
import * as apiPortal from '../api/portal.js';
import { brl, corFreq, dataBR, dataCurta, diaDaSemana, hora } from '../lib/format.js';
import { tituloCobranca, valorCobranca } from '../lib/constantes.js';
import { pixCopiaECola } from '../lib/pix.js';
import * as apiAsaas from '../api/asaas.js';
import { cpfValido, mascaraDocumento, soDigitos } from '../lib/documento.js';
import * as apiContrato from '../api/contrato.js';

/* Página do responsável. Sem login: tudo sai do token que está no link,
   e o servidor só devolve os filhos daquele responsável. Só leitura,
   com uma exceção — avisar que pagou. */
export default function Portal() {
  const { token } = useParams();
  const [dados, setDados] = useState(undefined);
  const [avisando, setAvisando] = useState(null);
  const [pagando, setPagando] = useState(null);
  const [assinando, setAssinando] = useState(null);

  const [falha, setFalha] = useState(null);
  const toast = useToast();
  const naTela = useRef(false);

  /* `null` do banco é link que não vale. Exceção é rede: na abertura mostra
     o erro; numa releitura, fica com o que já está na tela. */
  const carregar = useCallback(async () => {
    setFalha(null);
    try {
      const r = (await apiPortal.abrir(token)) ?? null;
      naTela.current = Boolean(r);
      setDados(r);
    } catch (e) {
      if (naTela.current) toast('Enviado! Só não deu para atualizar a tela — recarregue depois.');
      else setFalha(e);
    }
  }, [token, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  if (falha) {
    return (
      <Moldura titulo="Acompanhamento">
        <div className="rounded-xl border border-line bg-surface">
          <Erro erro={falha} aoTentar={carregar} />
        </div>
      </Moldura>
    );
  }

  if (dados === undefined) {
    return <div className="grid min-h-dvh place-items-center"><Carregando texto="Abrindo…" /></div>;
  }

  if (dados === null) {
    return (
      <Moldura titulo="Link indisponível">
        <div className="p-6 text-center">
          <span className="mb-3 block text-3xl" aria-hidden="true">🔒</span>
          <b className="block text-[15px]">Este link não está valendo</b>
          <p className="mx-auto mt-2 max-w-[38ch] text-[13px] text-ink3">
            Ele pode ter sido trocado pela escolinha. Peça o link novo pelo WhatsApp da escolinha.
          </p>
        </div>
      </Moldura>
    );
  }

  const { escolinha, responsavel, filhos } = dados;

  return (
    <Moldura titulo={escolinha.nome} sub={`Olá, ${responsavel.nome.split(' ')[0]}`} escolinha={escolinha}>
      {filhos.length === 0 ? (
        <p className="p-6 text-center text-[13px] text-ink3">
          Nenhum atleta ativo ligado a este cadastro.
        </p>
      ) : (
        <div className="space-y-4">
          {filhos.map((f) => (
            <Filho
              key={f.nome}
              f={f}
              escolinha={escolinha}
              responsavel={responsavel}
              onAvisar={setAvisando}
              onPagar={setPagando}
              onAssinar={setAssinando}
            />
          ))}
        </div>
      )}

      {assinando && (
        <AssinarContrato
          token={token}
          filho={assinando}
          responsavel={responsavel}
          onFechar={() => setAssinando(null)}
          onPronto={() => { setAssinando(null); carregar(); }}
        />
      )}

      {pagando && (escolinha.aceita_online ? (
        <PagarOnline
          token={token}
          escolinha={escolinha}
          mensalidade={pagando}
          onFechar={() => setPagando(null)}
          onAvisar={() => { setAvisando(pagando); setPagando(null); }}
        />
      ) : (
        <PagarPix
          escolinha={escolinha}
          mensalidade={pagando}
          onFechar={() => setPagando(null)}
          onAvisar={() => { setAvisando(pagando); setPagando(null); }}
        />
      ))}

      {avisando && (
        <AvisarPagamento
          token={token}
          mensalidade={avisando}
          onFechar={() => setAvisando(null)}
          onPronto={() => { setAvisando(null); carregar(); }}
        />
      )}
    </Moldura>
  );
}

function Filho({ f, escolinha, responsavel, onAvisar, onPagar, onAssinar }) {
  const pix = escolinha.chave_pix;
  const abertas = f.mensalidades.filter((m) => m.status === 'aberta');

  const toast = useToast();

  // o jsPDF só entra para quem de fato baixa o recibo
  const recibo = async (m) => {
    try {
      const { reciboPDF } = await import('../lib/pdf.js');
      await reciboPDF({
        escolinha,
        aluno: { nome: f.nome, turma_nome: f.turma, responsavel_nome: responsavel.nome },
        mensalidade: m,
      });
    } catch {
      toast('Não deu para gerar o recibo. Confira a internet e tente de novo.');
    }
  };

  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface">
      <header className="flex items-center gap-3.5 border-b border-line p-4">
        <Jersey num={f.numero ?? '·'} tamanho="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg">{f.nome}</h2>
          <small className="text-[12.5px] text-ink3">
            {[f.turma, f.posicao].filter(Boolean).join(' · ') || 'sem turma'}
          </small>
        </div>
      </header>

      {/* Vale a tolerância que a escolinha configurou: aparece só depois de
          alguns dias vencida, não no dia seguinte ao vencimento. */}
      {f.em_atraso && (
        <p role="alert" className="flex items-start gap-2.5 border-b border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-bad" aria-hidden="true" />
          <span>
            <b className="block font-semibold text-bad">Pagamento em atraso</b>
            <span className="text-ink2">
              Tem mensalidade vencida. Se já pagou, toque em “Já paguei” abaixo para avisar a escolinha.
            </span>
          </span>
        </p>
      )}

      {f.contrato?.status === 'pendente' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-warn/30 bg-warn/10 px-4 py-3 text-[13px]">
          <span className="min-w-0 flex-1">
            <b className="block font-semibold">Contrato de matrícula pendente</b>
            <span className="text-ink2">A escolinha pede o seu aceite. Leva um minuto.</span>
          </span>
          <Btn className="w-full !text-xs sm:w-auto" onClick={() => onAssinar(f)}>Ler e aceitar</Btn>
        </div>
      )}

      <div className="grid grid-cols-3 border-b border-line">
        {[
          ['Presença', f.frequencia != null ? `${f.frequencia}%` : '—', corFreq(f.frequencia)],
          ['Treinos', `${f.presencas}/${f.treinos}`, ''],
          ['Faltas', String(f.faltas), f.faltas > 0 ? 'text-bad' : ''],
        ].map(([rot, val, cor], i) => (
          <div key={rot} className={`px-4 py-3 ${i < 2 ? 'border-r border-line' : ''}`}>
            <span className="text-[10px] font-semibold tracking-[0.09em] text-ink3 uppercase">{rot}</span>
            <b className={`tnum block font-display text-lg leading-tight font-semibold sm:text-2xl ${cor}`}>{val}</b>
          </div>
        ))}
      </div>

      <Bloco titulo="Pagamentos">
        <ul className="-mx-4">
          {f.mensalidades.length === 0 && (
            <li className="px-4 text-[13px] text-ink3">Nenhuma cobrança lançada ainda.</li>
          )}
          {f.mensalidades.filter((m) => m.status !== 'cancelada').map((m) => {
            const { valor, nota } = valorCobranca(m);
            return (
            <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <b className="block text-[13px] font-semibold first-letter:uppercase">{tituloCobranca(m)}</b>
                <small className="block text-xs text-ink3">
                  {m.status === 'paga'
                    ? `pago em ${dataBR(m.pago_em)}`
                    : `vence em ${dataBR(m.vencimento)}`}
                </small>
                {nota && <small className="block text-xs text-ink3">{nota}</small>}
              </div>
              <b className="tnum text-[13px]">{brl(valor)}</b>
              {m.status === 'paga' ? (
                <Tag tom="ok">Quitada</Tag>
              ) : m.status === 'isenta' ? (
                <Tag>Isento</Tag>
              ) : m.avisado_em ? (
                <Tag tom="warn">Aguardando confirmação</Tag>
              ) : m.dias_atraso > 0 ? (
                <Tag tom="bad">{m.dias_atraso} dias de atraso</Tag>
              ) : (
                <Tag tom="warn">Em aberto</Tag>
              )}
              {m.status === 'aberta' && !m.avisado_em && (
                <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
                  {escolinha.aceita_online ? (
                    <Btn className="!text-xs" onClick={() => onPagar(m)}>Pagar</Btn>
                  ) : pix ? (
                    <Btn className="!text-xs" onClick={() => onPagar(m)}>Pagar com Pix</Btn>
                  ) : null}
                  <Btn
                    variante="ghost"
                    className={`!text-xs ${pix || escolinha.aceita_online ? '' : 'col-span-2'}`}
                    onClick={() => onAvisar(m)}
                  >
                    Já paguei
                  </Btn>
                </div>
              )}
              {m.status === 'paga' && (
                <Btn variante="ghost" className="w-full !text-xs sm:w-auto" onClick={() => recibo(m)}>
                  Recibo
                </Btn>
              )}
            </li>
            );
          })}
        </ul>

        {/* com pagamento online, o Pix na chave geraria baixa manual à toa */}
        {pix && !escolinha.aceita_online && abertas.length > 0 && (
          <p className="mt-3 rounded-lg bg-surface2 px-3 py-2.5 text-[12.5px] text-ink2">
            <b className="block text-[11px] tracking-[0.12em] text-ink3 uppercase">PIX da escolinha</b>
            <span className="tnum break-all">{pix}</span>
          </p>
        )}
      </Bloco>

      {f.proximos_treinos.length > 0 && (
        <Bloco titulo="Próximos treinos">
          <ul className="space-y-2">
            {f.proximos_treinos.slice(0, 5).map((t, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="w-11 shrink-0 text-center">
                  <b className="tnum block font-display text-base leading-none">{dataCurta(t.data).split('/')[0]}</b>
                  <small className="text-[10px] tracking-wide text-ink3 uppercase">
                    {diaDaSemana(t.data).slice(0, 3)}
                  </small>
                </span>
                <span className="min-w-0 text-[13px]">
                  <b className="font-semibold">{hora(t.hora)}</b>
                  {t.adversario ? (
                    <span className="text-ink2"> · amistoso vs. {t.adversario}</span>
                  ) : t.local ? (
                    <span className="text-ink2"> · {t.local}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </Bloco>
      )}

      {f.avaliacao && (
        <Bloco titulo={`Avaliação de ${dataBR(f.avaliacao.data)}`}>
          <div className="mb-2.5 flex items-baseline gap-2">
            <b className="font-display text-2xl font-semibold text-accent">{f.avaliacao.media}</b>
            <span className="text-xs text-ink3">de 5</span>
          </div>
          <ul className="space-y-2">
            {f.avaliacao.notas.map((n) => (
              <li key={n.quesito} className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink2">{n.quesito}</span>
                <span className="flex gap-0.5" aria-label={`${n.nota} de 5`}>
                  {[1, 2, 3, 4, 5].map((i) => (
                    <i key={i} className={`block size-2 rounded-full ${i <= n.nota ? 'bg-accent' : 'bg-surface2'}`} />
                  ))}
                </span>
                <b className="tnum w-3 text-right text-[12.5px]">{n.nota}</b>
              </li>
            ))}
          </ul>
        </Bloco>
      )}
    </section>
  );
}

function Bloco({ titulo, children }) {
  return (
    <div className="border-b border-line p-4 last:border-b-0">
      <span className="mb-2.5 block text-[11px] font-semibold tracking-[0.14em] text-ink3 uppercase">
        {titulo}
      </span>
      {children}
    </div>
  );
}

function AvisarPagamento({ token, mensalidade, onFechar, onPronto }) {
  const [obs, setObs] = useState('');
  const [erro, setErro] = useState(null);
  const [enviando, setEnviando] = useState(false);

  const enviar = async () => {
    setErro(null);
    setEnviando(true);
    try {
      await apiPortal.avisarPagamento(token, mensalidade.id, obs);
      onPronto();
    } catch (e) {
      setErro(e.message);
      setEnviando(false);
    }
  };

  return (
    <Sheet aberto onFechar={onFechar} largura="max-w-sm" rotulo="Avisar pagamento">
      <header className="px-5 pt-5">
        <h3 className="text-lg">Avisar que pagou</h3>
        <p className="mt-1.5 text-[13px] text-ink3">
          <b className="inline-block first-letter:uppercase">{tituloCobranca(mensalidade)}</b>,{' '}
          {brl(valorCobranca(mensalidade).valor)}. A coordenação confere no extrato e confirma —
          até lá ela fica marcada como aguardando.
        </p>
      </header>
      <div className="p-5 pt-3">
        <Textarea
          value={obs}
          onChange={(e) => setObs(e.target.value)}
          maxLength={300}
          className="min-h-20 text-[13px]"
          placeholder="Se quiser, diga como pagou — PIX no dia 5, dinheiro no treino…"
        />
        <div className="mt-3"><Alerta>{erro}</Alerta></div>
      </div>
      <SheetFoot>
        <Btn variante="ghost" onClick={onFechar}>Cancelar</Btn>
        <Btn onClick={enviar} carregando={enviando}>Avisar</Btn>
      </SheetFoot>
    </Sheet>
  );
}

function Moldura({ titulo, sub, children, escolinha }) {
  return (
    <div className="min-h-dvh bg-ground">
      <header className="bg-accent px-5 py-7 text-[#EFF6F0] sm:py-9">
        <div className="mx-auto max-w-[640px]">
          <span className="text-[11px] font-semibold tracking-[0.18em] uppercase opacity-75">
            Acompanhamento
          </span>
          <h1 className="mt-1 font-display text-3xl leading-tight font-semibold">{titulo}</h1>
          {sub && <p className="mt-1 text-sm text-[#CFE3D6]">{sub}</p>}
        </div>
      </header>
      <main className="mx-auto max-w-[640px] px-4 py-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-5">
        {children}
        <FalarComEscolinha whatsapp={escolinha?.whatsapp} />
        <p className="mt-4 text-center text-[11.5px] text-ink3">
          Este link é pessoal — mostra só os seus filhos. Não repasse.
          {escolinha && <> · <AvisoDePrivacidade escolinha={escolinha} /></>}
        </p>
      </main>
    </div>
  );
}

/* Pix copia e cola da cobrança, no valor de hoje (com o desconto se
   ainda vale, com multa se atrasou). O dinheiro cai direto na chave da
   escolinha; quem confirma é a coordenação — por isso o "Já paguei". */
function PagarPix({ escolinha, mensalidade, onFechar, onAvisar }) {
  const { valor, nota } = valorCobranca(mensalidade);
  const codigo = pixCopiaECola({
    chave: escolinha.chave_pix,
    nome: escolinha.razao_social || escolinha.nome,
    cidade: (escolinha.cidade || '').split(',')[0],
    valorCentavos: valor,
    txid: mensalidade.id,
  });
  return (
    <Sheet aberto onFechar={onFechar} largura="max-w-sm" rotulo="Pagar com Pix">
      <header className="px-5 pt-5">
        <h3 className="text-lg">Pagar com Pix</h3>
        <p className="mt-1 text-[13px] text-ink3">
          <span className="inline-block first-letter:uppercase">{tituloCobranca(mensalidade)}</span> ·{' '}
          <b className="tnum text-ink">{brl(valor)}</b>
          {nota && <span className="block text-xs">{nota}</span>}
        </p>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 pt-4">
        <Pix codigo={codigo} />
        <p className="text-center text-xs text-ink3">
          Pagou? Toque em “Já paguei” para avisar a escolinha — ela confere e confirma.
        </p>
      </div>
      <SheetFoot>
        <Btn variante="ghost" onClick={onFechar}>Fechar</Btn>
        <Btn variante="ghost" onClick={onAvisar}>Já paguei</Btn>
      </SheetFoot>
    </Sheet>
  );
}

/* Aceite do contrato pelo portal: primeiro quem aceita (nome e CPF, que
   entram no texto), depois o contrato já preenchido. O banco monta o
   texto nas duas pontas e só aceita se for o mesmo que foi lido. */
function AssinarContrato({ token, filho, responsavel, onFechar, onPronto }) {
  const [nome, setNome] = useState(responsavel.nome);
  const [cpf, setCpf] = useState('');
  const [contrato, setContrato] = useState(null);
  const [aceito, setAceito] = useState(false);
  const [erro, setErro] = useState(null);
  const [ocupado, setOcupado] = useState(false);

  const ler = async () => {
    setErro(null);
    if (nome.trim().length < 5) return setErro('Informe seu nome completo.');
    if (!cpfValido(cpf)) return setErro('CPF inválido — confira os números.');
    setOcupado(true);
    try {
      setAceito(false);
      setContrato(await apiContrato.previaPortal(token, filho.id, nome.trim(), soDigitos(cpf)));
    } catch (e) {
      setErro(e.message);
    } finally {
      setOcupado(false);
    }
  };

  const aceitar = async () => {
    setErro(null);
    setOcupado(true);
    try {
      await apiContrato.aceitarPortal(token, filho.id, nome.trim(), soDigitos(cpf), contrato.hash);
      onPronto();
    } catch (e) {
      setErro(e.message);
      if (/atualizado/i.test(e.message)) await ler();
    } finally {
      setOcupado(false);
    }
  };

  return (
    <Sheet aberto onFechar={onFechar} rotulo="Contrato de matrícula">
      <header className="px-5 pt-5">
        <h3 className="text-lg">Contrato de {filho.nome.split(' ')[0]}</h3>
        <p className="mt-1 text-[13px] text-ink3">
          {contrato ? 'Já com os seus dados. Leia até o fim antes de aceitar.' : 'Quem aceita, como responsável pelo atleta.'}
        </p>
      </header>

      {!contrato ? (
        <div className="space-y-3 px-5 py-4">
          <Field label="Seu nome completo">
            <Input value={nome} onChange={(e) => setNome(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Seu CPF">
            <Input
              value={cpf}
              inputMode="numeric"
              onChange={(e) => setCpf(e.target.value)}
              onBlur={() => setCpf((c) => mascaraDocumento(c))}
              placeholder="000.000.000-00"
            />
          </Field>
          <Alerta>{erro}</Alerta>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed whitespace-pre-wrap">
            {contrato.texto}
          </div>
          <div className="border-t border-line px-5 py-3">
            <label className="flex items-start gap-2.5 text-[13px] leading-snug">
              <input
                type="checkbox"
                checked={aceito}
                onChange={(e) => setAceito(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-accent"
              />
              <span>Li o contrato e aceito os termos, como responsável pelo atleta.</span>
            </label>
            {erro && <div className="mt-2"><Alerta>{erro}</Alerta></div>}
          </div>
        </>
      )}

      <SheetFoot>
        <Btn variante="ghost" onClick={contrato ? () => setContrato(null) : onFechar}>
          {contrato ? 'Voltar' : 'Cancelar'}
        </Btn>
        {contrato ? (
          <Btn disabled={!aceito} carregando={ocupado} onClick={aceitar}>Aceitar</Btn>
        ) : (
          <Btn carregando={ocupado} onClick={ler}>Ler o contrato</Btn>
        )}
      </SheetFoot>
    </Sheet>
  );
}

/* QR code e copia e cola, usados pelo Pix da escolinha e pelo Pix que
   vem do Asaas. O QR é desenhado a partir do próprio código. */
function Pix({ codigo }) {
  const [svg, setSvg] = useState(null);
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    let vivo = true;
    import('qrcode-generator').then(({ default: qrcode }) => {
      const qr = qrcode(0, 'M');
      qr.addData(codigo);
      qr.make();
      if (vivo) setSvg(qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }));
    });
    return () => { vivo = false; };
  }, [codigo]);

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(codigo);
      setCopiado(true);
    } catch {
      setCopiado(false);
    }
  };

  return (
    <>
      <div
        className="mx-auto aspect-square w-52 rounded-lg bg-white p-1 [&>svg]:size-full"
        aria-label="QR code do Pix"
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
      />
      <p className="text-center text-xs text-ink3">
        Abra o app do banco, escolha Pix → ler QR code, ou copie o código abaixo.
      </p>
      <p className="tnum max-h-20 overflow-y-auto rounded-lg bg-surface2 px-3 py-2 text-[11px] break-all text-ink2">
        {codigo}
      </p>
      <Btn className="w-full" onClick={copiar}>{copiado ? 'Código copiado ✓' : 'Copiar código Pix'}</Btn>
    </>
  );
}

/* Pagamento pela conta Asaas da escolinha: boleto, Pix e cartão da
   mensalidade. A cobrança só é criada quando o responsável decide
   pagar, e quem já pediu antes recebe a mesma de volta. */
function PagarOnline({ token, escolinha, mensalidade, onFechar, onAvisar }) {
  const [cobranca, setCobranca] = useState(null);
  const [precisaCpf, setPrecisaCpf] = useState(false);
  const [nome, setNome] = useState('');
  const [cpf, setCpf] = useState('');
  const [erro, setErro] = useState(null);
  const [ocupado, setOcupado] = useState(true);

  const pedir = useCallback(
    async (dados) => {
      setErro(null);
      setOcupado(true);
      try {
        const r = await apiAsaas.cobrar(token, mensalidade.id, dados);
        if (r?.precisa_cpf) {
          setPrecisaCpf(true);
          setNome((n) => n || r.nome_sugerido || '');
        } else {
          setCobranca(r.cobranca);
          setPrecisaCpf(false);
        }
      } catch (e) {
        setErro(e.message);
      } finally {
        setOcupado(false);
      }
    },
    [token, mensalidade.id]
  );

  useEffect(() => { pedir({}); }, [pedir]);

  const { valor } = valorCobranca(mensalidade);

  return (
    <Sheet aberto onFechar={onFechar} largura="max-w-sm" rotulo="Pagar">
      <header className="px-5 pt-5">
        <h3 className="text-lg">Pagar</h3>
        <p className="mt-1 text-[13px] text-ink3">
          <span className="inline-block first-letter:uppercase">{tituloCobranca(mensalidade)}</span> ·{' '}
          <b className="tnum text-ink">{brl(valor)}</b>
        </p>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5 pt-4">
        {ocupado && !cobranca && <Carregando texto="Preparando a cobrança…" />}

        {precisaCpf && !cobranca && (
          <>
            <p className="text-[13px] text-ink2">
              O banco exige o nome e o CPF de quem paga para emitir o boleto. É uma vez só.
            </p>
            <Field label="Nome completo">
              <Input value={nome} onChange={(e) => setNome(e.target.value)} maxLength={80} />
            </Field>
            <Field label="CPF">
              <Input
                value={cpf}
                inputMode="numeric"
                onChange={(e) => setCpf(e.target.value)}
                onBlur={() => setCpf((c) => mascaraDocumento(c))}
                placeholder="000.000.000-00"
              />
            </Field>
            <Btn
              className="w-full"
              carregando={ocupado}
              onClick={() => {
                if (!cpfValido(cpf)) return setErro('CPF inválido — confira os números.');
                pedir({ cpf: soDigitos(cpf), nome: nome.trim() });
              }}
            >
              Gerar cobrança
            </Btn>
          </>
        )}

        {cobranca && (
          <>
            <Btn className="w-full" onClick={() => window.open(cobranca.invoice_url, '_blank')}>
              Abrir a fatura (cartão, boleto e Pix)
            </Btn>
            {cobranca.boleto_url && (
              <Btn variante="ghost" className="w-full" onClick={() => window.open(cobranca.boleto_url, '_blank')}>
                Ver o boleto
              </Btn>
            )}
            {cobranca.pix_payload && (
              <>
                <hr className="border-line" />
                <Pix codigo={cobranca.pix_payload} />
              </>
            )}
            <p className="text-center text-xs text-ink3">
              Assim que o pagamento cair, esta cobrança some daqui sozinha — não precisa avisar.
            </p>
          </>
        )}

        <Alerta>{erro}</Alerta>
      </div>

      <SheetFoot>
        <Btn variante="ghost" onClick={onFechar}>Fechar</Btn>
        {!cobranca && !ocupado && (
          <Btn variante="ghost" onClick={onAvisar}>Já paguei</Btn>
        )}
      </SheetFoot>
    </Sheet>
  );
}
