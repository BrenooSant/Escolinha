-- =============================================================
--  Aceite dos termos e uso de imagem desmarcado
--
--  1. Quem tem conta (gestor ou professor) aceita os Termos de Uso, o
--     Acordo de Tratamento de Dados e a Política de Privacidade. O
--     aceite é a prova do contrato: guarda versão e hora do servidor, e
--     uma linha por versão, para saber o que cada um aceitou e quando.
--     Só a função escreve — a hora não pode vir do navegador.
--
--  2. Uso de imagem passa a nascer DESMARCADO. Consentimento pré-marcado
--     não é consentimento (LGPD art. 8º), e para criança ele precisa ser
--     específico e em destaque (art. 14 §1º). Muda só o padrão de linha
--     nova: quem já autorizou continua autorizado.
-- =============================================================

create table aceites_termos (
  perfil_id uuid not null references perfis (id) on delete cascade,
  versao    text not null check (length(versao) between 1 and 20),
  aceito_em timestamptz not null default now(),
  primary key (perfil_id, versao)
);

alter table aceites_termos enable row level security;
create policy "vê os próprios aceites" on aceites_termos for select to authenticated
  using (perfil_id = auth.uid());
revoke all on aceites_termos from anon;
revoke insert, update, delete on aceites_termos from authenticated;

-- DEFINER: escreve numa tabela que o usuário só lê, com a hora do
-- servidor e o id da sessão — nunca de outra pessoa.
create or replace function aceitar_termos(p_versao text)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare v timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Entre na sua conta para aceitar os termos.' using errcode = '42501';
  end if;
  insert into aceites_termos (perfil_id, versao)
  values (auth.uid(), btrim(p_versao))
  on conflict (perfil_id, versao) do nothing;
  select aceito_em into v from aceites_termos where perfil_id = auth.uid() and versao = btrim(p_versao);
  return v;
end;
$$;
revoke execute on function aceitar_termos(text) from public, anon;
grant execute on function aceitar_termos(text) to authenticated;

alter table alunos         alter column autoriza_imagem set default false;
alter table pre_matriculas alter column autoriza_imagem set default false;

-- A ficha sem o campo também conta como "não autorizado". Mesma função
-- de 20261220100000_brechas.sql; muda só o padrão do uso de imagem.
CREATE OR REPLACE FUNCTION public.enviar_pre_matricula(p_codigo text, p_dados jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  e           record;
  v_id        uuid := gen_random_uuid();
  v_turma     uuid;
  v_ext       text := lower(nullif(btrim(coalesce(p_dados ->> 'foto_ext', '')), ''));
  v_foto      text;
  v_nome      text := btrim(coalesce(p_dados ->> 'aluno_nome', ''));
  v_resp      text := btrim(coalesce(p_dados ->> 'resp_nome', ''));
  v_tel       text := btrim(coalesce(p_dados ->> 'resp_telefone', ''));
  v_pendentes integer;
  v_cpf       text := nullif(regexp_replace(coalesce(p_dados ->> 'resp_cpf', ''), '\D', '', 'g'), '');
  m           contratos_modelo%rowtype;
  v_contrato  text;
  o           jsonb;
begin
  select * into e
  from escolinhas
  where codigo_matricula = upper(btrim(coalesce(p_codigo, '')));

  if not found or not e.matriculas_abertas then
    raise exception 'Link de matrícula inválido ou encerrado.' using errcode = 'P0002';
  end if;

  -- campo-isca: escondido na tela, só robô preenche. Responde como se
  -- tivesse dado certo, para o robô não aprender nada.
  if nullif(btrim(coalesce(p_dados ->> 'site', '')), '') is not null then
    return jsonb_build_object(
      'ok', true,
      'protocolo', upper(substr(replace(v_id::text, '-', ''), 1, 6)),
      'escolinha', e.nome
    );
  end if;

  if length(v_nome) < 3 then
    raise exception 'Informe o nome do atleta.' using errcode = '22023';
  end if;
  if length(v_resp) < 3 then
    raise exception 'Informe o nome do responsável.' using errcode = '22023';
  end if;
  if length(regexp_replace(v_tel, '\D', '', 'g')) < 10 then
    raise exception 'Informe um telefone válido com DDD.' using errcode = '22023';
  end if;

  if v_ext is not null then
    if v_ext = 'jpeg' then v_ext := 'jpg'; end if;
    if v_ext not in ('jpg', 'png', 'webp') then
      raise exception 'A foto precisa ser JPG, PNG ou WEBP.' using errcode = '22023';
    end if;
    v_foto := 'pre/' || e.id::text || '/' || v_id::text || '.' || v_ext;
  end if;

  if exists (
    select 1 from pre_matriculas
    where escolinha_id = e.id and status = 'pendente'
      and resp_telefone = v_tel and lower(aluno_nome) = lower(v_nome)
  ) then
    raise exception 'Esta ficha já foi enviada e está em análise.' using errcode = '23505';
  end if;

  m := contrato_vigente(e.id);
  if m.id is not null then
    if not coalesce((p_dados ->> 'contrato_aceito')::boolean, false) then
      raise exception 'Leia e aceite o contrato para enviar a ficha.' using errcode = '22023';
    end if;
    if not cpf_valido(v_cpf) then
      raise exception 'Informe um CPF válido do responsável.' using errcode = '22023';
    end if;
    v_contrato := render_contrato(m.texto, e.id, p_dados);
    if hash_texto(v_contrato) <> coalesce(p_dados ->> 'contrato_hash', '') then
      raise exception 'O contrato foi atualizado. Leia de novo antes de enviar.' using errcode = '22023';
    end if;
  elsif v_cpf is not null and not cpf_valido(v_cpf) then
    raise exception 'CPF inválido — confira os números.' using errcode = '22023';
  end if;

  select count(*) into v_pendentes
  from pre_matriculas
  where escolinha_id = e.id and status = 'pendente' and enviada_em > now() - interval '1 hour';

  if v_pendentes >= 40 then
    raise exception 'Muitas fichas enviadas agora há pouco. Tente de novo em instantes.'
      using errcode = 'P0001';
  end if;

  -- uma família com três filhos e um erro de digitação cabe folgado
  perform conferir_limite_publico('matricula', e.id, 10);

  select t.id into v_turma
  from turmas t
  where t.id = nullif(p_dados ->> 'turma_id', '')::uuid
    and t.escolinha_id = e.id and t.ativa;

  insert into pre_matriculas (
    id, escolinha_id, aluno_nome, nascimento, posicao, turma_id, observacoes,
    autoriza_imagem, resp_nome, resp_parentesco, resp_telefone, resp_email, foto_path, resp_cpf
  )
  values (
    v_id,
    e.id,
    left(v_nome, 80),
    nullif(p_dados ->> 'nascimento', '')::date,
    nullif(left(btrim(coalesce(p_dados ->> 'posicao', '')), 40), ''),
    v_turma,
    nullif(left(btrim(coalesce(p_dados ->> 'observacoes', '')), 500), ''),
    coalesce((p_dados ->> 'autoriza_imagem')::boolean, false),
    left(v_resp, 80),
    nullif(left(btrim(coalesce(p_dados ->> 'resp_parentesco', '')), 40), ''),
    left(v_tel, 30),
    nullif(left(btrim(coalesce(p_dados ->> 'resp_email', '')), 120), ''),
    v_foto,
    v_cpf
  );

  if v_contrato is not null then
    o := origem_requisicao();
    insert into contratos_aceites (
      escolinha_id, modelo_id, pre_matricula_id, aluno_nome, assinante_nome, assinante_cpf,
      texto, hash, ip, user_agent, origem
    )
    values (
      e.id, m.id, v_id, left(v_nome, 80), left(v_resp, 80), v_cpf,
      v_contrato, hash_texto(v_contrato), nullif(o ->> 'ip', ''), o ->> 'user_agent', 'matricula'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'protocolo', upper(substr(replace(v_id::text, '-', ''), 1, 6)),
    'escolinha', e.nome,
    'foto_path', v_foto
  );
end;
$function$;
