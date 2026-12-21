-- =============================================================
--  Encerrar uma escolinha: exportar tudo e apagar
--
--  É o fim do contrato: a escolinha cancelou a assinatura (ou foi
--  criada por engano). Pela LGPD a escolinha é a controladora e a
--  plataforma a operadora — no fim do tratamento, a operadora devolve
--  os dados e apaga. Daí as duas peças:
--
--  exportar_escolinha  um JSON com todas as tabelas da escolinha. É com
--                      ele que a escolinha cumpre a guarda fiscal dela
--                      (mensalidades, caixa, notas) depois de sair.
--                      Ficam de fora só segredos: chave do Asaas,
--                      tokens de link e de webhook, e o contador de
--                      tentativas por IP, que é da plataforma.
--  encerrar_escolinha  apaga em cascata (todas as tabelas apontam para
--                      `escolinhas` com on delete cascade) e anota o
--                      encerramento em `escolinhas_encerradas`, sem dado
--                      de atleta nem de responsável.
--
--  As fotos ficam no Storage, que não se apaga por SQL. A tela apaga
--  os arquivos ANTES de chamar encerrar_escolinha: depois, o gestor
--  já não é membro e a policy do Storage não o deixa mais apagar.
-- =============================================================

create table escolinhas_encerradas (
  id            uuid primary key default gen_random_uuid(),
  escolinha_id  uuid not null,
  nome          text not null,
  atletas       integer not null,
  encerrada_por uuid references perfis (id) on delete set null,
  encerrada_em  timestamptz not null default now()
);
-- só a plataforma lê (service role): sem policy nenhuma
alter table escolinhas_encerradas enable row level security;
revoke all on escolinhas_encerradas from anon, authenticated;


-- DEFINER: precisa ler colunas que o gestor não lê direto (o token do
-- responsável tem privilégio por coluna) só para tirá-las do JSON, e
-- as tabelas filhas sem escolinha_id. O acesso é conferido por e_dono().
create or replace function exportar_escolinha(p_escolinha uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  t      text;
  linhas jsonb;
  v      jsonb;
begin
  if p_escolinha is null or not e_dono(p_escolinha) then
    raise exception 'Escolinha não encontrada.' using errcode = 'P0002';
  end if;

  v := jsonb_build_object(
    'gerado_em', now(),
    'escolinha', (select to_jsonb(e) from escolinhas e where e.id = p_escolinha)
  );

  -- toda tabela com escolinha_id, menos as que só guardam segredo ou
  -- controle da plataforma; tabela nova entra sozinha
  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'escolinha_id'
      and tb.table_type = 'BASE TABLE'
      and c.table_name not in ('asaas_segredo', 'tentativas_publicas', 'asaas_eventos')
    order by c.table_name
  loop
    execute format(
      'select coalesce(jsonb_agg(to_jsonb(x) - ''token'' - ''webhook_token''), ''[]'') from %I x where x.escolinha_id = $1',
      t
    ) into linhas using p_escolinha;
    v := v || jsonb_build_object(t, linhas);
  end loop;

  -- filhas sem escolinha_id
  v := v || jsonb_build_object(
    'turma_horarios', coalesce((
      select jsonb_agg(to_jsonb(h)) from turma_horarios h
      join turmas tu on tu.id = h.turma_id where tu.escolinha_id = p_escolinha
    ), '[]'::jsonb),
    'avaliacao_notas', coalesce((
      select jsonb_agg(to_jsonb(n)) from avaliacao_notas n
      join avaliacoes av on av.id = n.avaliacao_id where av.escolinha_id = p_escolinha
    ), '[]'::jsonb)
  );

  return v;
end;
$$;


-- DEFINER: grava em escolinhas_encerradas, que ninguém de fora escreve.
-- Confere e_dono() e pede o nome digitado, igual ao botão antigo.
create or replace function encerrar_escolinha(p_escolinha uuid, p_confirmacao text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare e escolinhas%rowtype;
begin
  select * into e from escolinhas where id = p_escolinha;
  if not found or not e_dono(p_escolinha) then
    raise exception 'Escolinha não encontrada.' using errcode = 'P0002';
  end if;
  if btrim(coalesce(p_confirmacao, '')) <> btrim(e.nome) then
    raise exception 'Digite o nome da escolinha exatamente como está para confirmar.'
      using errcode = '22023';
  end if;

  insert into escolinhas_encerradas (escolinha_id, nome, atletas, encerrada_por)
  values (e.id, e.nome, (select count(*) from alunos where escolinha_id = e.id), auth.uid());

  delete from escolinhas where id = e.id;
end;
$$;

revoke execute on function exportar_escolinha(uuid)       from public, anon;
revoke execute on function encerrar_escolinha(uuid, text) from public, anon;
grant execute on function exportar_escolinha(uuid)       to authenticated;
grant execute on function encerrar_escolinha(uuid, text) to authenticated;
