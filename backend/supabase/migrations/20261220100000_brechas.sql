-- =============================================================
--  Três brechas fechadas de uma vez
--
--  1. Webhook do Asaas atravessando escolinhas. A escolinha vinha do
--     token do cabeçalho, mas a baixa, o estorno e a nota procuravam a
--     cobrança só pelo id do Asaas, no banco inteiro. Quem tivesse o
--     token de UMA escolinha dava baixa na mensalidade de OUTRA. Agora
--     as três funções recebem a escolinha e só mexem no que é dela; e o
--     id do evento passa a ser único por escolinha, para um evento
--     forjado não "gastar" o id de um evento de verdade de outra.
--
--  2. Robô nos formulários públicos. O teto de 40 por hora por
--     escolinha deixava um robô travar a matrícula de verdade. Entra
--     um limite por IP (o teto da escolinha fica como última barreira)
--     e um campo-isca que pessoa nenhuma preenche.
--
--  3. Upload anônimo sem limite. O visitante gravava quantos arquivos
--     quisesse em `pre/<qualquer uuid>/`. Agora a ficha reserva UM
--     caminho (`pre/<escolinha>/<ficha>.<ext>`) e o Storage só aceita
--     esse caminho, uma vez, nos primeiros 30 minutos da ficha.
--
--     De quebra: os tetos usavam o código 53400, que o PostgREST
--     devolve como 503 — e a mensagem nunca chegava à tela, só um
--     "Something went wrong". Passam a usar P0001 (400, com o texto).
-- =============================================================


-- ---------------------------------------------------------------
-- 1. webhook amarrado à escolinha do token
-- ---------------------------------------------------------------

alter table asaas_eventos drop constraint if exists asaas_eventos_evento_id_key;
create unique index if not exists asaas_eventos_escolinha_evento
  on asaas_eventos (escolinha_id, evento_id);

drop function if exists asaas_dar_baixa(text, integer, date, text);
drop function if exists asaas_desfazer_baixa(text, text);
drop function if exists nf_atualizar(text, text, text, text, text, text, text);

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
declare c asaas_cobrancas%rowtype; m mensalidades%rowtype;
begin
  select * into c from asaas_cobrancas
   where asaas_id = p_asaas_id and escolinha_id = p_escolinha;
  if not found then
    return null;
  end if;

  select * into m from mensalidades
   where id = c.mensalidade_id and escolinha_id = p_escolinha;
  if not found then
    return null;
  end if;

  update asaas_cobrancas
     set status = 'RECEIVED', atualizada_em = now()
   where mensalidade_id = c.mensalidade_id;

  if m.status = 'paga' then
    return m.id;
  end if;

  perform registrar_pagamento(m.id, coalesce(p_metodo, 'asaas'), p_data, p_valor_centavos);
  return m.id;
end;
$$;

create or replace function asaas_desfazer_baixa(p_escolinha uuid, p_asaas_id text, p_status text)
returns uuid
language plpgsql
security definer          -- o webhook não tem usuário logado
set search_path = public
as $$
declare c asaas_cobrancas%rowtype;
begin
  select * into c from asaas_cobrancas
   where asaas_id = p_asaas_id and escolinha_id = p_escolinha;
  if not found then
    return null;
  end if;

  update asaas_cobrancas set status = p_status, atualizada_em = now()
   where mensalidade_id = c.mensalidade_id;

  perform estornar_pagamento(c.mensalidade_id);
  return c.mensalidade_id;
end;
$$;

create or replace function nf_atualizar(
  p_escolinha uuid,
  p_asaas_id text,
  p_status text,
  p_numero text default null,
  p_pdf text default null,
  p_xml text default null,
  p_codigo text default null,
  p_erro text default null
)
returns uuid
language plpgsql
security definer          -- o webhook não tem usuário logado
set search_path = public
as $$
declare v_mensalidade uuid;
begin
  update notas_fiscais
     set status = p_status,
         numero = coalesce(p_numero, numero),
         pdf_url = coalesce(p_pdf, pdf_url),
         xml_url = coalesce(p_xml, xml_url),
         codigo_verificacao = coalesce(p_codigo, codigo_verificacao),
         erro = case when p_status = 'ERROR' then p_erro else null end,
         atualizada_em = now()
   where asaas_id = p_asaas_id and escolinha_id = p_escolinha
  returning mensalidade_id into v_mensalidade;

  return v_mensalidade;
end;
$$;

revoke execute on function
  asaas_dar_baixa(uuid, text, integer, date, text),
  asaas_desfazer_baixa(uuid, text, text),
  nf_atualizar(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated;


-- ---------------------------------------------------------------
-- 2. limite por IP nos formulários públicos
-- ---------------------------------------------------------------

-- Sem policy nenhuma: só as funções DEFINER abaixo escrevem e leem.
create table if not exists tentativas_publicas (
  id           bigint generated always as identity primary key,
  acao         text not null,
  escolinha_id uuid not null references escolinhas (id) on delete cascade,
  ip           text not null,
  em           timestamptz not null default now()
);
create index if not exists tentativas_publicas_busca
  on tentativas_publicas (acao, escolinha_id, ip, em desc);
create index if not exists tentativas_publicas_em on tentativas_publicas (em);

alter table tentativas_publicas enable row level security;
revoke all on tentativas_publicas from anon, authenticated;

-- O IP de quem chamou. Na nuvem o Supabase fica atrás da Cloudflare,
-- que sobrescreve `cf-connecting-ip` — o visitante não consegue forjar.
-- `x-forwarded-for` vem por último porque o primeiro item dele é
-- escrito pelo próprio cliente.
create or replace function ip_requisicao()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(btrim(h ->> 'cf-connecting-ip'), ''),
    nullif(btrim(h ->> 'x-real-ip'), ''),
    nullif(btrim(split_part(coalesce(h ->> 'x-forwarded-for', ''), ',', 1)), ''),
    'desconhecido'
  )
  from (select coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb as h) x;
$$;
revoke execute on function ip_requisicao() from public, anon;

-- Conta a tentativa e recusa a partir de `p_max` por hora, para este IP
-- nesta escolinha. Chamada só no fim, depois das validações: ficha
-- recusada por dado errado não gasta a cota de ninguém (a exceção
-- desfaz o insert junto).
create or replace function conferir_limite_publico(p_acao text, p_escolinha uuid, p_max integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_ip text := ip_requisicao(); v_n integer;
begin
  delete from tentativas_publicas where em < now() - interval '1 day';

  select count(*) into v_n from tentativas_publicas
   where acao = p_acao and escolinha_id = p_escolinha and ip = v_ip
     and em > now() - interval '1 hour';
  if v_n >= p_max then
    raise exception 'Muitos envios deste aparelho agora há pouco. Tente de novo mais tarde.'
      using errcode = 'P0001';
  end if;

  insert into tentativas_publicas (acao, escolinha_id, ip) values (p_acao, p_escolinha, v_ip);
end;
$$;
revoke execute on function conferir_limite_publico(text, uuid, integer) from public, anon, authenticated;


-- ---------------------------------------------------------------
-- 3. a foto da matrícula: um caminho reservado pela ficha
-- ---------------------------------------------------------------

-- O Storage pergunta isto antes de aceitar o arquivo do anônimo.
-- DEFINER porque o anônimo não lê pre_matriculas; devolve só sim/não.
create or replace function foto_reservada(p_caminho text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from pre_matriculas
    where foto_path = p_caminho
      and status = 'pendente'
      and enviada_em > now() - interval '30 minutes'
  );
$$;
revoke execute on function foto_reservada(text) from public;
grant execute on function foto_reservada(text) to anon, authenticated;

drop policy if exists "responsável envia foto na matrícula" on storage.objects;
create policy "responsável envia foto na matrícula" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'fotos' and public.foto_reservada(name));
-- Sem policy de update para o anônimo: o mesmo caminho não é gravado
-- duas vezes, então é um arquivo por ficha.


-- A ficha agora reserva o caminho da foto em vez de aceitar um que o
-- visitante inventou. O resto é o mesmo de antes, mais o limite por IP
-- e o campo-isca.
create or replace function enviar_pre_matricula(p_codigo text, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
    coalesce((p_dados ->> 'autoriza_imagem')::boolean, true),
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
$$;
grant execute on function enviar_pre_matricula(text, jsonb) to anon, authenticated;


create or replace function registrar_interesse(p_codigo text, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  e       record;
  v_nome  text := btrim(coalesce(p_dados ->> 'aluno_nome', ''));
  v_resp  text := nullif(btrim(coalesce(p_dados ->> 'resp_nome', '')), '');
  v_tel   text := btrim(coalesce(p_dados ->> 'telefone', ''));
  v_obs   text := nullif(left(btrim(coalesce(p_dados ->> 'observacoes', '')), 500), '');
  v_lead  uuid;
  v_novos integer;
begin
  select id, nome into e from escolinhas
   where codigo_matricula = upper(btrim(coalesce(p_codigo, ''))) and matriculas_abertas;
  if not found then
    raise exception 'Link inválido ou encerrado.' using errcode = 'P0002';
  end if;

  -- campo-isca (ver enviar_pre_matricula)
  if nullif(btrim(coalesce(p_dados ->> 'site', '')), '') is not null then
    return jsonb_build_object('ok', true, 'escolinha', e.nome);
  end if;

  if length(v_nome) < 2 then
    raise exception 'Informe o nome da criança.' using errcode = '22023';
  end if;
  if length(regexp_replace(v_tel, '\D', '', 'g')) < 10 then
    raise exception 'Informe um WhatsApp com DDD.' using errcode = '22023';
  end if;

  select count(*) into v_novos from leads
   where escolinha_id = e.id and origem = 'formulario' and criado_em > now() - interval '1 hour';
  if v_novos >= 40 then
    raise exception 'Muitos pedidos agora há pouco. Tente de novo em instantes.' using errcode = 'P0001';
  end if;

  perform conferir_limite_publico('interesse', e.id, 5);

  v_lead := lead_aberto(e.id, v_tel, v_nome);
  if v_lead is not null then
    insert into leads_notas (lead_id, escolinha_id, texto, sistema)
    values (v_lead, e.id, 'Pediu aula experimental de novo pelo formulário' || coalesce(': ' || v_obs, ''), true);
    return jsonb_build_object('ok', true, 'escolinha', e.nome);
  end if;

  insert into leads (
    escolinha_id, aluno_nome, nascimento, resp_nome, telefone, origem, etapa, turma_id,
    observacoes, proximo_contato
  )
  values (
    e.id, left(v_nome, 80), nullif(p_dados ->> 'nascimento', '')::date, left(v_resp, 80),
    left(v_tel, 30), 'formulario', 'novo',
    (select t.id from turmas t
      where t.id = nullif(p_dados ->> 'turma_id', '')::uuid and t.escolinha_id = e.id and t.ativa),
    v_obs, current_date
  );

  return jsonb_build_object('ok', true, 'escolinha', e.nome);
end;
$$;
grant execute on function registrar_interesse(text, jsonb) to anon, authenticated;
