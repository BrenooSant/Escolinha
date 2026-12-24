# Escolinha Craque do Amanhã

[![Testes](https://github.com/BrenooSant/Escolinha/actions/workflows/testes.yml/badge.svg)](https://github.com/BrenooSant/Escolinha/actions/workflows/testes.yml)

Sistema de gestão para escolinha de futebol: matrícula, chamada do treino,
agenda, mensalidades e cobrança dos responsáveis. Multi-tenant — cada
professor cria a própria escolinha, e cada uma tem um **link público de
matrícula** para os pais preencherem a ficha do filho.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/imagens/painel-escuro.png">
  <img src="docs/imagens/painel-claro.png" alt="Painel com pendências do dia, números do mês, próximos treinos e frequência por turma">
</picture>

<table>
  <tr>
    <td width="33%"><img src="docs/imagens/celular-painel.png" alt="Painel no celular"></td>
    <td width="33%"><img src="docs/imagens/celular-chamada.png" alt="Chamada do treino no celular, com aviso de pagamento em atraso"></td>
    <td width="33%"><img src="docs/imagens/celular-cobrancas.png" alt="Cobranças vencidas no celular, com botões de lembrete e baixa"></td>
  </tr>
</table>

<sub>Capturas feitas com os dados de demonstração do seed.</sub>

## Por onde começar a ler o código

| Assunto | Onde está |
|---|---|
| Isolamento entre escolinhas, com Row Level Security | [`…_rls.sql`](backend/supabase/migrations/20260905090100_rls.sql) e [`isolamento.test.js`](backend/testes/isolamento.test.js) |
| Desconto, multa, juros e planos calculados no banco | [`…_regras_cobranca.sql`](backend/supabase/migrations/20260919100000_regras_cobranca.sql) e [`regras.test.js`](backend/testes/regras.test.js) |
| Webhook de pagamento que não dá baixa duas vezes | [`asaas-webhook/index.ts`](backend/supabase/functions/asaas-webhook/index.ts) |
| Chamada sem internet, com fila de envio | [`offline.js`](frontend/src/lib/offline.js) |
| Direitos do titular de dados (LGPD) | [`…_lgpd_titular.sql`](backend/supabase/migrations/20261222100000_lgpd_titular.sql) e [`lgpd.test.js`](backend/testes/lgpd.test.js) |

## Estrutura

```
frontend/   React 19 + Vite + Tailwind 4 — só interface
backend/    Supabase — Postgres, RLS, funções e Storage
```

O front nunca escreve SQL nem monta consulta solta pelas telas: tudo passa
por `frontend/src/api/`, e o que precisa de regra de negócio (fechar uma
chamada, dar baixa numa mensalidade, aprovar uma pré-matrícula) é função no
banco. Assim a regra vale igual venha de onde vier.

## Começando

```bash
npm run setup                     # instala o front

cp frontend/.env.example frontend/.env
# preencha VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY

npm run db:push                   # aplica as migrations no projeto da nuvem
npm run dev                       # http://localhost:5173
```

Para trabalhar sem tocar na nuvem, com Docker rodando:

```bash
npm run db:start                  # sobe o Supabase local
npm run db:reset                  # migrations + seed de demonstração
```

O seed cria a escolinha "Craque do Amanhã" com 20 atletas, seis semanas de
chamadas, mensalidades e uma pré-matrícula esperando aprovação. Login:
`professor@craquedoamanha.com.br` / `craque123`.

## O que dá para fazer

| Tela | O que faz |
|---|---|
| **Painel** | Números do mês, pendências reais (chamada não feita, mensalidade vencida, ficha esperando) e relatório em PDF |
| **Agenda** | Semana de treinos e amistosos; gera os treinos automaticamente pela grade das turmas |
| **Chamada** | Escolhe o treino, marca P/F/J com motivo e fecha — a frequência é recalculada no banco. Atleta em atraso pode aparecer bloqueado |
| **Alunos** | Ficha completa com foto, histórico de presença, responsável e situação da mensalidade |
| **Financeiro** | Entradas × saídas dos últimos 6 meses, lançamentos de caixa, mensalidades por turma |
| **Cobranças** | Vencidas, a vencer e pagas; lembrete pronto que abre no WhatsApp e fica registrado |
| **Mensagens** | Fila do dia pronta: lembrete a vencer, cobrança atrasada e parabéns de aniversário |
| **Leads** | Funil de interessados, aula experimental, retornos e conversão |
| **Matrículas** | Fichas recebidas pelo link público, para aprovar ou recusar |
| **Nota fiscal** | NFS-e da mensalidade paga, para quem tem CNPJ — o formulário se monta com o que a prefeitura exige |
| **Ajustes** | Dados da escolinha (com CNPJ/CPF), regras de cobrança e planos, link de matrícula, turmas e grade semanal, equipe, conta |

### Cobrança

Cada escolinha liga só o que usa — tudo nasce desligado:

- **Desconto por pagar em dia** (valor fixo ou %, até X dias antes do vencimento)
- **Multa e juros ao mês** no atraso, proporcionais aos dias
- **Planos** bimestral, trimestral, semestral, anual… com desconto próprio
- **Desconto de irmão**, do segundo filho do mesmo responsável em diante
- **Taxa de matrícula**, cobrada uma vez e mostrada no link de matrícula
- **Cobranças avulsas** (uniforme, campeonato) lançadas na ficha do atleta
- **Bloqueio do atleta em atraso**, depois dos dias que o gestor escolher

As regras são copiadas para cada cobrança quando ela nasce — mudar a multa
hoje não altera o que já foi cobrado. O valor do dia (com desconto ou multa)
aparece na ficha, em Cobranças, na mensagem do WhatsApp e no link do
responsável, que paga por **Pix copia e cola com QR code** gerado no próprio
app e baixa o **recibo** do que já pagou.

### Pagamento pelo link (Asaas)

A escolinha conecta a **conta Asaas dela** em Ajustes, colando a chave de
API. A partir daí o link do responsável mostra **boleto, Pix e cartão** da
mensalidade, com a multa, os juros e o desconto que ela configurou — e
quando o pagamento entra, o webhook dá **baixa sozinho**: mensalidade
quitada, dinheiro no caixa e o aviso de atraso some da chamada.

O dinheiro cai na conta da escolinha; a plataforma não entra no caminho. O
Asaas não manda e-mail nem SMS para ninguém: quem mostra a cobrança é o
link. A cobrança só nasce quando o responsável decide pagar, e a chave fica
no servidor, numa tabela que nem o gestor lê.

```
backend/supabase/functions/
  asaas-conectar/   valida a chave, guarda e registra o webhook
  asaas-cobranca/   gera (ou reaproveita) a cobrança do link do responsável
  asaas-webhook/    recebe o evento e dá baixa, sem duplicar
```

### Nota fiscal

Quem decide é a escolinha. Com **CNPJ** e a conta Asaas conectada, a seção
Fiscal em Ajustes se abre; com CPF, ela explica que a emissão exige CNPJ e
para por aí. Assim a pergunta "escolinha de futebol emite nota?" deixa de
precisar de uma resposta única para todo mundo.

O formulário não é fixo: o Asaas diz quais campos **aquele** município exige,
e a tela se monta com a resposta — inscrição municipal, certificado, regime,
o que for. O serviço municipal vem da lista da prefeitura, ou por código
quando ela não publica lista.

A nota sai da mensalidade **já paga**, pelo botão na ficha do atleta. Nota de
serviço não prestado é problema fiscal, e a trava fica no servidor, não no
botão. O número, o PDF e o XML chegam pelo webhook quando a prefeitura
autoriza; se ela recusar, o erro aparece na ficha e dá para tentar de novo.

Os quatro códigos da **reforma tributária** — NBS, situação, classificação e
indicador de operação — são escolhidos de listas buscadas no Asaas, nunca
fixados no código. São obrigatórios para serviços em geral desde 1º de outubro
de 2026 e para o Simples Nacional a partir de 1º de janeiro de 2027.

Nasce manual e desligada: nota errada é pior que nota nenhuma, porque dá
trabalho para cancelar e pode gerar imposto indevido.

### Contrato online

O gestor escreve o contrato em Ajustes (vem um modelo de exemplo para
revisar), com campos que se preenchem sozinhos — `{{aluno}}`,
`{{mensalidade}}`, `{{cpf_responsavel}}`… — e liga o aceite. Quem está
entrando aceita na própria ficha do link de matrícula; quem já é aluno,
pelo link do responsável. Fica guardado o texto exato que a pessoa leu, com
nome, CPF, IP, navegador, data e hora e o hash SHA-256 do texto, e o gestor
baixa o PDF na ficha do atleta. Cada edição do contrato é uma versão nova:
quem já aceitou continua com o texto que leu.

### Mensagens

Lembrar o responsável de pagar e dar parabéns no aniversário são a mesma
coisa com texto diferente: escolher quem recebe hoje, redigir e registrar o
que saiu. Por isso os três avisos dividem uma fila só.

Toda manhã o banco monta a fila do dia — quem **vence daqui a N dias**, quem
**atrasou há N dias** e quem **faz aniversário hoje**. O gestor abre
Mensagens, revisa o texto e manda; o envio abre o WhatsApp com a mensagem
pronta e fica registrado. O lembrete de cobrança entra no mesmo histórico de
sempre, o que a tela de Cobranças já mostra como "último lembrete".

Os modelos são editáveis, com campos que se preenchem sozinhos —
`{{aluno}}`, `{{valor}}`, `{{vencimento}}`, `{{dias_atraso}}`, `{{pix}}`,
`{{link}}` (o link pessoal do responsável). Tudo nasce **desligado**.

Dois cuidados que valem mais que parecem: quem está em atraso **não** recebe
parabéns, porque felicitação e cobrança no mesmo dia queimam a escolinha com
o responsável; e o texto é gravado na fila quando ela é montada, então mudar
o modelo amanhã não reescreve o que já estava para sair.

O WhatsApp não envia sozinho — isso exige a Cloud API da Meta, com conta
verificada e modelo aprovado. O ganho de agora é não precisar mais descobrir
*quem* cobrar: a lista chega pronta. Quando o envio automático entrar, ele
consome a mesma fila; a coluna `canal` já existe para isso.

### Leads

Funil de quem ainda não é aluno: novo → em contato → aula experimental →
ficha enviada → matriculado (ou perdido, com o motivo). O lead entra à mão,
pelo **formulário de aula experimental** (link curto para a bio do
Instagram) ou sozinho, quando a ficha do link de matrícula chega — e aprovar
ou recusar a ficha fecha o lead. Cada lead tem histórico, data de retorno e
aula marcada; o Painel avisa quem retornar e quem vem hoje, e dá para
matricular direto do lead.

No Financeiro, **contas a pagar e a receber** ficam pendentes até serem pagas;
a recorrente (aluguel, salário) já deixa a do mês seguinte lançada.

### Papéis

- **Gestor** — tudo.
- **Professor** — Painel, Agenda, Chamada, Alunos e avaliações. Vê atletas,
  turmas e contato do responsável, mas nenhum valor: mensalidade, caixa,
  cobrança, matrícula e dados da escolinha são só do gestor. A regra está na
  RLS, não só nas telas. Na chamada ele vê o aviso **"Pagamento em atraso"**,
  que aparece também no link do responsável depois da tolerância que o gestor
  configura em Ajustes.

### Atleta em atraso na chamada

O aviso é o primeiro degrau; a escolinha escolhe em Ajustes se quer ir além, e
tudo nasce em **só avisar** — quem não mexer não vê diferença nenhuma.

- **Só avisar** — a tag aparece, o atleta treina normalmente
- **Bloquear, e o gestor libera com um motivo** — o professor não marca
  presença; o gestor libera aquele treino escrevendo o porquê, que fica
  registrado com o nome dele na ficha do atleta
- **Bloquear, sem liberação** — nem o gestor marca; só regularizando

Falta e justificada passam em qualquer modo: elas já dizem que o atleta não
treinou, e recusá-las travaria a chamada da turma inteira por causa de quem
nem apareceu. A liberação vale para **um treino só** — no seguinte, o bloqueio
volta enquanto a mensalidade não for paga, e some no instante em que for.

A recusa mora no `salvar_chamada`, não na tela: o professor não lê
mensalidades, então a tela dele nunca saberia sozinha quem está devendo.

## Testes

```bash
npm test              # tudo
npm run test:unidade  # rápido, sem rede — roda em qualquer lugar
npm run test:banco    # integração: fala com o Supabase de verdade
```

**374 testes.** Os de unidade cobrem as funções puras de formatação e
montam telas num DOM — as públicas e as que têm lógica própria no
navegador — para pegar o que o build não pega: import faltando,
componente indefinido, quebra na primeira pintura.

Os de integração rodam contra o projeto Supabase, sem mock: as regras que
importam (RLS, funções, políticas do Storage) moram no Postgres e só
valem alguma coisa se forem exercitadas lá. Cada arquivo cria a própria
escolinha e a apaga no fim — e a limpeza confere que apagou mesmo, porque
um `delete` sem permissão devolve zero linhas *sem erro*.

Eles usam duas contas fixas, reaproveitadas entre execuções, para não
encher o Authentication de usuário descartável. Na primeira rodada as
contas são criadas sozinhas; para isso a confirmação de e-mail precisa
estar desligada, ou as contas precisam existir antes.

Sem as chaves do Supabase, a suíte de integração é pulada em vez de
falhar — é o que deixa o projeto rodar num clone qualquer, sem conta no
Supabase. **No CI, não**: lá faltar chave é erro, e o job quebra dizendo
quais secrets cadastrar. Um check verde que não rodou nada é pior que um
vermelho: ele afirma que a RLS foi conferida quando ninguém conferiu.

Os secrets que o workflow espera são `VITE_SUPABASE_URL` e
`VITE_SUPABASE_ANON_KEY` (e, para contas de teste próprias, `TESTE_EMAIL`,
`TESTE_EMAIL_2` e `TESTE_SENHA`). Em pull request vindo de fork o job nem
roda, porque o GitHub não expõe secret para fork.

Os testes do Asaas rodam contra as funções servidas localmente e contra um
**Asaas de mentira** (`backend/testes/asaas-falso.mjs`, Node puro, sem
dependência) — sem chave de verdade, sem rede, sem dinheiro. Em três
terminais:

```bash
npm run db:start        # 1. o Supabase local
npm run asaas:falso     # 2. o Asaas de mentira, na 8899
npm run funcoes:servir  # 3. as Edge Functions apontando para ele

SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=<a chave local> \
  npm run test:banco
```

As funções rodam **dentro de um container**: para elas este computador é
`host.docker.internal`, e não `127.0.0.1` — que lá dentro é o loopback do
próprio container. É isso que `backend/testes/funcoes.env` configura. No
Linux esse nome não existe, e o caminho de volta é o gateway da bridge do
Docker; o workflow do CI gera o arquivo dele com esse endereço.

Onde esse par não estiver no ar, os testes do Asaas são pulados.

## Publicação

Hospedado na Netlify. O `netlify.toml` na raiz já traz a build: base
`frontend`, comando `npm run build`, publicação em `dist`.

Antes do primeiro deploy, em **Site configuration → Environment
variables**, cadastre:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

Isso não é opcional: sem elas o build na Netlify **falha**. Fora da
Netlify o build passa, e o site mostraria a tela "Sem configuração".

### Ordem de uma publicação

Sempre a partir da `main`, e o banco antes do site. O merge dispara o deploy
da Netlify na hora, então o que o front novo usa já precisa estar no ar:

1. `npm run db:push` — com a `main` atualizada e as migrations nela;
2. `npm run funcoes:deploy` — publica as Edge Functions;
3. merge — a Netlify publica o front.

Quando a migration ou a função nova ainda está só no PR, são dois merges:
primeiro o do backend (compatível com o front que está no ar), depois
`db:push` e `funcoes:deploy` da `main`, e por último o do front.

O `funcoes:deploy` usa o projeto ligado pelo `supabase link` e publica:

| Função | Para quê |
|---|---|
| `asaas-conectar` | valida a chave da escolinha e registra o webhook |
| `asaas-cobranca` | gera a cobrança do link do responsável |
| `asaas-cancelar` | cancela a cobrança no Asaas |
| `asaas-webhook` | recebe o evento e dá baixa |
| `nf-configurar` | configura a emissão de NFS-e |
| `nf-emitir` | emite a nota da mensalidade paga |

Nenhuma precisa de secret cadastrado à mão: `SUPABASE_URL` e as chaves são
injetadas pelo Supabase, e as URLs do Asaas têm padrão no código.
`ASAAS_URL_SANDBOX` e `ASAAS_URL_PRODUCAO` são só para o Asaas de mentira —
não os cadastre em produção.

E no painel do Supabase (**Authentication → URL Configuration**), inclua o
endereço da Netlify nas *Redirect URLs* — sem isso a recuperação de senha
não volta para o site.

O `vite.config.js` usa `base: '/'`, que é o certo para servir na raiz do
domínio. Se um dia o site for para uma subpasta, esse valor muda junto,
senão todo asset sai com caminho errado e a página abre em branco.

A `anon key` fica visível no bundle, como manda o desenho do Supabase: quem
protege os dados é a RLS, não o segredo da chave.
