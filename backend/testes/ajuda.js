/* Apoio dos testes de integração.
   Nada de mock: as regras que importam moram no Postgres (RLS, funções,
   políticas do Storage) e só valem alguma coisa se forem exercitadas
   contra um banco de verdade. */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const aqui = dirname(fileURLToPath(import.meta.url));

function lerEnv(caminho) {
  if (!existsSync(caminho)) return {};
  return Object.fromEntries(
    readFileSync(caminho, 'utf8')
      .split('\n')
      .filter((l) => l.includes('=') && !l.trimStart().startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
  );
}

/* Procura na ordem: ambiente, .env daqui, .env do front. O último é o
   caso comum — é o mesmo projeto, e a anon key é pública por desenho. */
const doArquivo = {
  ...lerEnv(resolve(aqui, '../../frontend/.env')),
  ...lerEnv(resolve(aqui, '.env')),
};

const pega = (...nomes) => {
  for (const n of nomes) {
    const v = process.env[n] ?? doArquivo[n];
    if (v) return v;
  }
  return null;
};

export const URL_SUPABASE = pega('SUPABASE_URL', 'VITE_SUPABASE_URL');
export const ANON_KEY = pega('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY');

/* Supabase local? Na nuvem a Cloudflare recusa a requisição que tenta
   definir `cf-connecting-ip`, então visitante com IP simulado só existe
   aqui. Os testes que dependem disso rodam no job do Supabase local. */
export const EH_LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(URL_SUPABASE ?? '');

/* Na nuvem as contas de teste vivem no mesmo projeto que atende os pais:
   a senha vem só de TESTE_SENHA, nunca do repositório. A senha fixa vale
   apenas para o banco local, que é descartável. */
const SENHA = pega('TESTE_SENHA') ?? (EH_LOCAL ? 'so-para-o-banco-local' : null);

export const configurado = Boolean(URL_SUPABASE && ANON_KEY && SENHA);

/* Sem chave, a suíte é pulada em vez de falhar: é o que deixa o projeto
   rodar num clone qualquer, sem conta no Supabase.

   Em CI essa gentileza vira mentira. O job passa em treze segundos sem
   ter executado um único teste, e o check verde ao lado do pull request
   diz que a RLS foi conferida quando ninguém conferiu nada. Foi o que
   aconteceu aqui desde o primeiro dia: `14 skipped (14)`, sempre verde.

   Então lá, faltar chave é erro. Na máquina de quem clonou, continua
   sendo só um pulo. */
if (!configurado && process.env.CI) {
  throw new Error(
    'Testes de integração sem chave do Supabase ou sem senha de teste.\n' +
      'Em CI eles não podem ser pulados — um check verde que não rodou nada\n' +
      'é pior que um vermelho. Cadastre os secrets do repositório:\n' +
      '  VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY e TESTE_SENHA\n' +
      '(e, se quiser contas de teste próprias, TESTE_EMAIL e TESTE_EMAIL_2).'
  );
}

const CONTAS = {
  dono: pega('TESTE_EMAIL') ?? 'escolinha.teste.claude@gmail.com',
  colega: pega('TESTE_EMAIL_2') ?? 'escolinha.teste2.claude@gmail.com',
};

/* `cabecalhos` serve para simular visitantes diferentes: localmente
   nada sobrescreve `cf-connecting-ip`, que na nuvem vem da Cloudflare. */
export function clienteAnonimo(cabecalhos) {
  return createClient(URL_SUPABASE, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(cabecalhos ? { global: { headers: cabecalhos } } : {}),
  });
}

/* As contas são fixas e reaproveitadas entre rodadas: criar uma conta
   nova a cada execução encheria o Authentication de lixo e esbarraria no
   limite de e-mails do projeto. */
export async function entrar(qual = 'dono') {
  const email = CONTAS[qual];
  const sb = clienteAnonimo();

  const login = await sb.auth.signInWithPassword({ email, password: SENHA });
  if (!login.error) return sb;

  const cadastro = await sb.auth.signUp({
    email,
    password: SENHA,
    options: { data: { nome: qual === 'dono' ? 'Professor de Teste' : 'Colega de Teste' } },
  });

  if (cadastro.error) {
    throw new Error(
      `Não deu para entrar nem criar ${email}: ${cadastro.error.message}\n` +
        'Crie a conta à mão no painel do Supabase, ou desligue a confirmação de e-mail.'
    );
  }
  if (!cadastro.data.session) {
    throw new Error(
      `A conta ${email} foi criada mas exige confirmação de e-mail.\n` +
        'Confirme-a uma vez (ou desligue a confirmação) e rode os testes de novo.'
    );
  }
  return sb;
}

export async function idDoUsuario(sb) {
  const { data } = await sb.auth.getUser();
  return data.user.id;
}

/* Escolinha descartável. O nome carrega a marca dos testes para dar
   para varrer sobras à mão, se alguma execução morrer no meio. */
export async function novaEscolinha(sb, apelido = 'geral') {
  const nome = `[teste] ${apelido} ${Date.now().toString(36)}`;
  const { data: id, error } = await sb.rpc('criar_escolinha', {
    p_nome: nome,
    p_cidade: 'Goiânia, GO',
  });
  if (error) throw new Error('criar_escolinha: ' + error.message);

  const { data: turmas } = await sb.from('vw_turmas').select('*').eq('escolinha_id', id).order('ordem');
  const { data: escolinha } = await sb.from('escolinhas').select('*').eq('id', id).single();

  return { id, nome, turmas, escolinha };
}

/* Põe alguém na equipe pelo único caminho que existe: o gestor convida
   (com o e-mail da conta) e a pessoa aceita. Insert direto em `membros`
   não é mais permitido. */
export async function porNaEquipe(gestor, convidado, escolinhaId, papel = 'professor') {
  const { data: { user } } = await convidado.auth.getUser();
  const { data: c, error } = await gestor
    .from('convites')
    .insert({ escolinha_id: escolinhaId, papel, email: user.email })
    .select('token')
    .single();
  if (error) throw new Error('convidar: ' + error.message);
  const { error: e2 } = await convidado.rpc('aceitar_convite', { p_token: c.token });
  if (e2) throw new Error('aceitar o convite: ' + e2.message);
}

/* Apagar a escolinha leva tudo em cascata. Delete direto em `escolinhas`
   não existe mais (20261226100000): o único caminho é encerrar_escolinha,
   que confere o gestor e o nome digitado. Ela lança quando não pode, e
   quando não lança o delete aconteceu — não há o "zero linhas sem erro"
   da RLS. A escolinha precisa estar visível antes, senão não é nossa. */
export async function apagarEscolinha(sb, id) {
  if (!id) return;
  const { data: esc, error: e1 } = await sb.from('escolinhas').select('nome').eq('id', id).maybeSingle();
  if (e1) throw new Error('limpeza falhou: ' + e1.message);
  if (!esc) throw new Error(`limpeza não encontrou a escolinha ${id} (sem permissão?)`);
  const { error } = await sb.rpc('encerrar_escolinha', { p_escolinha: id, p_confirmacao: esc.nome });
  if (error) throw new Error('limpeza falhou: ' + error.message);
}

/* Atalhos usados por vários arquivos. */
export async function novoAluno(sb, { escolinhaId, turmaId, nome = 'Atleta de Teste', numero, ...resto }) {
  const { data, error } = await sb
    .from('alunos')
    .insert({ escolinha_id: escolinhaId, turma_id: turmaId, nome, numero, ...resto })
    .select()
    .single();
  if (error) throw new Error('novoAluno: ' + error.message);
  return data;
}

export async function novoResponsavel(sb, { escolinhaId, nome = 'Responsável de Teste', telefone }) {
  const { data, error } = await sb
    .from('responsaveis')
    .insert({ escolinha_id: escolinhaId, nome, parentesco: 'Mãe', telefone })
    // explícito: `token` não sai no select direto (ver token_responsavel)
    .select('id, escolinha_id, nome, parentesco, telefone, email')
    .single();
  if (error) throw new Error('novoResponsavel: ' + error.message);
  return data;
}

export async function novoTreino(sb, { escolinhaId, turmaId, data: dia = hoje(), hora = '18:00', ...resto }) {
  const { data, error } = await sb
    .from('treinos')
    .insert({ escolinha_id: escolinhaId, turma_id: turmaId, data: dia, hora, ...resto })
    .select()
    .single();
  if (error) throw new Error('novoTreino: ' + error.message);
  return data;
}

export const hoje = () => new Date().toISOString().slice(0, 10);
export const emDias = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/* PNG de 1x1, para os testes de Storage. */
export const pngMinimo = () =>
  Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
    (c) => c.charCodeAt(0)
  );
