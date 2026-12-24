/* Entrada no app e telas públicas: link do e-mail, convite de professor e
   falha de rede que não pode virar "link inválido". */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '../ui.jsx';

vi.mock('../lib/supabase.js', () => ({
  configurado: true,
  supabase: {},
  mensagemDeErro: (e) => e?.message ?? String(e),
}));

const sessaoFalsa = vi.hoisted(() => ({
  carregando: false,
  sessao: null,
  escolinhas: [],
  trocarEscolinha: vi.fn(),
  recarregar: vi.fn(),
}));

vi.mock('../estado/Sessao.jsx', () => ({ useSessao: () => sessaoFalsa }));
vi.mock('../api/auth.js', () => ({
  cadastrar: vi.fn(),
  entrar: vi.fn(),
  entrarComTokens: vi.fn(),
  trocarSenha: vi.fn(),
  recuperarSenha: vi.fn(),
  sair: vi.fn(),
}));
vi.mock('../api/termos.js', () => ({ aceitar: vi.fn().mockResolvedValue(null) }));
vi.mock('../api/equipe.js', () => ({ lerConvite: vi.fn(), aceitarConvite: vi.fn() }));
vi.mock('../api/matriculas.js', () => ({ escolinhaPorCodigo: vi.fn(), enviarFicha: vi.fn() }));
vi.mock('../api/portal.js', () => ({ abrir: vi.fn(), avisarPagamento: vi.fn() }));
vi.mock('../api/contrato.js', () => ({ previaMatricula: vi.fn() }));
vi.mock('../api/leads.js', () => ({ registrarInteresse: vi.fn() }));
vi.mock('../api/asaas.js', () => ({ cobrar: vi.fn() }));

import * as apiAuth from '../api/auth.js';
import * as apiEquipe from '../api/equipe.js';
import * as apiMatriculas from '../api/matriculas.js';
import * as apiPortal from '../api/portal.js';
import { lerLinkDoEmail, tratarLinkDoEmail } from '../lib/linkDoEmail.js';
import { convitePendente, esquecerConvite } from '../lib/convitePendente.js';
import Convite from '../views/Convite.jsx';
import NovaSenha from '../views/NovaSenha.jsx';
import Matricula from '../views/Matricula.jsx';
import Portal from '../views/Portal.jsx';

const montar = (elemento, caminho, rota) =>
  render(
    <MemoryRouter initialEntries={[rota]}>
      <ToastProvider>
        <Routes>
          <Route path={caminho} element={elemento} />
          <Route path="*" element={<p>início</p>} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  );

const janela = (href) => ({
  location: { href, pathname: new URL(href).pathname },
  history: { replaceState: vi.fn() },
});

describe('link do e-mail', () => {
  const recuperacao = 'https://x.app/#access_token=a&refresh_token=r&type=recovery';

  it('reconhece os tokens e não confunde rota do app com eles', () => {
    expect(lerLinkDoEmail(recuperacao)).toEqual({ tipo: 'recovery', access_token: 'a', refresh_token: 'r' });
    expect(lerLinkDoEmail('https://x.app/#/matricula/ABC')).toBeNull();
    expect(lerLinkDoEmail('https://x.app/')).toBeNull();
  });

  it('abre a sessão, tira o token da URL e leva para a nova senha', async () => {
    const j = janela(recuperacao);
    await tratarLinkDoEmail(j);
    expect(apiAuth.entrarComTokens).toHaveBeenCalled();
    expect(j.history.replaceState).toHaveBeenCalledWith(null, '', '/#/nova-senha');
  });

  it('link vencido vai para o aviso', async () => {
    const j = janela('https://x.app/#error=access_denied&error_code=otp_expired');
    await tratarLinkDoEmail(j);
    expect(j.history.replaceState).toHaveBeenCalledWith(null, '', '/#/nova-senha?link=vencido');
  });
});

describe('nova senha', () => {
  it('salva a senha e entra', async () => {
    sessaoFalsa.sessao = { user: {} };
    montar(<NovaSenha />, '/nova-senha', '/nova-senha');
    fireEvent.change(screen.getByLabelText(/nova senha/i), { target: { value: 'segredo123' } });
    fireEvent.click(screen.getByRole('button', { name: /salvar e entrar/i }));
    expect(await screen.findByText('início')).toBeInTheDocument();
    expect(apiAuth.trocarSenha).toHaveBeenCalledWith('segredo123');
  });

  it('com link vencido, explica o que fazer', () => {
    sessaoFalsa.sessao = null;
    montar(<NovaSenha />, '/nova-senha', '/nova-senha?link=vencido');
    expect(screen.getByText(/este link venceu/i)).toBeInTheDocument();
  });
});

describe('convite', () => {
  it('sem conta: cadastro de professor, sem criar escolinha', async () => {
    esquecerConvite();
    sessaoFalsa.sessao = null;
    apiAuth.cadastrar.mockResolvedValue({ confirmarEmail: true });
    montar(<Convite />, '/convite/:token', '/convite/tk1');

    expect(screen.getByRole('heading', { name: /conta de professor/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/nome da escolinha/i)).not.toBeInTheDocument();
    expect(convitePendente()).toBe('tk1');

    fireEvent.change(screen.getByLabelText(/seu nome/i), { target: { value: 'Paulo' } });
    fireEvent.change(screen.getByLabelText(/e-mail/i), { target: { value: 'paulo@exemplo.com' } });
    fireEvent.change(screen.getByLabelText(/senha/i), { target: { value: 'segredo123' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /criar conta/i }));

    await waitFor(() => expect(apiAuth.cadastrar).toHaveBeenCalled());
    expect(apiAuth.cadastrar.mock.calls[0][0]).not.toHaveProperty('escolinha');
  });

  it('para o professor, não promete o financeiro', async () => {
    sessaoFalsa.sessao = { user: {} };
    apiEquipe.lerConvite.mockResolvedValue({ escolinha: 'Craque', papel: 'professor' });
    montar(<Convite />, '/convite/:token', '/convite/tk1');
    expect(await screen.findByText(/ver os atletas e fazer a chamada/i)).toBeInTheDocument();
    expect(screen.queryByText(/financeiro/i)).not.toBeInTheDocument();
  });
});

describe('falha de rede não é link inválido', () => {
  it.each([
    ['convite', <Convite />, '/convite/:token', '/convite/t', () => apiEquipe.lerConvite],
    ['matrícula', <Matricula />, '/matricula/:codigo', '/matricula/C', () => apiMatriculas.escolinhaPorCodigo],
    ['portal', <Portal />, '/portal/:token', '/portal/t', () => apiPortal.abrir],
  ])('%s: mostra o erro e tenta de novo', async (_, tela, caminho, rota, chamada) => {
    sessaoFalsa.sessao = { user: {} };
    chamada().mockRejectedValue(new Error('Sem conexão com o servidor.'));
    montar(tela, caminho, rota);

    const tentar = await screen.findByRole('button', { name: /tentar de novo/i });
    expect(screen.queryByText(/não está valendo|não encontrado/i)).not.toBeInTheDocument();
    chamada().mockResolvedValue(null);
    fireEvent.click(tentar);
    expect(await screen.findByText(/não está valendo|não encontrado/i)).toBeInTheDocument();
  });
});
