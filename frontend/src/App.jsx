import { Navigate, Route, Routes } from 'react-router-dom';
import { configurado } from './lib/supabase.js';
import { useSessao } from './estado/Sessao.jsx';
import Shell, { SO_GESTOR } from './Shell.jsx';
import { Btn, Carregando, Erro } from './ui.jsx';
import { convitePendente } from './lib/convitePendente.js';
import NovaSenha from './views/NovaSenha.jsx';

import Login from './views/Login.jsx';
import PrimeiraEscolinha from './views/PrimeiraEscolinha.jsx';
import Matricula from './views/Matricula.jsx';
import Portal from './views/Portal.jsx';
import Convite from './views/Convite.jsx';
import Painel from './views/Painel.jsx';
import Agenda from './views/Agenda.jsx';
import Alunos from './views/Alunos.jsx';
import Chamada from './views/Chamada.jsx';
import Financeiro from './views/Financeiro.jsx';
import Cobrancas from './views/Cobrancas.jsx';
import PreMatriculas from './views/PreMatriculas.jsx';
import Leads from './views/Leads.jsx';
import Mensagens from './views/Mensagens.jsx';
import Interesse from './views/Interesse.jsx';
import Relatorios from './views/Relatorios.jsx';
import Ajustes from './views/Ajustes.jsx';
import SemConfiguracao from './views/SemConfiguracao.jsx';
import { PaginaJuridica, PortaoTermos } from './views/Juridico.jsx';

export default function App() {
  const {
    carregando, sessao, escolinhas, escolinhaId, gestor,
    carregandoContexto, erroContexto, cadastrando, recarregar, sair,
  } = useSessao();

  const abrindo = (
    <div className="grid min-h-dvh place-items-center">
      <Carregando texto="Abrindo a escolinha…" />
    </div>
  );

  /* Logado e sem escolinha na lista: ainda chegando, não chegou, convidado
     que precisa voltar ao convite, ou conta nova de verdade. */
  const semEscolinha = () => {
    if (carregandoContexto || cadastrando) return abrindo;
    if (erroContexto) {
      return (
        <div className="grid min-h-dvh place-content-center justify-items-center">
          <Erro erro={erroContexto} aoTentar={() => recarregar().catch(() => {})} />
          <Btn variante="ghost" onClick={sair}>Sair da conta</Btn>
        </div>
      );
    }
    const convite = convitePendente();
    if (convite) return <Navigate to={`/convite/${convite}`} replace />;
    return <PortaoTermos><PrimeiraEscolinha /></PortaoTermos>;
  };

  /* Rota de gestor aberta por professor (link colado, favorito) volta ao painel. */
  const soGestor = (para, elemento) =>
    gestor || !SO_GESTOR.includes(para) ? elemento : <Navigate to="/" replace />;

  if (!configurado) return <SemConfiguracao />;

  return (
    <Routes>
      {/* públicas: os links que saem da escolinha para fora */}
      <Route path="/matricula/:codigo" element={<Matricula />} />
      <Route path="/portal/:token" element={<Portal />} />
      <Route path="/aula/:codigo" element={<Interesse />} />

      {/* o convite precisa abrir deslogado: quem recebe pode nem ter conta */}
      <Route path="/convite/:token" element={<Convite />} />

      {/* fim do link de "Esqueci minha senha" */}
      <Route path="/nova-senha" element={<NovaSenha />} />

      {/* textos jurídicos: abrem para qualquer um, logado ou não */}
      <Route path="/termos" element={<PaginaJuridica doc="termos" />} />
      <Route path="/acordo" element={<PaginaJuridica doc="acordo" />} />
      <Route path="/privacidade" element={<PaginaJuridica doc="privacidade" />} />

      <Route path="*" element={
        carregando ? (
          abrindo
        ) : !sessao ? (
          <Login />
        ) : escolinhas.length === 0 || !escolinhaId ? (
          semEscolinha()
        ) : (
          <PortaoTermos>
          <Shell>
            <Routes>
              <Route path="/" element={<Painel />} />
              <Route path="/agenda" element={<Agenda />} />
              <Route path="/alunos" element={<Alunos />} />
              <Route path="/alunos/:alunoId" element={<Alunos />} />
              <Route path="/chamada" element={<Chamada />} />
              <Route path="/chamada/:treinoId" element={<Chamada />} />
              <Route path="/financeiro" element={soGestor('/financeiro', <Financeiro />)} />
              <Route path="/cobrancas" element={soGestor('/cobrancas', <Cobrancas />)} />
              <Route path="/matriculas" element={soGestor('/matriculas', <PreMatriculas />)} />
              <Route path="/leads" element={soGestor('/leads', <Leads />)} />
              <Route path="/mensagens" element={soGestor('/mensagens', <Mensagens />)} />
              <Route path="/relatorios" element={soGestor('/relatorios', <Relatorios />)} />
              <Route path="/ajustes" element={<Ajustes />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Shell>
          </PortaoTermos>
        )
      } />
    </Routes>
  );
}
