-- =============================================================
--  Preparação para o primeiro cliente real
--
--  Uma migration só, em blocos numerados como o pedido:
--
--   0. fuso de Brasília (o dia virava às 21h) e hoje()
--   1. referência entre escolinhas: gatilhos de coerência + defesa nas
--      funções DEFINER (portal, exportar/anonimizar titular, fila)
--   2. contrato: valor e vencimento vêm do banco, não do anônimo
--   3. convite com e-mail exige e-mail confirmado
--   5. pg_cron ligado e geração de mensalidades diária
--   6. primeira mensalidade vence no mínimo 5 dias depois da matrícula
--   7. baixa, estorno e Asaas: sem baixa dupla, sem estorno de baixa
--      manual, alerta para o gestor, fila dispensada, "paga" só com caixa
--   8. brechas menores (delete direto de escolinha, modelos padrão,
--      IP do aceite, fotos da ficha, gen_random_bytes, treino realizado,
--      webhook_token)
--   9. multa até 2% e juros até 1% ao mês
--  10. bloqueio por atraso não recusa chamada de treino passado
--  11. contratos do front: escolinhas.whatsapp, vw_alunos.dia_vencimento_proprio
--  12. índices
--  13. desconto de irmão casando telefone só por dígitos
--
--  Funções reescritas partem da última definição de cada uma nas
--  migrations (a que está aplicada), indicada no comentário de cada bloco.
-- =============================================================


-- =============================================================
-- 0. fuso
--
-- current_date e now()::date seguiam o fuso da sessão, UTC: às 21h de
-- Brasília o "hoje" do banco virava o dia seguinte — multa, desconto,
-- atraso, bloqueio, pago_em e caixa erravam de dia toda noite.
--
-- O jeito do próprio Supabase é fixar o fuso do banco (Database →
-- Configuration → Timezone faz exatamente este ALTER). Vale para toda
-- sessão nova: PostgREST (depois que o pool recicla as conexões), Edge
-- Functions e os jobs do pg_cron, que abrem sessão comum no banco.
--
-- timestamptz não muda: continua guardando o instante em UTC. Muda só a
-- forma de exibir — a API passa a devolver "2026-12-24T10:00:00-03:00"
-- em vez de "...13:00:00+00:00", o mesmo instante; quem faz
-- Date.parse() não sente diferença. O que muda de valor é a conversão
-- timestamptz → date (e current_date), que é justamente o conserto.
--
-- O agendamento do pg_cron NÃO segue este fuso: ele usa cron.timezone,
-- que é configuração do servidor (GMT no Supabase) e não muda por SQL.
-- Por isso os horários abaixo continuam escritos em UTC — e o Brasil não
-- tem horário de verão desde 2019, então 09:00 UTC é sempre 06:00 aqui.
--
-- hoje() é a defesa extra: não depende do fuso da sessão. As funções
-- reescritas aqui usam ela; as outras seguem com current_date, que agora
-- dá o mesmo resultado.
-- =============================================================

do $$
begin
  execute format('alter database %I set timezone to %L', current_database(), 'America/Sao_Paulo');
end;
$$;
set timezone to 'America/Sao_Paulo';   -- o resto desta migration já roda no fuso certo

create or replace function hoje()
returns date
language sql
stable
as $$ select (now() at time zone 'America/Sao_Paulo')::date; $$;

-- os padrões de coluna que guardam "o dia de hoje"
alter table alunos         alter column matriculado_em set default hoje();
alter table lancamentos    alter column data           set default hoje();
alter table avaliacoes     alter column data           set default hoje();
alter table fila_mensagens alter column agendada_para  set default hoje();


-- =============================================================
-- 1. referência entre escolinhas
--
-- As FKs só conferiam que a linha existe, não de quem ela é. Um gestor
-- da escolinha A gravava treino/aluno com turma_id ou responsavel_id da
-- B (ids de turma são públicos pelo escolinha_publica): o treino
-- aparecia no portal dos pais da B, ocupava (turma_id, data, hora) da B
-- e zerava vagas, e exportar/anonimizar titular alcançavam o
-- responsável da B.
--
-- Gatilho e não FK composta: a FK composta exigiria validar tudo que já
-- existe (e um único resíduo travaria a migration). O gatilho vale do
-- insert em diante e, no update, só quando a referência muda — linha
-- antiga torta não impede editar outro campo dela.
--
-- O unique (turma_id, data, hora) de treinos fica como está: com a
-- turma garantidamente da mesma escolinha, ele passa a ser por escolinha
-- na prática. (hora nula não colide com nada — já era assim.)
-- =============================================================

-- Argumentos em pares: coluna, tabela referenciada. A tabela do gatilho
-- e a referenciada têm escolinha_id.
-- DEFINER porque a pergunta é "de que escolinha é esta linha?" e a RLS
-- de quem chama esconderia justamente a linha alheia; a resposta é só
-- passa/não passa, com a mesma mensagem para "não existe" e "é de
-- outra" — não serve de oráculo.
create or replace function tg_trava_escolinha()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  i       integer := 0;
  v_col   text;
  v_tab   text;
  v_ref   text;
  v_esc   uuid;
  v_novo  jsonb := to_jsonb(new);
  v_velho jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
begin
  while i < tg_nargs loop
    v_col := tg_argv[i];
    v_tab := tg_argv[i + 1];
    i := i + 2;

    v_ref := v_novo ->> v_col;
    continue when v_ref is null;
    continue when tg_op = 'UPDATE'
      and v_ref is not distinct from (v_velho ->> v_col)
      and (v_novo ->> 'escolinha_id') is not distinct from (v_velho ->> 'escolinha_id');

    execute format('select escolinha_id from %I where id = $1', v_tab) into v_esc using v_ref::uuid;
    if v_esc is distinct from (v_novo ->> 'escolinha_id')::uuid then
      raise exception 'Referência inválida em %: o registro não é desta escolinha.', v_col
        using errcode = '23503';
    end if;
  end loop;
  return new;
end;
$$;
revoke execute on function tg_trava_escolinha() from public, anon;

do $$
declare
  g record;
begin
  for g in
    select * from (values
      ('treinos',               array['turma_id', 'turmas']),
      ('alunos',                array['turma_id', 'turmas', 'responsavel_id', 'responsaveis']),
      ('presencas',             array['treino_id', 'treinos', 'aluno_id', 'alunos']),
      ('liberacoes',            array['treino_id', 'treinos', 'aluno_id', 'alunos']),
      ('pre_matriculas',        array['turma_id', 'turmas', 'aluno_id', 'alunos']),
      ('leads',                 array['turma_id', 'turmas', 'aluno_id', 'alunos', 'pre_matricula_id', 'pre_matriculas']),
      ('fila_mensagens',        array['aluno_id', 'alunos', 'responsavel_id', 'responsaveis', 'mensalidade_id', 'mensalidades']),
      ('lembretes',             array['mensalidade_id', 'mensalidades']),
      ('lancamentos',           array['mensalidade_id', 'mensalidades']),
      ('contratos_aceites',     array['modelo_id', 'contratos_modelo', 'aluno_id', 'alunos', 'pre_matricula_id', 'pre_matriculas']),
      ('asaas_cobrancas',       array['mensalidade_id', 'mensalidades']),
      ('notas_fiscais',         array['mensalidade_id', 'mensalidades']),
      ('responsaveis_cobranca', array['responsavel_id', 'responsaveis'])
    ) as x(tabela, args)
  loop
    -- o nome começa com "t" de propósito: gatilhos BEFORE rodam em ordem
    -- alfabética, e os que preenchem escolinha_id (presenca_escolinha…)
    -- precisam vir antes
    execute format('drop trigger if exists trava_escolinha on %I', g.tabela);
    execute format(
      'create trigger trava_escolinha before insert or update on %I'
      ' for each row execute function tg_trava_escolinha(%s)',
      g.tabela,
      (select string_agg(quote_literal(a), ', ') from unnest(g.args) a)
    );
  end loop;
end;
$$;

-- avaliacao_notas não tem escolinha_id: o quesito tem de ser da escolinha da avaliação
create or replace function tg_nota_quesito_da_escolinha()
returns trigger
language plpgsql
security definer          -- mesmo motivo de tg_trava_escolinha
set search_path = public
as $$
begin
  if not exists (
    select 1
    from avaliacoes a
    join quesitos_avaliacao q on q.escolinha_id = a.escolinha_id
    where a.id = new.avaliacao_id and q.id = new.quesito_id
  ) then
    raise exception 'Referência inválida em quesito_id: o quesito não é desta escolinha.'
      using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke execute on function tg_nota_quesito_da_escolinha() from public, anon;

drop trigger if exists trava_escolinha on avaliacao_notas;
create trigger trava_escolinha
  before insert or update of avaliacao_id, quesito_id on avaliacao_notas
  for each row execute function tg_nota_quesito_da_escolinha();

-- A chave da fila passa a incluir a escolinha: sem isso, uma linha de
-- outra escolinha com o mesmo (tipo, dia, mensalidade/aluno) bloquearia
-- o lembrete desta.
drop index if exists fila_sem_repetir;
create unique index fila_sem_repetir on fila_mensagens
  (escolinha_id, tipo, agendada_para, coalesce(mensalidade_id, aluno_id));


-- =============================================================
-- 11. contratos do front (vem cedo porque portal e link usam)
-- =============================================================

alter table escolinhas
  add column if not exists whatsapp text check (length(whatsapp) <= 40);

-- Mesma vw_alunos de 20260920100000_contrato.sql, com uma coluna no fim:
-- o dia de vencimento do próprio atleta (null quando herda o da
-- escolinha). `dia_vencimento` continua sendo o efetivo.
create or replace view vw_alunos with (security_invoker = on) as
select
  a.id,
  a.escolinha_id,
  a.turma_id,
  a.responsavel_id,
  a.nome,
  a.numero,
  a.posicao,
  a.nascimento,
  a.foto_path,
  a.observacoes,
  a.autoriza_imagem,
  a.ativo,
  a.matriculado_em,
  t.nome                as turma_nome,
  t.professor           as turma_professor,
  coalesce(ac.mensalidade_centavos, t.mensalidade_centavos, 0) as valor_centavos,
  coalesce(a.dia_vencimento, e.dia_vencimento)                as dia_vencimento,
  r.nome                as responsavel_nome,
  r.parentesco          as responsavel_parentesco,
  r.telefone            as responsavel_telefone,
  r.email               as responsavel_email,
  coalesce(f.treinos, 0)      as treinos,
  coalesce(f.presencas, 0)    as presencas,
  coalesce(f.faltas, 0)       as faltas,
  coalesce(f.justificadas, 0) as justificadas,
  f.frequencia,
  m.id                  as mensalidade_id,
  m.status              as mensalidade_status,
  m.vencimento          as mensalidade_vencimento,
  case
    when m.status = 'aberta' and m.vencimento < current_date
      then (current_date - m.vencimento)
    else 0
  end                   as dias_atraso,
  ac.mensalidade_centavos as mensalidade_propria_centavos,
  ac.plano_id,
  p.nome                as plano_nome,
  p.meses               as plano_meses,
  exists (select 1 from contratos_aceites ca where ca.aluno_id = a.id) as contrato_assinado,
  a.dia_vencimento      as dia_vencimento_proprio
from alunos a
join escolinhas e            on e.id = a.escolinha_id
left join turmas t           on t.id = a.turma_id
left join responsaveis r     on r.id = a.responsavel_id
left join alunos_cobranca ac on ac.aluno_id = a.id
left join planos p           on p.id = ac.plano_id
left join vw_aluno_frequencia f on f.aluno_id = a.id
left join lateral (
  select m.* from mensalidades m
  where m.aluno_id = a.id
    and m.tipo = 'mensalidade'
    and m.competencia <= date_trunc('month', current_date)::date
    and (m.competencia + (m.meses - 1) * interval '1 month') >= date_trunc('month', current_date)
  order by m.competencia desc
  limit 1
) m on true;

grant select on vw_alunos to authenticated;
revoke all on vw_alunos from anon;

-- Link de matrícula. Base: 20260920100000_contrato.sql. Novo: `whatsapp`,
-- e as vagas só contam atleta desta escolinha.
create or replace function escolinha_publica(p_codigo text)
returns jsonb
language plpgsql
stable
security definer          -- o visitante não lê tabela nenhuma; só este JSON
set search_path = public
as $$
declare e record; v jsonb;
begin
  select * into e
  from escolinhas
  where codigo_matricula = upper(btrim(coalesce(p_codigo, '')));

  if not found or not e.matriculas_abertas then
    return null;
  end if;

  select jsonb_build_object(
    'id', e.id,
    'nome', e.nome,
    'cidade', e.cidade,
    'codigo', e.codigo_matricula,
    'whatsapp', e.whatsapp,
    'exige_contrato', (contrato_vigente(e.id)).id is not null,
    'taxa_matricula_centavos', coalesce((
      select taxa_matricula_centavos from config_cobranca where escolinha_id = e.id
    ), 0),
    'turmas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id,
        'nome', t.nome,
        'mensalidade_centavos', t.mensalidade_centavos,
        'vagas', greatest(t.capacidade - (
          select count(*) from alunos a
          where a.turma_id = t.id and a.escolinha_id = e.id and a.ativo
        ), 0)
      ) order by t.ordem, t.nome)
      from turmas t where t.escolinha_id = e.id and t.ativa
    ), '[]'::jsonb)
  ) into v;

  return v;
end;
$$;
grant execute on function escolinha_publica(text) to anon, authenticated;

-- Portal do responsável. Base: 20260922100000_asaas.sql. Novo: `whatsapp`
-- da escolinha, e tudo filtrado pela escolinha do responsável — treino,
-- mensalidade, avaliação e aceite de outra escolinha não aparecem nem que
-- alguma linha antiga aponte para lá.
create or replace function portal_responsavel(p_token text)
returns jsonb
language plpgsql
stable
security definer          -- o link abre sem login; nenhuma tabela é exposta a anon
set search_path = public
as $$
declare r record; v_tol integer; v_hoje date := hoje(); v jsonb;
begin
  select * into r from responsaveis where token = btrim(coalesce(p_token, ''));
  if not found then
    return null;
  end if;

  select tolerancia_atraso into v_tol from escolinhas where id = r.escolinha_id;

  select jsonb_build_object(
    'responsavel', jsonb_build_object('nome', r.nome, 'telefone', r.telefone),
    'escolinha', (
      select jsonb_build_object(
        'nome', e.nome, 'cidade', e.cidade, 'chave_pix', e.chave_pix,
        'razao_social', e.razao_social, 'documento', e.documento,
        'whatsapp', e.whatsapp,
        'aceita_online', escolinha_aceita_online(e.id)
      )
      from escolinhas e where e.id = r.escolinha_id
    ),
    'filhos', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id,
        'nome', a.nome,
        'contrato', case
          when (contrato_vigente(r.escolinha_id)).id is null then null
          else coalesce(
            (select jsonb_build_object('status', 'assinado', 'aceito_em', ca.aceito_em)
               from contratos_aceites ca
              where ca.aluno_id = a.id and ca.escolinha_id = r.escolinha_id
              order by ca.aceito_em desc limit 1),
            jsonb_build_object('status', 'pendente')
          )
        end,
        'numero', a.numero,
        'turma', a.turma_nome,
        'posicao', a.posicao,
        'frequencia', a.frequencia,
        'treinos', a.treinos,
        'presencas', a.presencas,
        'faltas', a.faltas,
        'justificadas', a.justificadas,

        'em_atraso', exists (
          select 1 from mensalidades mm
          where mm.aluno_id = a.id and mm.escolinha_id = r.escolinha_id
            and em_atraso(mm.status, mm.vencimento, v_tol)
        ),

        'proximos_treinos', coalesce((
          select jsonb_agg(jsonb_build_object(
            'data', t.data, 'hora', t.hora, 'local', t.local,
            'tipo', t.tipo, 'adversario', t.adversario
          ) order by t.data, t.hora)
          from treinos t
          where t.turma_id = a.turma_id and t.escolinha_id = r.escolinha_id
            and t.status = 'agendado'
            and t.data >= v_hoje and t.data <= v_hoje + 14
        ), '[]'::jsonb),

        'mensalidades', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', m.id, 'competencia', m.competencia, 'valor_centavos', m.valor_centavos,
            'vencimento', m.vencimento, 'status', m.status, 'pago_em', m.pago_em,
            'avisado_em', m.avisado_em, 'metodo', m.metodo,
            'valor_pago_centavos', m.valor_pago_centavos,
            'tipo', m.tipo, 'descricao', m.descricao, 'meses', m.meses,
            'valor_atualizado_centavos', m.valor_atualizado,
            'desconto_centavos', m.desconto_centavos,
            'desconto_ate', m.vencimento - m.desconto_dias,
            'dias_atraso', case when m.status = 'aberta' and m.vencimento < v_hoje
                                then v_hoje - m.vencimento else 0 end
          ) order by m.competencia desc)
          from (
            select mm.*, valor_atualizado(mm, v_hoje) as valor_atualizado from mensalidades mm
            where mm.aluno_id = a.id and mm.escolinha_id = r.escolinha_id
            order by mm.competencia desc, mm.criada_em desc limit 8
          ) m
        ), '[]'::jsonb),

        -- só as notas; a observação do professor não é para o pai
        'avaliacao', (
          select jsonb_build_object(
            'data', av.data,
            'media', (
              select round(avg(n.nota), 1)
              from avaliacao_notas n where n.avaliacao_id = av.id
            ),
            'notas', coalesce((
              select jsonb_agg(jsonb_build_object('quesito', q.nome, 'nota', n.nota)
                     order by q.ordem, q.nome)
              from avaliacao_notas n
              join quesitos_avaliacao q on q.id = n.quesito_id
              where n.avaliacao_id = av.id
            ), '[]'::jsonb)
          )
          from avaliacoes av
          where av.aluno_id = a.id and av.escolinha_id = r.escolinha_id
          order by av.data desc limit 1
        )
      ) order by a.nome)
      from vw_alunos a
      where a.responsavel_id = r.id and a.escolinha_id = r.escolinha_id and a.ativo
    ), '[]'::jsonb)
  ) into v;

  return v;
end;
$$;
grant execute on function portal_responsavel(text) to anon, authenticated;


-- =============================================================
-- 1 (cont.). exportar e anonimizar titular presos à escolinha do atleta
-- Base: 20261222100000_lgpd_titular.sql. O responsável só entra se for
-- da mesma escolinha do atleta, e a fila de mensagens é filtrada pela
-- escolinha (antes o `or` sem parênteses alcançava a fila de qualquer uma).
-- =============================================================

create or replace function exportar_titular(p_aluno uuid)
returns jsonb
language plpgsql
stable
security definer          -- junta o CPF do cadastro de cobrança; acesso conferido por e_dono()
set search_path = public
as $$
declare
  a      alunos%rowtype;
  v_resp uuid;
  v_ids  uuid[];
  v_tel  text;
  v      jsonb;
begin
  select * into a from alunos where id = p_aluno;
  if not found or not e_dono(a.escolinha_id) then
    raise exception 'Atleta não encontrado.' using errcode = 'P0002';
  end if;

  select r.id, so_digitos(r.telefone) into v_resp, v_tel
  from responsaveis r
  where r.id = a.responsavel_id and r.escolinha_id = a.escolinha_id;

  v_ids := array(select atletas_do_titular(p_aluno));

  select jsonb_build_object(
    'gerado_em', now(),
    'controlador', (
      select jsonb_build_object('escolinha', e.nome, 'razao_social', e.razao_social,
                                'documento', e.documento, 'cidade', e.cidade)
      from escolinhas e where e.id = a.escolinha_id
    ),
    'responsavel', (
      select jsonb_build_object(
        'nome', r.nome, 'parentesco', r.parentesco, 'telefone', r.telefone,
        'email', r.email, 'cadastrado_em', r.criado_em,
        'cpf_para_pagamento_online', rc.cpf
      )
      from responsaveis r
      left join responsaveis_cobranca rc on rc.responsavel_id = r.id and rc.escolinha_id = r.escolinha_id
      where r.id = v_resp
    ),
    'atletas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'nome', x.nome, 'nascimento', x.nascimento, 'posicao', x.posicao, 'numero', x.numero,
        'turma', (select t.nome from turmas t where t.id = x.turma_id and t.escolinha_id = x.escolinha_id),
        'observacoes', x.observacoes, 'autoriza_imagem', x.autoriza_imagem,
        'tem_foto', x.foto_path is not null,
        'ativo', x.ativo, 'matriculado_em', x.matriculado_em,
        'presencas', coalesce((
          select jsonb_agg(jsonb_build_object('data', t.data, 'marca', p.marca, 'motivo', p.motivo)
                 order by t.data)
          from presencas p join treinos t on t.id = p.treino_id
          where p.aluno_id = x.id and p.escolinha_id = x.escolinha_id
        ), '[]'::jsonb),
        'avaliacoes', coalesce((
          select jsonb_agg(jsonb_build_object(
            'data', av.data, 'observacao', av.observacao,
            'notas', coalesce((
              select jsonb_agg(jsonb_build_object('quesito', q.nome, 'nota', n.nota) order by q.ordem)
              from avaliacao_notas n join quesitos_avaliacao q on q.id = n.quesito_id
              where n.avaliacao_id = av.id
            ), '[]'::jsonb)
          ) order by av.data)
          from avaliacoes av where av.aluno_id = x.id and av.escolinha_id = x.escolinha_id
        ), '[]'::jsonb),
        'mensalidades', coalesce((
          select jsonb_agg(jsonb_build_object(
            'competencia', m.competencia, 'tipo', m.tipo, 'descricao', m.descricao,
            'valor_centavos', m.valor_centavos, 'vencimento', m.vencimento, 'status', m.status,
            'pago_em', m.pago_em, 'metodo', m.metodo, 'valor_pago_centavos', m.valor_pago_centavos
          ) order by m.competencia)
          from mensalidades m where m.aluno_id = x.id and m.escolinha_id = x.escolinha_id
        ), '[]'::jsonb),
        'liberacoes_de_treino', coalesce((
          select jsonb_agg(jsonb_build_object('em', l.criado_em, 'motivo', l.motivo) order by l.criado_em)
          from liberacoes l where l.aluno_id = x.id and l.escolinha_id = x.escolinha_id
        ), '[]'::jsonb),
        'contratos_aceitos', coalesce((
          select jsonb_agg(jsonb_build_object(
            'aceito_em', c.aceito_em, 'assinante_nome', c.assinante_nome,
            'assinante_cpf', c.assinante_cpf, 'ip', c.ip, 'navegador', c.user_agent,
            'hash', c.hash, 'texto', c.texto
          ) order by c.aceito_em)
          from contratos_aceites c where c.aluno_id = x.id and c.escolinha_id = x.escolinha_id
        ), '[]'::jsonb)
      ) order by x.nome)
      from alunos x where x.id = any (v_ids) and x.escolinha_id = a.escolinha_id
    ), '[]'::jsonb),
    'fichas_de_matricula', coalesce((
      select jsonb_agg(jsonb_build_object(
        'enviada_em', pm.enviada_em, 'aluno_nome', pm.aluno_nome, 'nascimento', pm.nascimento,
        'resp_nome', pm.resp_nome, 'resp_telefone', pm.resp_telefone, 'resp_email', pm.resp_email,
        'resp_cpf', pm.resp_cpf, 'observacoes', pm.observacoes, 'status', pm.status
      ) order by pm.enviada_em)
      from pre_matriculas pm
      where pm.escolinha_id = a.escolinha_id
        and (pm.aluno_id = any (v_ids) or (v_tel is not null and so_digitos(pm.resp_telefone) = v_tel))
    ), '[]'::jsonb),
    'contatos_de_interesse', coalesce((
      select jsonb_agg(jsonb_build_object(
        'criado_em', ld.criado_em, 'aluno_nome', ld.aluno_nome, 'resp_nome', ld.resp_nome,
        'telefone', ld.telefone, 'email', ld.email, 'etapa', ld.etapa, 'observacoes', ld.observacoes,
        'anotacoes', coalesce((
          select jsonb_agg(jsonb_build_object('em', n.criado_em, 'texto', n.texto) order by n.criado_em)
          from leads_notas n where n.lead_id = ld.id
        ), '[]'::jsonb)
      ) order by ld.criado_em)
      from leads ld
      where ld.escolinha_id = a.escolinha_id
        and (ld.aluno_id = any (v_ids) or (v_tel is not null and so_digitos(ld.telefone) = v_tel))
    ), '[]'::jsonb),
    'mensagens', coalesce((
      select jsonb_agg(jsonb_build_object(
        'tipo', f.tipo, 'telefone', f.telefone, 'texto', f.texto, 'status', f.status,
        'agendada_para', f.agendada_para, 'enviada_em', f.enviada_em
      ) order by f.agendada_para)
      from fila_mensagens f
      where f.escolinha_id = a.escolinha_id
        and (f.aluno_id = any (v_ids) or (v_resp is not null and f.responsavel_id = v_resp))
    ), '[]'::jsonb)
  ) into v;

  return v;
end;
$$;

create or replace function anonimizar_titular(p_aluno uuid, p_confirmacao text)
returns jsonb
language plpgsql
security definer          -- apaga o CPF de cobrança, que o gestor não escreve; acesso conferido por e_dono()
set search_path = public, extensions
as $$
declare
  a       alunos%rowtype;
  v_resp  uuid;
  v_ids   uuid[];
  v_tel   text;
  v_fotos text[];
  x       record;
begin
  select * into a from alunos where id = p_aluno;
  if not found or not e_dono(a.escolinha_id) then
    raise exception 'Atleta não encontrado.' using errcode = 'P0002';
  end if;
  if lower(btrim(coalesce(p_confirmacao, ''))) <> lower(btrim(a.nome)) then
    raise exception 'Digite o nome do atleta exatamente como está na ficha para confirmar.'
      using errcode = '22023';
  end if;

  -- só o responsável desta escolinha; um apontamento torto para outra não alcança ninguém lá
  select r.id, so_digitos(r.telefone) into v_resp, v_tel
  from responsaveis r
  where r.id = a.responsavel_id and r.escolinha_id = a.escolinha_id;

  v_ids := array(
    select id from alunos
    where id in (select atletas_do_titular(p_aluno)) and escolinha_id = a.escolinha_id
  );

  v_fotos := array(
    select foto_path from alunos where id = any (v_ids) and foto_path is not null
    union
    select foto_path from pre_matriculas
     where escolinha_id = a.escolinha_id and foto_path is not null
       and (aluno_id = any (v_ids) or (v_tel is not null and so_digitos(resp_telefone) = v_tel))
  );

  for x in select id, nome from alunos where id = any (v_ids) loop
    update lancamentos l
       set descricao = replace(l.descricao, x.nome, 'Atleta removido')
      from mensalidades m
     where m.id = l.mensalidade_id and m.aluno_id = x.id and l.escolinha_id = a.escolinha_id;
    update mensalidades
       set descricao = replace(descricao, x.nome, 'Atleta removido')
     where aluno_id = x.id and descricao is not null;
  end loop;

  update mensalidades set aviso_obs = null where aluno_id = any (v_ids);
  update lembretes set mensagem = null
   where mensalidade_id in (select id from mensalidades where aluno_id = any (v_ids));
  update presencas set motivo = null where aluno_id = any (v_ids);
  delete from avaliacoes where aluno_id = any (v_ids);
  delete from liberacoes where aluno_id = any (v_ids);

  delete from fila_mensagens
   where escolinha_id = a.escolinha_id
     and (aluno_id = any (v_ids) or (v_resp is not null and responsavel_id = v_resp));
  delete from leads
   where escolinha_id = a.escolinha_id
     and (aluno_id = any (v_ids) or (v_tel is not null and so_digitos(telefone) = v_tel));
  delete from pre_matriculas
   where escolinha_id = a.escolinha_id
     and (aluno_id = any (v_ids) or (v_tel is not null and so_digitos(resp_telefone) = v_tel));

  update alunos
     set nome = 'Atleta removido', numero = null, posicao = null, nascimento = null,
         foto_path = null, observacoes = null, autoriza_imagem = false, ativo = false
   where id = any (v_ids);

  if v_resp is not null then
    delete from responsaveis_cobranca where responsavel_id = v_resp and escolinha_id = a.escolinha_id;
    update responsaveis
       set nome = 'Responsável removido', parentesco = null, telefone = null, email = null,
           token = gerar_token()
     where id = v_resp and escolinha_id = a.escolinha_id;
  end if;

  insert into pedidos_titular (escolinha_id, tipo, atletas, feito_por)
  values (a.escolinha_id, 'exclusao', cardinality(v_ids), auth.uid());

  return jsonb_build_object('atletas', cardinality(v_ids), 'fotos', to_jsonb(v_fotos));
end;
$$;

revoke execute on function exportar_titular(uuid)         from public, anon;
revoke execute on function anonimizar_titular(uuid, text) from public, anon;
grant execute on function exportar_titular(uuid)         to authenticated;
grant execute on function anonimizar_titular(uuid, text) to authenticated;


-- =============================================================
-- 2. contrato: valor e vencimento nunca vêm do anônimo
--
-- render_contrato aceitava `mensalidade_centavos` e `dia_vencimento` de
-- p_dados — e no link de matrícula p_dados é o que o visitante mandar.
-- Dava para aceitar (e guardar como prova) um contrato de R$ 0,01.
--
-- Agora o valor é o combinado com o atleta (alunos_cobranca) ou o da
-- turma, e o dia é o do atleta ou o da escolinha — sempre lidos aqui.
-- O atleta só entra por p_aluno, que nenhuma porta anônima repassa: só
-- o portal, depois de conferir que o atleta é filho do dono do token.
-- Nome do atleta e do responsável vão cortados em 80, como a ficha guarda.
-- =============================================================

drop function if exists render_contrato(text, uuid, jsonb);

create function render_contrato(p_texto text, p_escolinha uuid, p_dados jsonb, p_aluno uuid default null)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  e       escolinhas%rowtype;
  c       config_cobranca%rowtype;
  t       turmas%rowtype;
  v       text := p_texto;
  v_aluno text := left(nullif(btrim(coalesce(p_dados ->> 'aluno_nome', '')), ''), 80);
  v_resp  text := left(nullif(btrim(coalesce(p_dados ->> 'resp_nome', '')), ''), 80);
  nasc    date := nullif(btrim(coalesce(p_dados ->> 'nascimento', '')), '')::date;
  cpf     text := left(regexp_replace(coalesce(p_dados ->> 'resp_cpf', ''), '\D', '', 'g'), 14);
  v_turma uuid := nullif(btrim(coalesce(p_dados ->> 'turma_id', '')), '')::uuid;
  v_valor integer;
  v_dia   smallint;
begin
  select * into e from escolinhas where id = p_escolinha;
  select * into c from config_cobranca where escolinha_id = p_escolinha;

  if p_aluno is not null then
    select a.turma_id, ac.mensalidade_centavos, a.dia_vencimento
      into v_turma, v_valor, v_dia
    from alunos a
    left join alunos_cobranca ac on ac.aluno_id = a.id
    where a.id = p_aluno and a.escolinha_id = p_escolinha;
  end if;

  select * into t from turmas where id = v_turma and escolinha_id = p_escolinha;

  v := replace(v, '{{escolinha}}', coalesce(e.razao_social, e.nome));
  v := replace(v, '{{documento_escolinha}}', coalesce(formatar_documento(e.documento), '—'));
  v := replace(v, '{{cidade}}', coalesce(nullif(e.cidade, ''), '—'));
  v := replace(v, '{{aluno}}', coalesce(v_aluno, '—'));
  v := replace(v, '{{nascimento}}', coalesce(to_char(nasc, 'DD/MM/YYYY'), '—'));
  v := replace(v, '{{responsavel}}', coalesce(v_resp, '—'));
  v := replace(v, '{{cpf_responsavel}}', coalesce(formatar_documento(nullif(cpf, '')), '—'));
  v := replace(v, '{{turma}}', coalesce(t.nome, 'a definir pela escolinha'));
  v := replace(v, '{{mensalidade}}',
    coalesce(formatar_brl(coalesce(v_valor, t.mensalidade_centavos)), 'o valor da turma'));
  v := replace(v, '{{vencimento}}', coalesce(v_dia, e.dia_vencimento)::text);
  v := replace(v, '{{taxa_matricula}}',
    case when coalesce(c.taxa_matricula_centavos, 0) > 0 then formatar_brl(c.taxa_matricula_centavos) else 'isenta' end);
  v := replace(v, '{{multa}}', trim_scale(coalesce(c.multa_percentual, 0)) || '%');
  v := replace(v, '{{juros}}', trim_scale(coalesce(c.juros_mes_percentual, 0)) || '% ao mês');
  v := replace(v, '{{data}}', to_char(hoje(), 'DD/MM/YYYY'));
  return v;
end;
$$;
-- interna: só as funções DEFINER chamam
revoke execute on function render_contrato(text, uuid, jsonb, uuid) from public, anon, authenticated;

-- contrato_publico e enviar_pre_matricula chamam render_contrato com três
-- argumentos: caem na nova, com p_aluno nulo, sem precisar reescrevê-las.
-- As duas do portal passam o atleta. Base: 20260920100000_contrato.sql.
create or replace function contrato_portal(p_token text, p_aluno uuid, p_nome text, p_cpf text)
returns jsonb
language plpgsql
stable
security definer          -- porta do anônimo, a partir do token do responsável
set search_path = public
as $$
declare d jsonb; m contratos_modelo%rowtype; v text;
begin
  d := dados_contrato_portal(p_token, p_aluno, p_nome, p_cpf);
  m := contrato_vigente((d ->> 'escolinha_id')::uuid);
  if m.id is null then
    return null;
  end if;
  v := render_contrato(m.texto, (d ->> 'escolinha_id')::uuid, d, (d ->> 'aluno_id')::uuid);
  return jsonb_build_object('versao', m.versao, 'texto', v, 'hash', hash_texto(v));
end;
$$;
grant execute on function contrato_portal(text, uuid, text, text) to anon, authenticated;

create or replace function aceitar_contrato_portal(
  p_token text, p_aluno uuid, p_nome text, p_cpf text, p_hash text
)
returns jsonb
language plpgsql
security definer          -- porta do anônimo; grava a prova numa tabela que ninguém escreve
set search_path = public
as $$
declare d jsonb; m contratos_modelo%rowtype; v text; o jsonb; v_id uuid;
begin
  if length(btrim(coalesce(p_nome, ''))) < 5 then
    raise exception 'Informe o nome completo de quem aceita.' using errcode = '22023';
  end if;
  if not cpf_valido(p_cpf) then
    raise exception 'CPF inválido — confira os números.' using errcode = '22023';
  end if;

  d := dados_contrato_portal(p_token, p_aluno, p_nome, p_cpf);
  m := contrato_vigente((d ->> 'escolinha_id')::uuid);
  if m.id is null then
    raise exception 'A escolinha não pede contrato no momento.' using errcode = 'P0002';
  end if;
  if exists (select 1 from contratos_aceites where aluno_id = p_aluno) then
    return jsonb_build_object('ok', true, 'ja_assinado', true);
  end if;

  v := render_contrato(m.texto, (d ->> 'escolinha_id')::uuid, d, (d ->> 'aluno_id')::uuid);
  if hash_texto(v) <> coalesce(p_hash, '') then
    raise exception 'O contrato foi atualizado. Leia de novo antes de aceitar.' using errcode = '22023';
  end if;

  o := origem_requisicao();
  insert into contratos_aceites (
    escolinha_id, modelo_id, aluno_id, aluno_nome, assinante_nome, assinante_cpf,
    texto, hash, ip, user_agent, origem
  )
  values (
    (d ->> 'escolinha_id')::uuid, m.id, p_aluno, d ->> 'aluno_nome', left(btrim(p_nome), 80),
    regexp_replace(p_cpf, '\D', '', 'g'), v, hash_texto(v),
    nullif(o ->> 'ip', ''), o ->> 'user_agent', 'portal'
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'ja_assinado', false, 'id', v_id);
end;
$$;
grant execute on function aceitar_contrato_portal(text, uuid, text, text, text) to anon, authenticated;


-- =============================================================
-- 3. convite com e-mail só para conta com aquele e-mail CONFIRMADO
-- Base: 20261221100000_equipe_so_por_convite.sql. O e-mail passa a vir
-- de auth.users (o do JWT pode estar velho depois de uma troca de e-mail)
-- e precisa estar confirmado: sem isso, quem criasse uma conta com o
-- e-mail de outra pessoa — sem acesso à caixa dela — aceitava o convite.
-- Os dois avisos saem com P0001 para o texto chegar à tela.
-- =============================================================

create or replace function aceitar_convite(p_token text)
returns uuid
language plpgsql
security definer          -- quem aceita ainda não é membro: passa por fora da RLS
set search_path = public
as $$
declare c record; v_email text; v_confirmado timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Entre na sua conta antes de aceitar o convite.' using errcode = '42501';
  end if;

  select * into c from convites where token = btrim(coalesce(p_token, '')) for update;
  if not found then
    raise exception 'Convite não encontrado.' using errcode = 'P0002';
  end if;
  if c.aceito_em is not null then
    raise exception 'Este convite já foi usado.' using errcode = '22023';
  end if;
  if c.expira_em < now() then
    raise exception 'Este convite expirou. Peça um novo à coordenação.' using errcode = '22023';
  end if;

  if nullif(btrim(c.email), '') is not null then
    select u.email, u.email_confirmed_at into v_email, v_confirmado
    from auth.users u where u.id = auth.uid();

    if lower(btrim(c.email)) <> lower(btrim(coalesce(v_email, ''))) then
      raise exception 'Este convite foi feito para %. Entre com essa conta para aceitar.', c.email
        using errcode = 'P0001';
    end if;
    if v_confirmado is null then
      raise exception 'Confirme o seu e-mail (pelo link que chegou no cadastro) antes de aceitar o convite.'
        using errcode = 'P0001';
    end if;
  end if;

  insert into membros (escolinha_id, perfil_id, papel)
  values (c.escolinha_id, auth.uid(), c.papel)
  on conflict (escolinha_id, perfil_id) do nothing;

  update convites set aceito_em = now(), aceito_por = auth.uid() where id = c.id;

  return c.escolinha_id;
end;
$$;
revoke execute on function aceitar_convite(text) from public, anon;
grant execute on function aceitar_convite(text) to authenticated;


-- =============================================================
-- 6 e 13. geração das mensalidades
-- Base: 20260919100000_regras_cobranca.sql. Mudam três coisas:
--   · o vencimento nunca é anterior a matriculado_em + 5 dias — quem
--     entra no dia 20 de uma escolinha que vence dia 5 não nasce em
--     atraso (nem com multa);
--   · irmão é quem tem responsável com o mesmo telefone em dígitos, não
--     só o mesmo responsavel_id — o mesmo pai cadastrado duas vezes,
--     com o telefone escrito de jeitos diferentes, também conta;
--   · o "mês de hoje" vem de hoje().
-- =============================================================

create or replace function gerar_mensalidades(p_escolinha uuid, p_competencia date default null)
returns integer
language plpgsql
as $$
declare
  v_comp    date := date_trunc('month', coalesce(p_competencia, hoje()))::date;
  v_criadas integer;
begin
  with base as (
    select
      a.id,
      a.escolinha_id,
      a.matriculado_em,
      coalesce(ac.mensalidade_centavos, t.mensalidade_centavos, 0) as mensal,
      coalesce(p.meses, 1)                   as meses,
      coalesce(p.desconto_percentual, 0)     as desc_plano,
      p.nome                                 as plano_nome,
      coalesce(a.dia_vencimento, e.dia_vencimento) as dia,
      coalesce(c.desconto_irmao_percentual, 0)     as desc_irmao,
      -- o irmão mais antigo na escolinha paga cheio; os outros têm desconto
      a.responsavel_id is not null and row_number() over (
        partition by coalesce(so_digitos(r.telefone), a.responsavel_id::text)
        order by a.matriculado_em, a.criado_em, a.id
      ) > 1                                  as e_irmao
    from alunos a
    join escolinhas e            on e.id = a.escolinha_id
    left join turmas t           on t.id = a.turma_id and t.escolinha_id = a.escolinha_id
    left join responsaveis r     on r.id = a.responsavel_id and r.escolinha_id = a.escolinha_id
    left join alunos_cobranca ac on ac.aluno_id = a.id
    left join planos p           on p.id = ac.plano_id and p.ativo
    left join config_cobranca c  on c.escolinha_id = a.escolinha_id
    where a.escolinha_id = p_escolinha and a.ativo
  ),
  calc as (
    select
      b.*,
      round(
        b.mensal * b.meses
        * (1 - b.desc_plano / 100.0)
        * (1 - case when b.e_irmao then b.desc_irmao else 0 end / 100.0)
      )::integer as valor
    from base b
    where date_trunc('month', b.matriculado_em) <= v_comp
      and not exists (
        select 1 from mensalidades m
        where m.aluno_id = b.id
          and m.tipo = 'mensalidade'
          and m.competencia <= v_comp
          and (m.competencia + (m.meses - 1) * interval '1 month') >= v_comp
      )
  ),
  novas as (
    insert into mensalidades (
      escolinha_id, aluno_id, competencia, valor_centavos, vencimento, status,
      tipo, meses, descricao
    )
    select
      c.escolinha_id,
      c.id,
      v_comp,
      c.valor,
      greatest((v_comp + (c.dia - 1) * interval '1 day')::date, c.matriculado_em + 5),
      case when c.valor = 0 then 'isenta'::status_mensalidade else 'aberta'::status_mensalidade end,
      'mensalidade',
      c.meses,
      nullif(concat_ws(' · ',
        case when c.meses > 1 then c.plano_nome || ' (' || c.meses || ' meses)' end,
        case when c.desc_plano > 0 then '−' || trim_scale(c.desc_plano) || '% do plano' end,
        case when c.e_irmao and c.desc_irmao > 0 then '−' || trim_scale(c.desc_irmao) || '% de irmão' end
      ), '')
    from calc c
    on conflict (aluno_id, competencia) where tipo = 'mensalidade' do nothing
    returning 1
  )
  select count(*) into v_criadas from novas;

  return v_criadas;
end;
$$;
revoke execute on function gerar_mensalidades(uuid, date) from public, anon;
grant execute on function gerar_mensalidades(uuid, date) to authenticated;

-- Irmão pela ficha do link: o responsável é reaproveitado casando o
-- telefone só por dígitos ("(62) 9 9999-0000" = "62999990000").
-- Base: 20260906100300_foto_matricula.sql.
create or replace function aprovar_pre_matricula(
  p_id uuid,
  p_turma_id uuid default null,
  p_numero smallint default null
)
returns uuid
language plpgsql
as $$
declare
  pm      record;
  v_resp  uuid;
  v_aluno uuid;
  v_turma uuid;
  v_num   smallint;
begin
  select * into pm from pre_matriculas where id = p_id for update;
  if not found then
    raise exception 'Pré-matrícula não encontrada.' using errcode = 'P0002';
  end if;
  if pm.status <> 'pendente' then
    raise exception 'Esta pré-matrícula já foi decidida.' using errcode = '22023';
  end if;

  v_turma := coalesce(p_turma_id, pm.turma_id);
  v_num   := coalesce(p_numero, proximo_numero(pm.escolinha_id));

  select id into v_resp
  from responsaveis
  where escolinha_id = pm.escolinha_id
    and so_digitos(telefone) = so_digitos(pm.resp_telefone)
  order by criado_em
  limit 1;

  if v_resp is null then
    insert into responsaveis (escolinha_id, nome, parentesco, telefone, email)
    values (pm.escolinha_id, pm.resp_nome, pm.resp_parentesco, pm.resp_telefone, pm.resp_email)
    returning id into v_resp;
  end if;

  insert into alunos (
    escolinha_id, turma_id, responsavel_id, nome, numero, posicao,
    nascimento, observacoes, autoriza_imagem, foto_path
  )
  values (
    pm.escolinha_id, v_turma, v_resp, pm.aluno_nome, v_num, pm.posicao,
    pm.nascimento, pm.observacoes, pm.autoriza_imagem, pm.foto_path
  )
  returning id into v_aluno;

  update pre_matriculas
     set status = 'aprovada', aluno_id = v_aluno,
         decidida_em = now(), decidida_por = auth.uid()
   where id = p_id;

  perform gerar_mensalidades(pm.escolinha_id, hoje());

  return v_aluno;
end;
$$;
revoke execute on function aprovar_pre_matricula(uuid, uuid, smallint) from public, anon;
grant execute on function aprovar_pre_matricula(uuid, uuid, smallint) to authenticated;


-- =============================================================
-- 9. multa até 2% (CDC art. 52 § 1º) e juros até 1% ao mês
--
-- A configuração é ajustada ao teto e passa a ter o teto como check: é
-- regra para o futuro, e o que já foi cobrado não muda (cada cobrança
-- guarda a própria cópia). A cópia na hora de nascer também é cortada no
-- teto — vale para quem insere cobrança com multa própria.
-- =============================================================

update config_cobranca
   set multa_percentual     = least(multa_percentual, 2),
       juros_mes_percentual = least(juros_mes_percentual, 1)
 where multa_percentual > 2 or juros_mes_percentual > 1;

alter table config_cobranca drop constraint if exists multa_no_limite_legal;
alter table config_cobranca drop constraint if exists juros_no_limite_legal;
alter table config_cobranca
  add constraint multa_no_limite_legal check (multa_percentual <= 2),
  add constraint juros_no_limite_legal check (juros_mes_percentual <= 1);

-- Base: 20260919100000_regras_cobranca.sql
create or replace function tg_mensalidade_regras()
returns trigger
language plpgsql
security definer          -- lê config_cobranca mesmo quando quem insere é a rotina
set search_path = public
as $$
declare c config_cobranca%rowtype;
begin
  select * into c from config_cobranca where escolinha_id = new.escolinha_id;

  new.multa_percentual     := least(coalesce(new.multa_percentual, c.multa_percentual, 0), 2);
  new.juros_mes_percentual := least(coalesce(new.juros_mes_percentual, c.juros_mes_percentual, 0), 1);
  new.desconto_dias        := coalesce(new.desconto_dias, c.desconto_dias, 0);

  if new.desconto_centavos is null then
    new.desconto_centavos := case
      when new.tipo <> 'mensalidade' or coalesce(c.desconto_valor, 0) = 0 then 0
      when c.desconto_tipo = 'fixo' then least(c.desconto_valor::integer, new.valor_centavos)
      else round(new.valor_centavos * c.desconto_valor / 100)::integer
    end;
  end if;

  return new;
end;
$$;


-- =============================================================
-- 7. baixa, estorno e Asaas
-- =============================================================

-- de onde veio a baixa: o id da cobrança do Asaas que pagou, ou nulo
-- quando foi o gestor quem registrou
alter table mensalidades add column if not exists baixa_asaas_id text;

-- o que já foi pago pelo Asaas antes desta coluna existir
update mensalidades m
   set baixa_asaas_id = c.asaas_id
  from asaas_cobrancas c
 where c.mensalidade_id = m.id
   and m.status = 'paga'
   and m.baixa_asaas_id is null
   and c.status in ('RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH');

-- ---------------------------------------------------------------
-- alertas para o gestor: o que o webhook não pôde resolver sozinho
-- ---------------------------------------------------------------
create table if not exists alertas_financeiros (
  id             uuid primary key default gen_random_uuid(),
  escolinha_id   uuid not null references escolinhas (id) on delete cascade,
  mensalidade_id uuid references mensalidades (id) on delete set null,
  tipo           text not null check (tipo in (
                   'pagamento_em_cobranca_fechada',  -- o Asaas recebeu, mas já estava paga/cancelada/isenta
                   'estorno_nao_aplicado',           -- o Asaas desfez, mas a baixa não era dele
                   'estorno_asaas',                  -- o Asaas desfez a baixa dele: voltou a ficar em aberto
                   'falha_na_baixa'                  -- o pagamento chegou e a baixa deu erro
                 )),
  asaas_id       text,
  valor_centavos integer,
  mensagem       text not null,
  criado_em      timestamptz not null default now(),
  resolvido_em   timestamptz,
  resolvido_por  uuid references perfis (id) on delete set null
);
create index if not exists alertas_financeiros_abertos
  on alertas_financeiros (escolinha_id, criado_em desc) where resolvido_em is null;
create index if not exists alertas_financeiros_mensalidade on alertas_financeiros (mensalidade_id);
-- o mesmo aviso do Asaas (CONFIRMED e depois RECEIVED, reenvio) não vira dois alertas
create unique index if not exists alertas_financeiros_sem_repetir
  on alertas_financeiros (escolinha_id, tipo, asaas_id) where asaas_id is not null;

drop trigger if exists trava_escolinha on alertas_financeiros;
create trigger trava_escolinha before insert or update on alertas_financeiros
  for each row execute function tg_trava_escolinha('mensalidade_id', 'mensalidades');

alter table alertas_financeiros enable row level security;
drop policy if exists "gestor lê alertas" on alertas_financeiros;
drop policy if exists "gestor resolve alertas" on alertas_financeiros;
create policy "gestor lê alertas" on alertas_financeiros for select to authenticated
  using (e_dono(escolinha_id));
create policy "gestor resolve alertas" on alertas_financeiros for update to authenticated
  using (e_dono(escolinha_id)) with check (e_dono(escolinha_id));
revoke all on alertas_financeiros from anon, authenticated;
grant select on alertas_financeiros to authenticated;
grant update (resolvido_em, resolvido_por) on alertas_financeiros to authenticated;

create or replace function resolver_alerta_financeiro(p_id uuid)
returns void
language plpgsql
as $$
begin
  update alertas_financeiros
     set resolvido_em = now(), resolvido_por = auth.uid()
   where id = p_id and resolvido_em is null;
  if not found and not exists (select 1 from alertas_financeiros where id = p_id) then
    raise exception 'Alerta não encontrado.' using errcode = 'P0002';
  end if;
end;
$$;
revoke execute on function resolver_alerta_financeiro(uuid) from public, anon;
grant execute on function resolver_alerta_financeiro(uuid) to authenticated;

-- interna: grava o alerta sem repetir
create or replace function anotar_alerta_financeiro(
  p_escolinha uuid, p_mensalidade uuid, p_tipo text, p_asaas_id text, p_valor integer, p_mensagem text
)
returns void
language sql
security definer          -- escreve numa tabela que o gestor só lê
set search_path = public
as $$
  insert into alertas_financeiros (escolinha_id, mensalidade_id, tipo, asaas_id, valor_centavos, mensagem)
  values (p_escolinha, p_mensalidade, p_tipo, p_asaas_id, p_valor, left(p_mensagem, 500))
  on conflict do nothing;
$$;
revoke execute on function anotar_alerta_financeiro(uuid, uuid, text, text, integer, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------
-- registrar_pagamento: só cobrança em aberto, com a linha travada
-- Base: 20260919100000_regras_cobranca.sql. Assinatura igual.
-- Antes, registrar de novo uma paga trocava método, data e valor do que
-- já estava no caixa; dois cliques simultâneos (ou o gestor e o webhook)
-- davam baixa duas vezes.
-- ---------------------------------------------------------------
create or replace function registrar_pagamento(
  p_mensalidade uuid,
  p_metodo text default 'pix',
  p_data date default null,
  p_valor integer default null
)
returns integer
language plpgsql
as $$
declare
  m       mensalidades%rowtype;
  v_data  date;
  v_valor integer;
begin
  select * into m from mensalidades where id = p_mensalidade for update;
  if not found then
    raise exception 'Mensalidade não encontrada.' using errcode = 'P0002';
  end if;
  if m.status <> 'aberta' then
    raise exception '%', case m.status
      when 'paga' then 'Esta cobrança já foi paga' || coalesce(' em ' || to_char(m.pago_em, 'DD/MM/YYYY'), '')
                       || '. Para corrigir, estorne antes de registrar de novo.'
      when 'cancelada' then 'Esta cobrança está cancelada: não dá para dar baixa nela.'
      else 'Esta cobrança é isenta: não há o que receber.'
    end using errcode = '22023';
  end if;
  if p_valor is not null and p_valor <= 0 then
    raise exception 'Informe o valor recebido.' using errcode = '22023';
  end if;

  v_data  := coalesce(p_data, hoje());
  v_valor := coalesce(p_valor, valor_atualizado(m, v_data));

  update mensalidades
     set status = 'paga',
         pago_em = v_data,
         metodo = p_metodo,
         valor_pago_centavos = v_valor,
         baixa_asaas_id = null
   where id = p_mensalidade;

  insert into lancamentos (escolinha_id, descricao, tipo, valor_centavos, data, categoria, mensalidade_id)
  select m.escolinha_id,
         case when m.tipo = 'avulsa'
              then coalesce(m.descricao, 'Cobrança') || ' · ' || a.nome
              else 'Mensalidade ' || a.nome || ' · ' || to_char(m.competencia, 'MM/YYYY') end,
         'entrada',
         v_valor,
         v_data,
         case when m.tipo = 'avulsa' then 'Cobrança avulsa' else 'Mensalidade' end,
         m.id
  from alunos a where a.id = m.aluno_id
  on conflict (mensalidade_id) where mensalidade_id is not null do update
    set valor_centavos = excluded.valor_centavos,
        data = excluded.data;

  return v_valor;
end;
$$;
revoke execute on function registrar_pagamento(uuid, text, date, integer) from public, anon;
grant execute on function registrar_pagamento(uuid, text, date, integer) to authenticated;

-- Base: 20260919100000_regras_cobranca.sql. Só desfaz o que está pago:
-- estornar uma cancelada não pode reabri-la.
create or replace function estornar_pagamento(p_mensalidade uuid)
returns void
language plpgsql
as $$
begin
  if exists (select 1 from mensalidades where id = p_mensalidade and status = 'paga') then
    delete from lancamentos where mensalidade_id = p_mensalidade;
    update mensalidades
       set status = 'aberta', pago_em = null, metodo = null, valor_pago_centavos = null,
           baixa_asaas_id = null
     where id = p_mensalidade;
  end if;
end;
$$;
revoke execute on function estornar_pagamento(uuid) from public, anon;
grant execute on function estornar_pagamento(uuid) to authenticated;

-- ---------------------------------------------------------------
-- webhook: baixa
-- Base: 20261220100000_brechas.sql. Assinatura igual. Nunca lança: erro
-- aqui vira 500 no webhook, o Asaas reenvia sem parar e trava a fila de
-- eventos. O que não dá para resolver vira alerta para o gestor.
-- ---------------------------------------------------------------
create or replace function asaas_dar_baixa(
  p_escolinha uuid,
  p_asaas_id text,
  p_valor_centavos integer,
  p_data date,
  p_metodo text
)
returns uuid
language plpgsql
security definer          -- o webhook não tem usuário logado
set search_path = public
as $$
declare
  c      asaas_cobrancas%rowtype;
  m      mensalidades%rowtype;
  v_erro text;
begin
  select * into c from asaas_cobrancas
   where asaas_id = p_asaas_id and escolinha_id = p_escolinha
   for update;
  if not found then
    return null;
  end if;

  select * into m from mensalidades
   where id = c.mensalidade_id and escolinha_id = p_escolinha
   for update;
  if not found then
    return null;
  end if;

  update asaas_cobrancas
     set status = 'RECEIVED', atualizada_em = now()
   where mensalidade_id = c.mensalidade_id;

  if m.status = 'aberta' then
    begin
      perform registrar_pagamento(m.id, coalesce(p_metodo, 'asaas'), p_data, nullif(p_valor_centavos, 0));
      update mensalidades set baixa_asaas_id = p_asaas_id where id = m.id;
    exception when others then
      get stacked diagnostics v_erro = message_text;
      perform anotar_alerta_financeiro(p_escolinha, m.id, 'falha_na_baixa', p_asaas_id, p_valor_centavos,
        'O Asaas confirmou o pagamento desta cobrança, mas a baixa automática falhou (' || v_erro
        || '). Registre o pagamento à mão.');
    end;
  elsif m.status = 'paga' and m.baixa_asaas_id = p_asaas_id then
    null;   -- a mesma baixa avisada de novo (CONFIRMED e depois RECEIVED)
  else
    perform anotar_alerta_financeiro(p_escolinha, m.id, 'pagamento_em_cobranca_fechada', p_asaas_id, p_valor_centavos,
      'O Asaas recebeu ' || formatar_brl(coalesce(p_valor_centavos, 0)) || ' por esta cobrança, mas ela já estava '
      || case m.status when 'paga' then 'paga' when 'cancelada' then 'cancelada' else 'isenta' end
      || '. Confira se houve pagamento em dobro e, se for o caso, devolva pelo Asaas.');
  end if;

  return m.id;
end;
$$;

-- ---------------------------------------------------------------
-- webhook: estorno, chargeback, cobrança apagada, dinheiro desfeito
-- Base: 20261220100000_brechas.sql. Assinatura igual.
--
-- Só desfaz a baixa que veio DESTA cobrança do Asaas. Baixa manual não
-- é tocada — o asaas-cancelar apaga a cobrança do Asaas depois da baixa
-- manual, e o PAYMENT_DELETED que volta não pode reabrir a mensalidade.
--
-- Cobrança apagada fica como DELETED aqui, para o asaas-cobranca não
-- reaproveitá-la. O status vem de p_status, mas o evento que acabou de
-- chegar (gravado em asaas_eventos antes desta chamada) também diz se
-- foi PAYMENT_DELETED — o webhook manda o status do pagamento, não o
-- nome do evento.
-- ---------------------------------------------------------------
create or replace function asaas_desfazer_baixa(p_escolinha uuid, p_asaas_id text, p_status text)
returns uuid
language plpgsql
security definer          -- o webhook não tem usuário logado
set search_path = public
as $$
declare
  c        asaas_cobrancas%rowtype;
  m        mensalidades%rowtype;
  v_evento record;
  v_status text;
begin
  select * into c from asaas_cobrancas
   where asaas_id = p_asaas_id and escolinha_id = p_escolinha
   for update;
  if not found then
    return null;
  end if;

  select tipo, payload into v_evento
  from asaas_eventos
  where escolinha_id = p_escolinha and payload -> 'payment' ->> 'id' = p_asaas_id
  order by recebido_em desc
  limit 1;

  v_status := case
    when upper(btrim(coalesce(p_status, ''))) in ('DELETED', 'PAYMENT_DELETED')
      or v_evento.tipo = 'PAYMENT_DELETED'
      or (v_evento.payload -> 'payment' ->> 'deleted') = 'true'
      then 'DELETED'
    else coalesce(nullif(btrim(p_status), ''), 'DESFEITA')
  end;

  update asaas_cobrancas set status = v_status, atualizada_em = now()
   where mensalidade_id = c.mensalidade_id;

  select * into m from mensalidades
   where id = c.mensalidade_id and escolinha_id = p_escolinha
   for update;

  if found and m.status = 'paga' then
    if m.baixa_asaas_id is not distinct from p_asaas_id and v_status <> 'DELETED' then
      perform estornar_pagamento(m.id);
      perform anotar_alerta_financeiro(p_escolinha, m.id, 'estorno_asaas', p_asaas_id, m.valor_pago_centavos,
        'O Asaas desfez o pagamento desta cobrança (' || v_status
        || '). A mensalidade voltou a ficar em aberto e saiu do caixa.');
    elsif v_status <> 'DELETED' then
      perform anotar_alerta_financeiro(p_escolinha, m.id, 'estorno_nao_aplicado', p_asaas_id, m.valor_pago_centavos,
        'O Asaas informou ' || v_status || ' numa cobrança desta mensalidade, mas a baixa daqui não veio dela'
        || ' (foi registrada à mão ou por outra cobrança). Nada foi desfeito: confira com o responsável.');
    elsif m.baixa_asaas_id is not distinct from p_asaas_id then
      perform anotar_alerta_financeiro(p_escolinha, m.id, 'estorno_nao_aplicado', p_asaas_id, m.valor_pago_centavos,
        'A cobrança do Asaas que pagou esta mensalidade foi apagada lá. A baixa daqui foi mantida: confira no Asaas.');
    end if;
    -- DELETED de cobrança que não pagou nada (baixa manual, cancelamento): só limpeza
  end if;

  return c.mensalidade_id;
end;
$$;

revoke execute on function
  asaas_dar_baixa(uuid, text, integer, date, text),
  asaas_desfazer_baixa(uuid, text, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------
-- saiu de 'aberta': lembretes pendentes dela não saem mais
-- INVOKER: quem muda o status (gestor, ou a função DEFINER do webhook)
-- já pode mexer na fila da escolinha.
-- ---------------------------------------------------------------
create or replace function tg_mensalidade_sai_de_aberta()
returns trigger
language plpgsql
as $$
begin
  update fila_mensagens
     set status = 'dispensada'
   where mensalidade_id = new.id and status = 'pendente';
  return null;
end;
$$;

drop trigger if exists dispensa_lembretes on mensalidades;
create trigger dispensa_lembretes
  after update of status on mensalidades
  for each row
  when (old.status = 'aberta' and new.status <> 'aberta')
  execute function tg_mensalidade_sai_de_aberta();

-- ---------------------------------------------------------------
-- 'paga' só com o lançamento no caixa
-- O gestor tem update na tabela (cancela, isenta, ajusta vencimento) e
-- podia marcar 'paga' direto, sem entrada no caixa, sem valor pago.
-- Conferido no fim da transação: registrar_pagamento muda o status
-- antes de lançar, e o seed também. Só olha a passagem para 'paga' —
-- linha antiga paga sem lançamento não trava edição de outro campo.
-- DEFINER porque roda no COMMIT, fora da função que deu a baixa: quem
-- está na ponta pode ser o gestor ou o webhook, e a resposta só depende
-- de existir o lançamento.
-- ---------------------------------------------------------------
create or replace function tg_paga_tem_lancamento()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from mensalidades where id = new.id and status = 'paga')
     and not exists (select 1 from lancamentos where mensalidade_id = new.id) then
    raise exception 'Para marcar como paga use "Registrar pagamento": a baixa precisa da entrada no caixa.'
      using errcode = '22023';
  end if;
  return null;
end;
$$;
revoke execute on function tg_paga_tem_lancamento() from public, anon;

drop trigger if exists paga_tem_lancamento on mensalidades;
drop trigger if exists paga_tem_lancamento_ao_mudar on mensalidades;
create constraint trigger paga_tem_lancamento
  after insert on mensalidades
  deferrable initially deferred
  for each row when (new.status = 'paga')
  execute function tg_paga_tem_lancamento();
create constraint trigger paga_tem_lancamento_ao_mudar
  after update of status on mensalidades
  deferrable initially deferred
  for each row when (new.status = 'paga' and old.status is distinct from 'paga')
  execute function tg_paga_tem_lancamento();


-- =============================================================
-- 10. chamada: o bloqueio por atraso só olha para a frente
-- Base: 20260923100000_bloqueio_inadimplencia.sql. Chamada de treino que
-- já passou (feita sem sinal e sincronizada depois, ou acertada no dia
-- seguinte) registra o que aconteceu; recusá-la apagaria o fato.
-- =============================================================

create or replace function salvar_chamada(p_treino uuid, p_marcas jsonb)
returns integer
language plpgsql
as $$
declare
  v_total integer;
  v_esc   uuid;
  v_modo  text;
  v_data  date;
  v_nomes text;
begin
  if jsonb_typeof(p_marcas) <> 'array' then
    raise exception 'Formato de chamada inválido.' using errcode = '22023';
  end if;

  select t.escolinha_id, e.bloqueio_inadimplencia, t.data into v_esc, v_modo, v_data
  from treinos t
  join escolinhas e on e.id = t.escolinha_id
  where t.id = p_treino;

  if v_modo is not null and v_modo <> 'avisar' and v_data >= hoje() then
    select string_agg(a.nome, ', ' order by a.nome) into v_nomes
    from jsonb_array_elements(p_marcas) m
    join alunos a on a.id = (m ->> 'aluno_id')::uuid
    where m ->> 'marca' = 'P'
      and a.id in (select alunos_bloqueados(v_esc))
      and (
        v_modo = 'impedir'
        or not exists (
          select 1 from liberacoes l
          where l.treino_id = p_treino and l.aluno_id = a.id
        )
      );

    -- errcode de propósito não é 42501: o front troca 42501 por um
    -- "sem permissão" genérico e o nome do atleta se perderia.
    if v_nomes is not null then
      raise exception '%', case
        when v_modo = 'impedir'
          then 'Mensalidade em atraso: ' || v_nomes || '. Regularize para marcar presença.'
        else 'Bloqueado por inadimplência: ' || v_nomes || '. Só o gestor pode liberar.'
      end using errcode = '22023';
    end if;
  end if;

  delete from presencas p
  where p.treino_id = p_treino
    and p.aluno_id not in (
      select (m ->> 'aluno_id')::uuid from jsonb_array_elements(p_marcas) m
    );

  insert into presencas (treino_id, aluno_id, marca, motivo)
  select p_treino,
         (m ->> 'aluno_id')::uuid,
         (m ->> 'marca')::marca_presenca,
         nullif(btrim(coalesce(m ->> 'motivo', '')), '')
  from jsonb_array_elements(p_marcas) m
  on conflict (treino_id, aluno_id) do update
    set marca = excluded.marca,
        motivo = excluded.motivo,
        registrado_em = now();

  get diagnostics v_total = row_count;

  update treinos set status = 'realizado' where id = p_treino and status <> 'cancelado';

  return v_total;
end;
$$;
revoke execute on function salvar_chamada(uuid, jsonb) from public, anon;
grant execute on function salvar_chamada(uuid, jsonb) to authenticated;


-- =============================================================
-- 8. brechas menores
-- =============================================================

-- Escolinha não se apaga por delete direto: o caminho é
-- encerrar_escolinha, que confere o nome digitado e anota o encerramento.
drop policy if exists "dono apaga a escolinha" on escolinhas;
revoke delete on escolinhas from authenticated;

-- Modelos padrão: era DEFINER sem conferir nada — qualquer conta logada
-- enfiava modelos em qualquer escolinha. Passa a INVOKER (a RLS de
-- modelos_mensagem já é só do gestor) e confere o gestor para dizer o
-- motivo. Chamada pelo gatilho de criação da escolinha, roda como dono
-- das tabelas (o gatilho é DEFINER) e passa: nesse instante o criador
-- ainda nem é membro.
create or replace function modelos_mensagem_padrao(p_escolinha uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') and not e_dono(p_escolinha) then
    raise exception 'Só o gestor restaura os modelos de mensagem.' using errcode = 'P0001';
  end if;

  insert into modelos_mensagem (escolinha_id, tipo, dias, texto) values
    (p_escolinha, 'lembrete_vencendo', 3,
$t$Olá, {{responsavel}}! Aqui é da {{escolinha}} ⚽

Passando para lembrar que a mensalidade do(a) {{aluno}} vence em {{vencimento}}.

Valor: {{valor}}
{{pix}}
Dá para ver tudo e pagar por aqui: {{link}}

Qualquer dúvida é só chamar!$t$),
    (p_escolinha, 'lembrete_atrasado', 5,
$t$Olá, {{responsavel}}! Aqui é da {{escolinha}} ⚽

A mensalidade do(a) {{aluno}} venceu em {{vencimento}} e está com {{dias_atraso}} de atraso.

Valor atualizado: {{valor}}
{{pix}}
Veja e pague por aqui: {{link}}

Se este mês apertou, chama a gente que conversamos e parcelamos.$t$),
    (p_escolinha, 'aniversario', 0,
$t$Parabéns, {{aluno}}! 🎉⚽

Hoje é o seu dia, e todo mundo aqui na {{escolinha}} está torcendo por você. Que venha mais um ano de muitos gols!

Um abraço de todos do {{turma}}.$t$)
  on conflict do nothing;
end;
$$;
revoke execute on function modelos_mensagem_padrao(uuid) from public, anon;
grant execute on function modelos_mensagem_padrao(uuid) to authenticated;

-- IP do aceite de contrato: o primeiro item de x-forwarded-for é escrito
-- pelo próprio cliente. ip_requisicao() prefere o cf-connecting-ip, que
-- a Cloudflare sobrescreve. Base: 20260920100000_contrato.sql.
create or replace function origem_requisicao()
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'ip', nullif(ip_requisicao(), 'desconhecido'),
    'user_agent', left(h ->> 'user-agent', 300)
  )
  from (select coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb as h) x;
$$;
revoke execute on function origem_requisicao() from public, anon;

-- pgcrypto mora em `extensions` no Supabase: sem o esquema escrito,
-- gerar_token dependia do search_path de quem chamava.
create or replace function gerar_token()
returns text
language sql
volatile
as $$ select encode(extensions.gen_random_bytes(16), 'hex'); $$;
revoke execute on function gerar_token() from public, anon;

-- Foto da ficha (pre/<escolinha>/…) é dado de quem ainda não é aluno:
-- só o gestor vê. Quando a ficha vira atleta, a foto passa a ser a dele
-- (alunos.foto_path aponta para o mesmo arquivo) e a equipe toda vê,
-- como qualquer foto de atleta. Base: 20260906100300_foto_matricula.sql.
drop policy if exists "membro select fotos" on storage.objects;
create policy "membro select fotos" on storage.objects for select to authenticated
  using (
    bucket_id = 'fotos'
    and case
      when (storage.foldername(name))[1] = 'pre' then
        public.e_dono(public.escolinha_do_caminho(name))
        or exists (
          select 1 from public.alunos a
          where a.foto_path = name
            and a.escolinha_id = public.escolinha_do_caminho(name)
            and a.escolinha_id in (select public.escolinhas_do_usuario())
        )
      else public.escolinha_do_caminho(name) in (select public.escolinhas_do_usuario())
    end
  );

-- Treino com chamada é registro de frequência: o professor não apaga
-- (nem desfaz o "realizado" para apagar depois). O gestor continua podendo.
drop policy if exists "membro apaga treinos" on treinos;
create policy "membro apaga treinos" on treinos for delete to authenticated
  using (
    escolinha_id in (select escolinhas_do_usuario())
    and (status <> 'realizado' or e_dono(escolinha_id))
  );

create or replace function tg_treino_realizado_protegido()
returns trigger
language plpgsql
as $$
begin
  -- só quem vem pela API; rotinas e seed rodam como dono das tabelas
  if current_user = 'authenticated'
     and old.status = 'realizado' and new.status <> 'realizado'
     and not e_dono(old.escolinha_id) then
    raise exception 'Só o gestor reabre ou cancela um treino que já teve chamada.'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke execute on function tg_treino_realizado_protegido() from public, anon;

drop trigger if exists treino_realizado_protegido on treinos;
create trigger treino_realizado_protegido
  before update of status on treinos
  for each row execute function tg_treino_realizado_protegido();

-- webhook_token autentica o webhook da escolinha: quem tem o token dá
-- baixa por ela. O gestor não precisa dele (quem registra no Asaas é a
-- Edge Function, com a service key). Sai do SELECT direto.
-- Coluna nova em asaas_conta precisa entrar nesta lista.
revoke select on asaas_conta from authenticated;
grant select (
  escolinha_id, ambiente, chave_final, conta_nome, conta_email, wallet_id,
  webhook_id, conectada_em, ultimo_evento_em, ultimo_erro, ultimo_erro_em
) on asaas_conta to authenticated;


-- =============================================================
-- 12. índices
-- =============================================================

create index if not exists mensalidades_aluno_competencia  on mensalidades (aluno_id, competencia desc);
create index if not exists leads_pre_matricula             on leads (pre_matricula_id);
create index if not exists contratos_aceites_pre_matricula on contratos_aceites (pre_matricula_id);
create index if not exists fila_mensagens_mensalidade      on fila_mensagens (mensalidade_id);
create index if not exists fila_mensagens_aluno            on fila_mensagens (aluno_id);
create index if not exists pre_matriculas_aluno            on pre_matriculas (aluno_id);
create index if not exists alunos_cobranca_plano           on alunos_cobranca (plano_id);
create index if not exists avaliacao_notas_quesito         on avaliacao_notas (quesito_id);
create index if not exists asaas_eventos_pagamento
  on asaas_eventos (escolinha_id, ((payload -> 'payment' ->> 'id')), recebido_em desc);


-- =============================================================
-- 5. pg_cron
--
-- No Supabase o pg_cron fica em pg_catalog (o esquema `cron` ele cria
-- sozinho). Se a criação esbarrar em permissão, avisa e segue — o resto
-- desta migration é segurança e não pode ficar refém disso.
--
-- A geração de mensalidades passa a rodar TODO dia: gerar_mensalidades
-- só preenche o que falta, então um dia 1º perdido (banco fora, rotina
-- com erro) se recupera no dia seguinte, em vez de esperar o mês que vem.
-- Horários em UTC (cron.timezone do servidor): 09:00 UTC = 06:00 em
-- Brasília, mensalidades; 10:00 UTC = 07:00, fila de mensagens.
-- =============================================================

do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise warning 'Não deu para ligar o pg_cron (%). Ative em Database → Extensions e rode esta migration de novo: até lá as rotinas não rodam sozinhas.', sqlerrm;
    return;
  end;

  perform cron.unschedule(jobname) from cron.job
  where jobname in ('gerar-mensalidades-do-mes', 'gerar-mensalidades', 'montar-fila-de-mensagens');

  perform cron.schedule(
    'gerar-mensalidades',
    '0 9 * * *',                        -- todo dia, 09:00 UTC (06:00 em Brasília)
    $cron$call public.rodar_rotina('mensalidades')$cron$
  );
  perform cron.schedule(
    'montar-fila-de-mensagens',
    '0 10 * * *',                       -- todo dia, 10:00 UTC (07:00 em Brasília)
    $cron$call public.rodar_rotina('mensagens')$cron$
  );

  raise notice 'Rotinas agendadas: gerar-mensalidades (diária) e montar-fila-de-mensagens (diária)';
end;
$$;


-- =============================================================
-- 8 (fim). anon fechado em tudo que não é porta pública
--
-- Mesma varredura de 20260924110000_privilegios_anon.sql, rodada de novo
-- para alcançar tudo que nasceu depois dela. ESTA é a lista vigente das
-- portas do anônimo — a de 20260924110000 ficou incompleta porque não
-- tinha foto_reservada, que o Storage consulta antes de aceitar o
-- upload anônimo da foto da ficha (devolve só sim/não).
-- =============================================================

do $$
declare
  f record;
  permitidas text[] := array[
    'escolinha_publica(text)',
    'enviar_pre_matricula(text, jsonb)',
    'portal_responsavel(text)',
    'avisar_pagamento(text, uuid, text)',
    'contrato_publico(text, jsonb)',
    'contrato_portal(text, uuid, text, text)',
    'aceitar_contrato_portal(text, uuid, text, text, text)',
    'registrar_interesse(text, jsonb)',
    'escolinha_aceita_online(uuid)',
    'foto_reservada(text)'
  ];
  fechadas integer := 0;
begin
  for f in
    select
      p.oid::regprocedure::text                                 as assinatura,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_podia
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and p.prorettype <> 'trigger'::regtype
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    if f.assinatura = any (permitidas) then
      continue;
    end if;
    execute format('revoke execute on function %s from public, anon', f.assinatura);
    if f.auth_podia then
      execute format('grant execute on function %s to authenticated', f.assinatura);
    end if;
    fechadas := fechadas + 1;
  end loop;

  raise notice 'anon fechado em % funções; % portas públicas mantidas', fechadas, array_length(permitidas, 1);
end;
$$;

grant execute on function escolinha_publica(text)                               to anon, authenticated;
grant execute on function enviar_pre_matricula(text, jsonb)                     to anon, authenticated;
grant execute on function portal_responsavel(text)                              to anon, authenticated;
grant execute on function avisar_pagamento(text, uuid, text)                    to anon, authenticated;
grant execute on function contrato_publico(text, jsonb)                         to anon, authenticated;
grant execute on function contrato_portal(text, uuid, text, text)               to anon, authenticated;
grant execute on function aceitar_contrato_portal(text, uuid, text, text, text) to anon, authenticated;
grant execute on function registrar_interesse(text, jsonb)                      to anon, authenticated;
grant execute on function escolinha_aceita_online(uuid)                         to anon, authenticated;
grant execute on function foto_reservada(text)                                  to anon, authenticated;
