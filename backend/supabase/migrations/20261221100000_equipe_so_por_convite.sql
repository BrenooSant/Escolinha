-- =============================================================
--  Equipe só entra por convite — e convite com e-mail é pessoal
--
--  1. O convite guardava o e-mail do convidado, mas aceitar_convite não
--     conferia: o link encaminhado no grupo errado dava acesso (até de
--     gestor) a quem abrisse primeiro. Agora, convite com e-mail só é
--     aceito pela conta daquele e-mail. Convite sem e-mail continua
--     valendo para quem tiver o link — é escolha do gestor na tela.
--
--  2. A policy "dono convida" deixava o gestor inserir qualquer usuário
--     em `membros`, sem o consentimento dele. Sai: a única porta de
--     entrada é aceitar_convite (DEFINER) e criar_escolinha.
--
--  3. O update de `membros` aceitava trocar `perfil_id` — o mesmo
--     insert sem consentimento, por outro caminho. Fica só `papel`.
-- =============================================================

drop policy if exists "dono convida" on membros;
revoke insert on membros from authenticated;

revoke update on membros from authenticated;
grant update (papel) on membros to authenticated;

create or replace function aceitar_convite(p_token text)
returns uuid
language plpgsql
security definer          -- quem aceita ainda não é membro: passa por fora da RLS
set search_path = public
as $$
declare c record;
begin
  if auth.uid() is null then
    raise exception 'Entre na sua conta antes de aceitar o convite.' using errcode = '42501';
  end if;

  select * into c from convites where token = btrim(coalesce(p_token, ''));
  if not found then
    raise exception 'Convite não encontrado.' using errcode = 'P0002';
  end if;
  if c.aceito_em is not null then
    raise exception 'Este convite já foi usado.' using errcode = '22023';
  end if;
  if c.expira_em < now() then
    raise exception 'Este convite expirou. Peça um novo à coordenação.' using errcode = '22023';
  end if;

  if nullif(btrim(c.email), '') is not null
     and lower(btrim(c.email)) <> lower(btrim(coalesce(auth.jwt() ->> 'email', ''))) then
    raise exception 'Este convite foi feito para %. Entre com essa conta para aceitar.', c.email
      using errcode = '42501';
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
