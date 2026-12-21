-- =============================================================
--  Limite também na cobrança do link do responsável
--
--  A Edge Function `asaas-cobranca` é chamada sem login, só com o token
--  do link. Cada chamada que chega até o fim cria cliente e cobrança na
--  conta Asaas da escolinha. Ela já reaproveitava a cobrança pendente,
--  mas não tinha teto nenhum.
--
--  A contagem é a mesma das fichas públicas, só que por responsável em
--  vez de por IP — então a coluna deixa de se chamar `ip`.
-- =============================================================

alter table tentativas_publicas rename column ip to chave;

-- Conta a tentativa e diz se cabe no teto de `p_max` por hora para esta
-- chave nesta escolinha. Devolve false em vez de estourar: quem chama
-- (a Edge Function) decide a resposta.
create or replace function registrar_tentativa(p_acao text, p_escolinha uuid, p_chave text, p_max integer)
returns boolean
language plpgsql
security definer          -- a tabela não tem policy nenhuma
set search_path = public
as $$
declare v_n integer;
begin
  delete from tentativas_publicas where em < now() - interval '1 day';

  select count(*) into v_n from tentativas_publicas
   where acao = p_acao and escolinha_id = p_escolinha and chave = p_chave
     and em > now() - interval '1 hour';
  if v_n >= p_max then
    return false;
  end if;

  insert into tentativas_publicas (acao, escolinha_id, chave) values (p_acao, p_escolinha, p_chave);
  return true;
end;
$$;
-- só a service role (Edge Functions)
revoke execute on function registrar_tentativa(text, uuid, text, integer) from public, anon, authenticated;

-- A das fichas públicas passa a usar a mesma contagem, com o IP de chave.
create or replace function conferir_limite_publico(p_acao text, p_escolinha uuid, p_max integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not registrar_tentativa(p_acao, p_escolinha, ip_requisicao(), p_max) then
    raise exception 'Muitos envios deste aparelho agora há pouco. Tente de novo mais tarde.'
      using errcode = 'P0001';
  end if;
end;
$$;
revoke execute on function conferir_limite_publico(text, uuid, integer) from public, anon, authenticated;
