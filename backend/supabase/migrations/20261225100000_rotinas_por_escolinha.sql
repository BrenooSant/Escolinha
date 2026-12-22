-- =============================================================
--  Rotinas automáticas isoladas por escolinha
--
--  Antes, a geração do dia 1º e a fila diária percorriam todas as
--  escolinhas numa transação só: um erro em uma (um dado torto, um
--  gatilho, um lock) desfazia o trabalho de TODAS, e ninguém ficava
--  sabendo — o pg_cron só guarda "falhou".
--
--  Agora:
--    · rotina_da_escolinha  roda UMA escolinha num bloco com exception,
--                           que é uma subtransação: se falhar, desfaz só
--                           ela, anota o erro e devolve em vez de lançar.
--    · rodar_rotina         a procedure do pg_cron: chama a de cima para
--                           cada escolinha e faz COMMIT entre uma e outra,
--                           então o que deu certo fica gravado e os locks
--                           não se acumulam até o fim da fila.
--    · rotinas_execucoes    uma linha por escolinha por rodada, com o erro
--                           quando houver. Só a plataforma lê (sem policy);
--                           é o que responde "a rotina de hoje rodou para
--                           todo mundo?".
--
--  gerar_mensalidades_todas e montar_fila_todas continuam existindo (para
--  rodar à mão no SQL), agora também isoladas por escolinha.
-- =============================================================

create table rotinas_execucoes (
  id           bigint generated always as identity primary key,
  rotina       text not null check (rotina in ('mensalidades', 'mensagens')),
  escolinha_id uuid not null references escolinhas (id) on delete cascade,
  ok           boolean not null,
  total        integer,
  erro         text,
  codigo       text,
  em           timestamptz not null default now()
);
create index on rotinas_execucoes (em desc);
create index on rotinas_execucoes (escolinha_id, em desc);
create index on rotinas_execucoes (em desc) where not ok;

alter table rotinas_execucoes enable row level security;
revoke all on rotinas_execucoes from anon, authenticated;


-- DEFINER pelo mesmo motivo de antes: gerar_mensalidades e montar_fila
-- são SECURITY INVOKER e dependem da RLS; chamadas daqui, sem usuário, é o
-- dono da função quem executa, e ele vê todas as escolinhas.
create or replace function rotina_da_escolinha(p_rotina text, p_escolinha uuid, p_data date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_erro  text;
  v_cod   text;
begin
  if p_rotina not in ('mensalidades', 'mensagens') then
    raise exception 'Rotina desconhecida: %', p_rotina;
  end if;

  begin
    v_total := case p_rotina
      when 'mensalidades' then gerar_mensalidades(p_escolinha, p_data)
      when 'mensagens'    then montar_fila(p_escolinha, coalesce(p_data, current_date))
    end;
  exception when others then
    -- aqui a subtransação já foi desfeita: só o trabalho desta escolinha
    get stacked diagnostics v_erro = message_text, v_cod = returned_sqlstate;
    insert into rotinas_execucoes (rotina, escolinha_id, ok, erro, codigo)
    values (p_rotina, p_escolinha, false, left(v_erro, 500), v_cod);
    return null;
  end;

  insert into rotinas_execucoes (rotina, escolinha_id, ok, total)
  values (p_rotina, p_escolinha, true, coalesce(v_total, 0));
  return coalesce(v_total, 0);
end;
$$;
revoke execute on function rotina_da_escolinha(text, uuid, date) from public, anon, authenticated;


-- A do pg_cron. Procedure, e SECURITY INVOKER de propósito: definer não
-- pode dar COMMIT. Quem roda é o dono do job (o mesmo das migrations); o
-- acesso a todas as escolinhas vem de rotina_da_escolinha, que é definer.
-- Sem `set search_path` na declaração pelo mesmo motivo (procedure com
-- SET também não pode dar COMMIT): os nomes vão com o esquema escrito.
create or replace procedure rodar_rotina(p_rotina text, p_data date default null)
language plpgsql
as $$
declare e uuid;
begin
  if p_rotina not in ('mensalidades', 'mensagens') then
    raise exception 'Rotina desconhecida: %', p_rotina;
  end if;

  for e in select id from public.escolinhas order by criada_em, id loop
    perform public.rotina_da_escolinha(p_rotina, e, p_data);
    commit;
  end loop;

  -- o registro serve para conferir as rodadas recentes, não para sempre
  delete from public.rotinas_execucoes where em < now() - interval '90 days';
  commit;
end;
$$;
revoke execute on procedure rodar_rotina(text, date) from public, anon, authenticated;


-- As de rodar à mão: função não pode dar COMMIT, mas cada escolinha
-- continua isolada na própria subtransação.
create or replace function gerar_mensalidades_todas(p_competencia date default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare e uuid; total integer := 0;
begin
  for e in select id from escolinhas order by criada_em, id loop
    total := total + coalesce(rotina_da_escolinha('mensalidades', e, p_competencia), 0);
  end loop;
  return total;
end;
$$;
revoke execute on function gerar_mensalidades_todas(date) from public, anon, authenticated;

create or replace function montar_fila_todas(p_data date default current_date)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare e uuid; total integer := 0;
begin
  for e in select id from escolinhas order by criada_em, id loop
    total := total + coalesce(rotina_da_escolinha('mensagens', e, p_data), 0);
  end loop;
  return total;
end;
$$;
revoke execute on function montar_fila_todas(date) from public, anon, authenticated;


-- Reagenda os dois jobs para a procedure. Sem pg_cron, avisa e segue,
-- como nas migrations originais.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise warning 'pg_cron não está ligado: as rotinas não rodam sozinhas. Ative em Database → Extensions e rode esta migration de novo.';
    return;
  end if;

  perform cron.unschedule(jobname) from cron.job
  where jobname in ('gerar-mensalidades-do-mes', 'montar-fila-de-mensagens');

  perform cron.schedule(
    'gerar-mensalidades-do-mes',
    '0 9 1 * *',                        -- todo dia 1º, 09:00 UTC (06:00 em Brasília)
    $cron$call public.rodar_rotina('mensalidades')$cron$
  );
  perform cron.schedule(
    'montar-fila-de-mensagens',
    '0 10 * * *',                       -- todo dia, 10:00 UTC (07:00 em Brasília)
    $cron$call public.rodar_rotina('mensagens')$cron$
  );

  raise notice 'Rotinas reagendadas, isoladas por escolinha: gerar-mensalidades-do-mes, montar-fila-de-mensagens';
end;
$$;
