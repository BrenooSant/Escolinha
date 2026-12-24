import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alerta, Btn, Carregando, Field, Input, useToast } from '../ui.jsx';
import { trocarSenha } from '../api/auth.js';
import { useSessao } from '../estado/Sessao.jsx';
import { Crest } from './Login.jsx';

/* Onde o link de "Esqueci minha senha" termina. A sessão já foi aberta no
   boot (lib/linkDoEmail.js); aqui só se escolhe a senha nova. */
export default function NovaSenha() {
  const navegar = useNavigate();
  const toast = useToast();
  const { sessao, carregando } = useSessao();
  const [parametros] = useSearchParams();
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState(null);

  const link = parametros.get('link');
  const problema = link === 'sem-conexao'
    ? 'Sem conexão com o servidor. Confira a internet e abra o link do e-mail de novo.'
    : link === 'vencido' || (!carregando && !sessao)
    ? 'Este link já foi usado ou venceu. Tente entrar; se não lembrar a senha, use Esqueci minha senha.'
    : null;

  const salvar = async (e) => {
    e.preventDefault();
    setErro(null);
    setEnviando(true);
    try {
      await trocarSenha(new FormData(e.currentTarget).get('senha'));
      toast('Senha trocada.');
      navegar('/', { replace: true });
    } catch (err) {
      setErro(err.message);
      setEnviando(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center bg-ground p-5">
      <div className="w-full max-w-[400px]">
        <Crest tom="escuro" className="mb-6 justify-center text-[15px] text-ink" />
        <div className="rounded-xl border border-line bg-surface p-6">
          <h1 className="mb-4 text-2xl">Trocar a senha</h1>
          {problema ? (
            <>
              <Alerta tom="warn">{problema}</Alerta>
              <Btn className="mt-4 w-full" onClick={() => navegar('/', { replace: true })}>
                Voltar ao início
              </Btn>
            </>
          ) : carregando ? (
            <Carregando />
          ) : (
            <form onSubmit={salvar} className="space-y-3.5">
              <Field label="Nova senha" dica="Mínimo de 6 caracteres.">
                <Input name="senha" type="password" required minLength={6} autoComplete="new-password" autoFocus />
              </Field>
              <Alerta>{erro}</Alerta>
              <Btn type="submit" className="w-full" carregando={enviando}>Salvar e entrar</Btn>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
