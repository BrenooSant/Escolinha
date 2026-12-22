import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alerta, Btn, Carregando, Sheet, SheetFoot } from '../ui.jsx';
import { Markdown } from '../lib/markdown.jsx';
import { PLATAFORMA, VERSAO_TERMOS, identificacaoDaEscolinha, preencher } from '../lib/juridico.js';
import { useAceiteTermos, useAceitarTermos } from '../hooks/dados.js';
import { sair } from '../api/auth.js';
import termos from '../juridico/termos-de-uso.md?raw';
import acordo from '../juridico/acordo-de-tratamento-de-dados.md?raw';
import privacidade from '../juridico/politica-de-privacidade.md?raw';
import aviso from '../juridico/aviso-de-privacidade-da-escolinha.md?raw';

export const DOCUMENTOS = {
  termos: { titulo: 'Termos de Uso', texto: termos },
  acordo: { titulo: 'Acordo de Tratamento de Dados', texto: acordo },
  privacidade: { titulo: 'Política de Privacidade', texto: privacidade },
};

/* Página pública de um documento: /termos, /acordo, /privacidade. */
export function PaginaJuridica({ doc }) {
  const { texto } = DOCUMENTOS[doc];
  return (
    <div className="min-h-dvh bg-ground">
      <main className="mx-auto max-w-[720px] px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6">
        <article className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-7 sm:py-7">
          <Markdown texto={preencher(texto, { plataforma: PLATAFORMA })} />
        </article>
        <nav className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[12px] text-ink3">
          {Object.entries(DOCUMENTOS).filter(([k]) => k !== doc).map(([k, d]) => (
            <Link key={k} to={`/${k}`} className="underline">{d.titulo}</Link>
          ))}
        </nav>
      </main>
    </div>
  );
}

/* Links para os três documentos, abrindo em outra aba — para usar ao
   lado de um "li e aceito". */
export function LinksDosTermos() {
  const link = (k) => (
    <a href={`#/${k}`} target="_blank" rel="noreferrer" className="font-semibold text-accent underline">
      {DOCUMENTOS[k].titulo}
    </a>
  );
  return <>{link('termos')}, o {link('acordo')} e a {link('privacidade')}</>;
}

/* O aviso que os pais leem, com os dados da escolinha que a página tiver.
   Quem responde perante eles é a escolinha, não a plataforma. */
export function AvisoDePrivacidade({ escolinha }) {
  const [aberto, setAberto] = useState(false);
  if (!escolinha) return null;
  const texto = preencher(aviso, {
    plataforma: PLATAFORMA,
    escolinha: { nome: escolinha.nome, identificacao: identificacaoDaEscolinha(escolinha) },
  });
  return (
    <>
      <button type="button" onClick={() => setAberto(true)} className="font-semibold underline">
        Como a escolinha cuida dos seus dados
      </button>
      <Sheet aberto={aberto} onFechar={() => setAberto(false)} largura="max-w-2xl" rotulo="Aviso de privacidade">
        <div className="max-h-[70dvh] overflow-y-auto px-5 pt-5 pb-2">
          <Markdown texto={texto} />
        </div>
        <SheetFoot>
          <Btn onClick={() => setAberto(false)}>Entendi</Btn>
        </SheetFoot>
      </Sheet>
    </>
  );
}

/* Antes de entrar no app, quem tem conta aceita a versão vigente dos
   termos. Vale para quem já tinha conta antes deles existirem e para
   quem se cadastrou com confirmação de e-mail. */
export function PortaoTermos({ children }) {
  const aceite = useAceiteTermos(VERSAO_TERMOS);
  const aceitar = useAceitarTermos();
  const [marcado, setMarcado] = useState(false);

  /* Sem sinal a consulta fica pausada para sempre: deixa passar, como no
     erro. Quem já usa o app no campo aceitou em algum acesso com sinal; e
     quem não aceitou é pego no próximo. */
  if (aceite.isPending && aceite.fetchStatus === 'paused') return children;
  if (aceite.isPending) {
    return <div className="grid min-h-dvh place-items-center"><Carregando texto="Abrindo…" /></div>;
  }
  // se a consulta falhar, não tranca ninguém fora: o aceite é pedido de novo no próximo acesso
  if (aceite.data || aceite.isError) return children;

  return (
    <div className="grid min-h-dvh place-items-center bg-ground px-4 py-6">
      <div className="w-full max-w-md rounded-xl border border-line bg-surface p-5">
        <h1 className="text-xl">Antes de continuar</h1>
        <p className="mt-2 text-[13px] text-ink2">
          Para usar o {PLATAFORMA.nome}, leia e aceite os termos. Eles dizem o que o sistema faz,
          o que é responsabilidade da escolinha e como os dados dos atletas e dos pais são cuidados.
        </p>
        <label className="mt-4 flex items-start gap-2.5 text-[13px] leading-snug text-ink2">
          <input
            type="checkbox"
            checked={marcado}
            onChange={(e) => setMarcado(e.target.checked)}
            className="mt-0.5 size-4 shrink-0 accent-accent"
          />
          <span>Li e aceito os <LinksDosTermos />.</span>
        </label>
        {aceitar.error && <div className="mt-3"><Alerta>{aceitar.error.message}</Alerta></div>}
        <div className="mt-5 flex flex-wrap gap-2">
          <Btn disabled={!marcado} carregando={aceitar.isPending} onClick={() => aceitar.mutate(VERSAO_TERMOS)}>
            Aceitar e continuar
          </Btn>
          <Btn variante="ghost" onClick={() => sair()}>Sair</Btn>
        </div>
      </div>
    </div>
  );
}
