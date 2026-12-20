#!/usr/bin/env node
/* Juiz de outra IA.

   Pega o que mudou (diff contra a base + o que ainda não foi commitado),
   junta as regras do CLAUDE.md e pede a OUTRO modelo — não Claude — que
   julgue: está certo? quebra alguma regra do projeto? havia jeito melhor?

   Provedor por variável de ambiente (nenhuma chave fica no repositório):

     JUIZ_PROVEDOR=deepseek   DEEPSEEK_API_KEY=...   (padrão: deepseek-chat)
     JUIZ_PROVEDOR=xai        XAI_API_KEY=...        (Grok; padrão: grok-4)
     JUIZ_PROVEDOR=openai     OPENAI_API_KEY=...     (padrão: gpt-5)
     JUIZ_PROVEDOR=codex      CLI `codex` instalado e logado

   JUIZ_MODELO troca o modelo padrão — os nomes mudam com o tempo,
   confira na documentação do provedor.

   Uso:  node .claude/juiz/julgar.mjs [--base main] [--foco "texto"]

   O diff sai para um serviço de fora. Arquivos de ambiente e de
   configuração local ficam de fora do diff de propósito. */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
const opcao = (nome, padrao) => {
  const i = args.indexOf(nome);
  return i >= 0 && args[i + 1] ? args[i + 1] : padrao;
};
const BASE = opcao('--base', 'main');
const FOCO = opcao('--foco', '');
const LIMITE = 180_000; // caracteres de diff enviados

const FORA = [
  ':(exclude,glob)**/.env',
  ':(exclude,glob)**/.env.*',
  ':(exclude,glob)**/*.local',
  ':(exclude,glob)**/*.local.json',
  ':(exclude,glob)**/package-lock.json',
  ':(exclude,glob)**/.temp/**',
];

const git = (...a) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return '';
  }
};

const commits = git('log', '--oneline', `${BASE}..HEAD`).trim();
// arquivo novo que ainda não foi adicionado não aparece no `git diff`;
// o .gitignore já tira .env e afins desta lista
const novos = git('ls-files', '--others', '--exclude-standard', '--', '.', ...FORA)
  .split('\n')
  .filter(Boolean)
  .map((f) => {
    try {
      execFileSync('git', ['diff', '--no-index', '--', '/dev/null', f], { encoding: 'utf8' });
      return '';
    } catch (e) {
      return e.stdout ?? ''; // --no-index sai com 1 quando há diferença
    }
  });

const diff = [
  git('diff', `${BASE}...HEAD`, '--', '.', ...FORA),
  git('diff', 'HEAD', '--', '.', ...FORA),
  ...novos,
].filter(Boolean).join('\n');

if (!diff.trim()) {
  console.error(`Nada para julgar: nenhuma diferença contra ${BASE}.`);
  process.exit(2);
}

const regras = existsSync('CLAUDE.md') ? readFileSync('CLAUDE.md', 'utf8').slice(0, 20_000) : '';
const cortado = diff.length > LIMITE;

const pedido = `Você é um revisor sênior independente. Outro assistente de IA fez a
mudança abaixo num sistema de gestão de escolinha de futebol (React + Supabase,
regra de negócio no Postgres, multi-tenant com RLS). Julgue com rigor e sem
cortesia.

Responda em português, neste formato:

VEREDITO: aprovado | aprovado com ressalvas | reprovado

PROBLEMAS (do mais grave ao menos grave; para cada um: arquivo/linha, o
defeito, um cenário concreto que quebra)

JEITO MELHOR (onde havia uma abordagem claramente melhor, qual e por quê —
só o que realmente compensa a troca)

REGRAS DO PROJETO (o que fere o CLAUDE.md abaixo)

O QUE ESTÁ BOM (curto)

Não invente problema para preencher seção: "nada" é resposta válida.
${FOCO ? `\nFoco pedido: ${FOCO}\n` : ''}
=== CLAUDE.md (regras do projeto) ===
${regras}

=== Commits (${BASE}..HEAD) ===
${commits || '(só mudanças não commitadas)'}

=== Diff${cortado ? ` (cortado em ${LIMITE} caracteres de ${diff.length})` : ''} ===
${diff.slice(0, LIMITE)}`;

const PROVEDORES = {
  deepseek: { url: 'https://api.deepseek.com/chat/completions', chave: 'DEEPSEEK_API_KEY', modelo: 'deepseek-chat' },
  xai: { url: 'https://api.x.ai/v1/chat/completions', chave: 'XAI_API_KEY', modelo: 'grok-4' },
  openai: { url: 'https://api.openai.com/v1/chat/completions', chave: 'OPENAI_API_KEY', modelo: 'gpt-5' },
};

const provedor = (process.env.JUIZ_PROVEDOR ?? '').toLowerCase();

if (provedor === 'codex') {
  // `codex exec -` lê o pedido da entrada padrão
  const r = spawnSync('codex', ['exec', '-'], { input: pedido, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    console.error('Não achei o CLI `codex`. Instale com `npm i -g @openai/codex` e rode `codex login`.');
    process.exit(1);
  }
  process.stdout.write(r.stdout);
  if (r.status !== 0) {
    console.error(r.stderr);
    process.exit(r.status ?? 1);
  }
  process.exit(0);
}

const p = PROVEDORES[provedor];
if (!p) {
  console.error('Defina JUIZ_PROVEDOR como deepseek, xai, openai ou codex.');
  process.exit(1);
}
const chave = process.env[p.chave];
if (!chave) {
  console.error(`Falta a variável ${p.chave} para o provedor ${provedor}.`);
  process.exit(1);
}

const modelo = process.env.JUIZ_MODELO ?? p.modelo;
const resposta = await fetch(p.url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
  body: JSON.stringify({ model: modelo, messages: [{ role: 'user', content: pedido }] }),
});
const corpo = await resposta.json().catch(() => null);
if (!resposta.ok) {
  console.error(`${provedor} respondeu ${resposta.status}: ${JSON.stringify(corpo?.error ?? corpo).slice(0, 500)}`);
  process.exit(1);
}

console.log(`[juiz: ${provedor} / ${modelo}${cortado ? ' — diff cortado' : ''}]\n`);
console.log(corpo?.choices?.[0]?.message?.content ?? '(resposta vazia)');
