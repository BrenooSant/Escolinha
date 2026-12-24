import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Alerta, Btn, Carregando, Erro, Field, Input, Jersey, Select, Sheet, SheetFoot, Textarea } from '../ui.jsx';
import { escolinhaPorCodigo, enviarFicha } from '../api/matriculas.js';
import { previaMatricula } from '../api/contrato.js';
import { cpfValido, mascaraDocumento, soDigitos } from '../lib/documento.js';
import * as apiFotos from '../api/fotos.js';
import { POSICOES, PARENTESCOS } from '../lib/constantes.js';
import { brl, linkWhatsApp, mascaraTelefone } from '../lib/format.js';
import { reduzirFoto } from '../lib/foto.js';
import { AvisoDePrivacidade } from './Juridico.jsx';

/* Abre o link pela escolinha que veio no endereço. `null` do banco é link
   que não vale; exceção é falha de rede, e aí dá para tentar de novo. */
export function useEscolinhaDoLink(codigo) {
  const [escolinha, setEscolinha] = useState(undefined); // undefined = carregando, null = inválido
  const [falha, setFalha] = useState(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setFalha(null);
    escolinhaPorCodigo(codigo)
      .then((e) => vivo && setEscolinha(e ?? null))
      .catch((e) => vivo && setFalha(e));
    return () => { vivo = false; };
  }, [codigo, tentativa]);

  const tentarDeNovo = useCallback(() => setTentativa((n) => n + 1), []);
  return { escolinha, falha, tentarDeNovo };
}

/* Página pública: quem abre não tem login. Todo o acesso ao banco passa
   por duas funções SECURITY DEFINER — nenhuma tabela fica exposta. */
export default function Matricula() {
  const { codigo } = useParams();
  const { escolinha, falha, tentarDeNovo } = useEscolinhaDoLink(codigo);
  const [erroFoto, setErroFoto] = useState(null);
  const [preparandoFoto, setPreparandoFoto] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState(null);
  const [pronto, setPronto] = useState(null);
  const [telefone, setTelefone] = useState('');
  const [foto, setFoto] = useState(null);        // { arquivo, previa }
  const [enviandoFoto, setEnviandoFoto] = useState(false);
  const campoFoto = useRef(null);
  const [cpf, setCpf] = useState('');
  // { dados, texto, hash } quando o contrato está aberto para leitura
  const [contrato, setContrato] = useState(null);
  const [aceito, setAceito] = useState(false);

  const mandar = async (dados) => {
    setErro(null);
    setEnviando(true);
    try {
      const r = await enviarFicha(codigo, dados);
      // a ficha reservou o caminho da foto; só agora o Storage aceita
      let fotoFalhou = false;
      if (r?.foto_path && foto) {
        setEnviandoFoto(true);
        try {
          await apiFotos.enviarNaMatricula(r.foto_path, foto.arquivo);
        } catch {
          fotoFalhou = true;
        } finally {
          setEnviandoFoto(false);
        }
      }
      setContrato(null);
      setPronto({ ...r, fotoFalhou });
      window.scrollTo(0, 0);
    } catch (err) {
      // o gestor trocou o contrato enquanto a pessoa lia: mostra o novo
      let mensagem = err.message;
      if (contrato && /atualizado/i.test(err.message)) {
        try {
          await abrirContrato(contrato.dados);
        } catch (e) {
          // não deu para buscar o texto novo: fecha o velho e volta à ficha
          setContrato(null);
          mensagem = e.message;
        }
      }
      setErro(mensagem);
    } finally {
      setEnviando(false);
    }
  };

  const abrirContrato = async (dados) => {
    const p = await previaMatricula(codigo, dados);
    setAceito(false);
    setContrato(p ? { dados, ...p } : null);
    return p;
  };

  const enviar = async (e) => {
    e.preventDefault();
    setErro(null);
    const f = new FormData(e.currentTarget);
    const dados = {
      aluno_nome: f.get('aluno_nome'),
      nascimento: f.get('nascimento') || null,
      posicao: f.get('posicao'),
      turma_id: f.get('turma_id') || null,
      observacoes: f.get('observacoes'),
      autoriza_imagem: f.get('autoriza_imagem') === 'on',
      foto_ext: foto ? apiFotos.extensaoDaFoto(foto.arquivo) : null,
      site: f.get('site'), // campo-isca: só robô preenche
      resp_nome: f.get('resp_nome'),
      resp_parentesco: f.get('resp_parentesco'),
      resp_telefone: telefone,
      resp_email: f.get('resp_email'),
      resp_cpf: soDigitos(cpf) || null,
    };

    if (!escolinha.exige_contrato) return mandar(dados);

    // com contrato: primeiro a pessoa lê o texto já com os dados dela
    if (!cpfValido(cpf)) return setErro('Informe um CPF válido — ele vai no contrato.');
    setEnviando(true);
    try {
      const p = await abrirContrato(dados);
      if (!p) await mandar(dados); // a escolinha desligou o contrato agora há pouco
    } catch (err) {
      setErro(err.message);
    } finally {
      setEnviando(false);
    }
  };

  /* A foto só sobe depois da ficha: é a ficha que reserva o caminho, e
     o Storage não aceita outro. Aqui ela só é escolhida e conferida. */
  const escolherFoto = async (e) => {
    const original = e.target.files?.[0];
    e.target.value = '';
    if (!original) return;
    setErroFoto(null);
    setPreparandoFoto(true);
    const arquivo = await reduzirFoto(original);
    setPreparandoFoto(false);
    if (!apiFotos.extensaoDaFoto(arquivo)) return setErroFoto('A foto precisa ser JPG, PNG ou WEBP.');
    if (arquivo.size > 3 * 1024 * 1024) return setErroFoto('A foto precisa ter menos de 3 MB.');
    setFoto({ arquivo, previa: URL.createObjectURL(arquivo) });
  };

  if (falha) {
    return (
      <Moldura titulo="Matrícula">
        <Erro erro={falha} aoTentar={tentarDeNovo} />
      </Moldura>
    );
  }

  if (escolinha === undefined) {
    return <div className="grid min-h-dvh place-items-center"><Carregando texto="Abrindo o formulário…" /></div>;
  }

  if (escolinha === null) {
    return (
      <Moldura titulo="Link indisponível">
        <div className="p-6 text-center">
          <span className="mb-3 block text-3xl" aria-hidden="true">🔒</span>
          <b className="block text-[15px]">Este link não está valendo</b>
          <p className="mx-auto mt-2 max-w-[38ch] text-[13px] text-ink3">
            Ou o endereço foi digitado errado, ou a escolinha encerrou as matrículas por aqui.
            Fale com a coordenação para receber o link novo.
          </p>
        </div>
      </Moldura>
    );
  }

  if (pronto) {
    return (
      <Moldura titulo={escolinha.nome} escolinha={escolinha}>
        <div className="p-6 text-center">
          <span className="mb-3 block text-3xl" aria-hidden="true">✅</span>
          <b className="block text-lg">Ficha enviada!</b>
          <p className="mx-auto mt-2 max-w-[40ch] text-[13px] text-ink3">
            A coordenação da {escolinha.nome} vai conferir os dados e entrar em contato pelo
            WhatsApp que você informou.
          </p>
          <div className="mx-auto mt-4 w-fit rounded-lg bg-surface2 px-4 py-2.5">
            <span className="block text-[11px] font-semibold tracking-[0.14em] text-ink3 uppercase">
              Protocolo
            </span>
            <b className="tnum font-display text-2xl">{pronto.protocolo}</b>
          </div>
          {pronto.fotoFalhou && (
            <p className="mx-auto mt-3 max-w-[40ch] text-[12px] text-bad">
              A foto não subiu, mas a ficha chegou. Mande a foto pelo WhatsApp da escolinha.
            </p>
          )}
          <Btn variante="ghost" className="mt-5" onClick={() => { setPronto(null); setTelefone(''); setFoto(null); setCpf(''); }}>
            Enviar outra ficha
          </Btn>
          <p className="mt-2 text-[11.5px] text-ink3">Tem mais de um filho? É só preencher de novo.</p>
        </div>
      </Moldura>
    );
  }

  return (
    <Moldura titulo={escolinha.nome} sub={escolinha.cidade} escolinha={escolinha}>
      <form onSubmit={enviar} className="relative grid grid-cols-1 gap-3.5 p-5 sm:grid-cols-2">
        <input
          name="site"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="absolute -left-[9999px] size-px opacity-0"
        />
        <p className="col-span-full text-[13px] text-ink3">
          Preencha a ficha do atleta. A coordenação confere e confirma a matrícula pelo WhatsApp —
          nada é cobrado agora.{escolinha.exige_contrato && ' Antes de enviar, você lê e aceita o contrato de matrícula.'}
        </p>

        <Secao>Dados do atleta</Secao>

        <div className="col-span-full flex items-center gap-4">
          <button
            type="button"
            onClick={() => campoFoto.current?.click()}
            className="relative shrink-0 rounded-2xl transition hover:opacity-80"
            aria-label="Escolher foto do atleta"
          >
            {foto ? (
              <img src={foto.previa} alt="" className="size-20 rounded-2xl bg-surface2 object-cover" />
            ) : (
              <Jersey num="?" tamanho="xl" />
            )}
            <span className="absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full border-2 border-surface bg-accent text-[11px] text-white">
              {enviandoFoto || preparandoFoto ? '…' : '📷'}
            </span>
          </button>
          <div className="min-w-0">
            <b className="block text-[13px] font-semibold">Foto do atleta</b>
            <p className="text-[12px] text-ink3">
              Opcional. Ajuda o professor a reconhecer no primeiro treino.
            </p>
            {erroFoto && <p role="alert" className="mt-1 text-[11.5px] font-semibold text-bad">{erroFoto}</p>}
            {foto && (
              <button
                type="button"
                onClick={() => setFoto(null)}
                className="mt-1 text-[11.5px] font-semibold text-bad hover:underline"
              >
                Remover foto
              </button>
            )}
          </div>
          <input
            ref={campoFoto}
            type="file"
            accept="image/*"
            onChange={escolherFoto}
            className="hidden"
          />
        </div>

        <Field label="Nome completo do atleta" className="sm:col-span-2">
          <Input name="aluno_nome" required minLength={3} maxLength={80} placeholder="Gabriel Souza Antunes" />
        </Field>
        <Field label="Data de nascimento">
          <Input name="nascimento" type="date" max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <Field
          label="Turma pretendida"
          dica={
            escolinha.taxa_matricula_centavos > 0
              ? `Valores por mês. Taxa de matrícula: ${brl(escolinha.taxa_matricula_centavos)}, cobrada uma vez. A coordenação pode ajustar a turma conforme a idade.`
              : 'Valores por mês. A coordenação pode ajustar conforme a idade.'
          }
        >
          <Select name="turma_id" defaultValue="">
            <option value="">Deixar a escolinha escolher</option>
            {escolinha.turmas.map((t) => (
              <option key={t.id} value={t.id} disabled={t.vagas <= 0}>
                {t.nome} · {brl(t.mensalidade_centavos)}
                {t.vagas <= 0 ? ' · sem vagas' : ` · ${t.vagas} vaga${t.vagas > 1 ? 's' : ''}`}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Posição preferida">
          <Select name="posicao" defaultValue="">
            <option value="">Ainda não sei</option>
            {POSICOES.map((p) => <option key={p}>{p}</option>)}
          </Select>
        </Field>

        <Secao>Responsável</Secao>
        <Field label="Seu nome completo">
          <Input name="resp_nome" required minLength={3} maxLength={80} placeholder="Cristiane Antunes" />
        </Field>
        <Field label="Parentesco">
          <Select name="resp_parentesco" defaultValue="Mãe">
            {PARENTESCOS.map((p) => <option key={p}>{p}</option>)}
          </Select>
        </Field>
        <Field label="WhatsApp com DDD" dica="É por aqui que a coordenação vai responder.">
          <Input
            name="resp_telefone"
            required
            inputMode="tel"
            value={telefone}
            onChange={(e) => setTelefone(mascaraTelefone(e.target.value))}
            placeholder="(62) 99000-0000"
          />
        </Field>
        <Field label="E-mail (opcional)">
          <Input name="resp_email" type="email" maxLength={120} placeholder="cristiane@email.com" />
        </Field>
        {escolinha.exige_contrato && (
          <Field label="Seu CPF" dica="Vai no contrato de matrícula, que você lê antes de enviar.">
            <Input
              name="resp_cpf"
              required
              inputMode="numeric"
              value={cpf}
              onChange={(e) => setCpf(e.target.value)}
              onBlur={() => setCpf((c) => mascaraDocumento(c))}
              placeholder="000.000.000-00"
            />
          </Field>
        )}

        <Field
          label="Algo que o professor precise saber"
          dica="Saúde é dado sensível: escreva só o que importa em campo. Só a equipe da escolinha vê, e só para cuidar do atleta."
          className="sm:col-span-2"
        >
          <Textarea
            name="observacoes"
            maxLength={500}
            className="min-h-20"
            placeholder="Alergias, uso de medicação, restrições — o que faz diferença em campo."
          />
        </Field>

        {/* desmarcado de propósito: consentimento de imagem de criança tem
            de ser escolha do responsável, não padrão (LGPD art. 8º e 14) */}
        <label className="col-span-full flex items-start gap-2.5 rounded-lg border border-line px-3 py-2.5 text-xs leading-snug text-ink2">
          <input type="checkbox" name="autoriza_imagem" className="mt-0.5 size-4 shrink-0 accent-accent" />
          <span>
            <strong className="font-semibold text-ink">Opcional:</strong> autorizo a escolinha a usar
            fotos e vídeos do atleta na divulgação (redes sociais, site, cartazes). Dá para retirar a
            autorização quando quiser, falando com a escolinha.
          </span>
        </label>

        <div className="col-span-full">
          <Alerta>{erro}</Alerta>
        </div>

        <Btn type="submit" carregando={enviando} disabled={enviandoFoto || preparandoFoto} className="col-span-full w-full">
          {escolinha.exige_contrato ? 'Ler o contrato e enviar' : 'Enviar ficha para a escolinha'}
        </Btn>
      </form>

      <Sheet aberto={Boolean(contrato)} onFechar={() => setContrato(null)} rotulo="Contrato de matrícula">
        <header className="px-5 pt-5">
          <h3 className="text-lg">Contrato de matrícula</h3>
          <p className="mt-1 text-[13px] text-ink3">Já com os seus dados. Leia até o fim antes de aceitar.</p>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13px] leading-relaxed whitespace-pre-wrap">
          {contrato?.texto}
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
        <SheetFoot>
          <Btn variante="ghost" onClick={() => setContrato(null)}>Voltar à ficha</Btn>
          <Btn
            disabled={!aceito}
            carregando={enviando}
            onClick={() => mandar({ ...contrato.dados, contrato_aceito: true, contrato_hash: contrato.hash })}
          >
            Aceitar e enviar
          </Btn>
        </SheetFoot>
      </Sheet>
    </Moldura>
  );
}

function Secao({ children }) {
  return (
    <div className="col-span-full mt-1 flex items-center gap-3 first:mt-0">
      <span className="text-[11px] font-semibold tracking-[0.14em] whitespace-nowrap text-ink3 uppercase">
        {children}
      </span>
      <hr className="flex-1 border-line" />
    </div>
  );
}

/* Só aparece quando a escolinha cadastrou o número. */
export function FalarComEscolinha({ whatsapp }) {
  if (!whatsapp) return null;
  return (
    <Btn
      type="button"
      variante="ghost"
      className="mt-3 w-full bg-surface"
      onClick={() => window.open(linkWhatsApp(whatsapp), '_blank', 'noopener')}
    >
      Falar com a escolinha
    </Btn>
  );
}

export function Moldura({ titulo, sub, children, rotulo = 'Matrícula', escolinha }) {
  return (
    <div className="min-h-dvh bg-ground">
      <header className="bg-accent px-5 py-7 text-[#EFF6F0] sm:py-9">
        <div className="mx-auto max-w-[640px]">
          <span className="text-[11px] font-semibold tracking-[0.18em] uppercase opacity-75">
            {rotulo}
          </span>
          <h1 className="mt-1 font-display text-3xl leading-tight font-semibold">{titulo}</h1>
          {sub && <p className="mt-1 text-sm text-[#CFE3D6]">{sub}</p>}
        </div>
      </header>

      <main className="mx-auto max-w-[640px] px-4 py-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-5">
        <div className="overflow-hidden rounded-xl border border-line bg-surface">{children}</div>
        <FalarComEscolinha whatsapp={escolinha?.whatsapp} />
        <p className="mt-3 text-center text-[11.5px] text-ink3">
          Os dados vão direto para a coordenação da escolinha.
          {escolinha && <> · <AvisoDePrivacidade escolinha={escolinha} /></>}
        </p>
      </main>
    </div>
  );
}
