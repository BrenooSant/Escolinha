-- =============================================================
--  LGPD: exportar e excluir os dados de um titular
--
--  A escolinha é a controladora; o pedido chega a ela (o pai pede no
--  WhatsApp, na secretaria) e quem atende é o gestor, na ficha do
--  atleta. Para menor de idade, quem exerce o direito é o responsável,
--  então o pedido alcança o responsável e TODOS os filhos dele nesta
--  escolinha — não faz sentido apagar um irmão e deixar o outro.
--
--  Exportar devolve tudo que o banco guarda dessas pessoas, num JSON.
--
--  Excluir é ANONIMIZAR, não apagar a linha. Some o que identifica:
--  nome, telefone, e-mail, nascimento, foto, observações, avaliações,
--  motivo de falta, CPF guardado para o Asaas, fichas de matrícula,
--  leads e mensagens. Fica, sem nome, o que a lei manda guardar ou o
--  que prova um direito da escolinha:
--    · mensalidades, caixa e notas fiscais (obrigação fiscal — o nome
--      sai também da descrição do lançamento);
--    · o aceite do contrato, com nome, CPF, IP e texto: é a prova do
--      que foi combinado (exercício regular de direitos). Quanto tempo
--      guardar é decisão jurídica da escolinha.
--  Apagar a linha do atleta levaria as mensalidades em cascata, e com
--  elas o registro fiscal — por isso o caminho é anonimizar.
--
--  O que fica FORA do alcance daqui, e o gestor precisa fazer à mão:
--    · o cliente no Asaas (nome, CPF), na conta Asaas da escolinha;
--    · conversas no WhatsApp.
--
--  Cada pedido atendido fica registrado em `pedidos_titular`, sem dado
--  pessoal nenhum: é a prova de que a escolinha respondeu.
-- =============================================================

create table pedidos_titular (
  id           uuid primary key default gen_random_uuid(),
  escolinha_id uuid not null references escolinhas (id) on delete cascade,
  tipo         text not null check (tipo in ('exportacao', 'exclusao')),
  atletas      integer not null,
  feito_por    uuid references perfis (id) on delete set null,
  feito_em     timestamptz not null default now()
);
create index on pedidos_titular (escolinha_id, feito_em desc);

alter table pedidos_titular enable row level security;
create policy "gestor lê os pedidos" on pedidos_titular for select to authenticated
  using (e_dono(escolinha_id));
-- só as duas funções abaixo escrevem
revoke all on pedidos_titular from anon;
revoke insert, update, delete on pedidos_titular from authenticated;


-- Os atletas que um pedido alcança: o próprio e os irmãos (mesmo
-- responsável, mesma escolinha).
create or replace function atletas_do_titular(p_aluno uuid)
returns setof uuid
language sql
stable
set search_path = public
as $$
  select a2.id
  from alunos a
  join alunos a2 on a2.escolinha_id = a.escolinha_id
   and (a2.id = a.id or (a.responsavel_id is not null and a2.responsavel_id = a.responsavel_id))
  where a.id = p_aluno;
$$;
revoke execute on function atletas_do_titular(uuid) from public, anon;

-- Telefone só com dígitos, para casar ficha e lead escritos de jeitos
-- diferentes: "(62) 9 9999-0000" e "62999990000" são a mesma pessoa.
create or replace function so_digitos(p text)
returns text
language sql
immutable
as $$ select nullif(regexp_replace(coalesce(p, ''), '\D', '', 'g'), ''); $$;
revoke execute on function so_digitos(text) from public, anon;


-- ---------------------------------------------------------------
-- exportar
-- DEFINER: registra o pedido numa tabela que o gestor só lê, e junta
-- o CPF do cadastro de cobrança. O acesso é conferido por e_dono().
-- ---------------------------------------------------------------
create or replace function exportar_titular(p_aluno uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  a     alunos%rowtype;
  v_ids uuid[];
  v_tel text;
  v     jsonb;
begin
  select * into a from alunos where id = p_aluno;
  if not found or not e_dono(a.escolinha_id) then
    raise exception 'Atleta não encontrado.' using errcode = 'P0002';
  end if;

  v_ids := array(select atletas_do_titular(p_aluno));
  v_tel := (select so_digitos(r.telefone) from responsaveis r where r.id = a.responsavel_id);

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
      left join responsaveis_cobranca rc on rc.responsavel_id = r.id
      where r.id = a.responsavel_id
    ),
    'atletas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'nome', x.nome, 'nascimento', x.nascimento, 'posicao', x.posicao, 'numero', x.numero,
        'turma', (select t.nome from turmas t where t.id = x.turma_id),
        'observacoes', x.observacoes, 'autoriza_imagem', x.autoriza_imagem,
        'tem_foto', x.foto_path is not null,
        'ativo', x.ativo, 'matriculado_em', x.matriculado_em,
        'presencas', coalesce((
          select jsonb_agg(jsonb_build_object('data', t.data, 'marca', p.marca, 'motivo', p.motivo)
                 order by t.data)
          from presencas p join treinos t on t.id = p.treino_id
          where p.aluno_id = x.id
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
          from avaliacoes av where av.aluno_id = x.id
        ), '[]'::jsonb),
        'mensalidades', coalesce((
          select jsonb_agg(jsonb_build_object(
            'competencia', m.competencia, 'tipo', m.tipo, 'descricao', m.descricao,
            'valor_centavos', m.valor_centavos, 'vencimento', m.vencimento, 'status', m.status,
            'pago_em', m.pago_em, 'metodo', m.metodo, 'valor_pago_centavos', m.valor_pago_centavos
          ) order by m.competencia)
          from mensalidades m where m.aluno_id = x.id
        ), '[]'::jsonb),
        'liberacoes_de_treino', coalesce((
          select jsonb_agg(jsonb_build_object('em', l.criado_em, 'motivo', l.motivo) order by l.criado_em)
          from liberacoes l where l.aluno_id = x.id
        ), '[]'::jsonb),
        'contratos_aceitos', coalesce((
          select jsonb_agg(jsonb_build_object(
            'aceito_em', c.aceito_em, 'assinante_nome', c.assinante_nome,
            'assinante_cpf', c.assinante_cpf, 'ip', c.ip, 'navegador', c.user_agent,
            'hash', c.hash, 'texto', c.texto
          ) order by c.aceito_em)
          from contratos_aceites c where c.aluno_id = x.id
        ), '[]'::jsonb)
      ) order by x.nome)
      from alunos x where x.id = any (v_ids)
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
      where f.aluno_id = any (v_ids) or (a.responsavel_id is not null and f.responsavel_id = a.responsavel_id)
    ), '[]'::jsonb)
  ) into v;

  return v;
end;
$$;

-- `stable` não deixa escrever; o registro do pedido vai numa função à
-- parte, chamada pela tela logo depois de gerar o arquivo.
create or replace function registrar_exportacao(p_aluno uuid)
returns void
language plpgsql
security definer          -- escreve em pedidos_titular, que o gestor só lê
set search_path = public
as $$
declare v_esc uuid;
begin
  select escolinha_id into v_esc from alunos where id = p_aluno;
  if v_esc is null or not e_dono(v_esc) then
    raise exception 'Atleta não encontrado.' using errcode = 'P0002';
  end if;
  insert into pedidos_titular (escolinha_id, tipo, atletas, feito_por)
  values (v_esc, 'exportacao', (select count(*) from atletas_do_titular(p_aluno)), auth.uid());
end;
$$;


-- ---------------------------------------------------------------
-- excluir (anonimizar)
-- DEFINER: o cadastro de cobrança (CPF) não tem policy de escrita para
-- o gestor, e tudo precisa sair na mesma transação. O acesso é
-- conferido por e_dono(), e a confirmação exige digitar o nome.
-- Devolve os caminhos das fotos: o Storage não se apaga por SQL, quem
-- remove o arquivo é a tela, com a permissão do gestor.
-- ---------------------------------------------------------------
create or replace function anonimizar_titular(p_aluno uuid, p_confirmacao text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  a       alunos%rowtype;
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

  v_ids := array(select atletas_do_titular(p_aluno));
  v_tel := (select so_digitos(r.telefone) from responsaveis r where r.id = a.responsavel_id);

  v_fotos := array(
    select foto_path from alunos where id = any (v_ids) and foto_path is not null
    union
    select foto_path from pre_matriculas
     where escolinha_id = a.escolinha_id and foto_path is not null
       and (aluno_id = any (v_ids) or (v_tel is not null and so_digitos(resp_telefone) = v_tel))
  );

  -- o nome sai também do texto do caixa ("Mensalidade Fulano · 03/2026")
  for x in select id, nome from alunos where id = any (v_ids) loop
    update lancamentos l
       set descricao = replace(l.descricao, x.nome, 'Atleta removido')
      from mensalidades m
     where m.id = l.mensalidade_id and m.aluno_id = x.id;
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
   where aluno_id = any (v_ids) or (a.responsavel_id is not null and responsavel_id = a.responsavel_id);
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

  if a.responsavel_id is not null then
    delete from responsaveis_cobranca where responsavel_id = a.responsavel_id;
    -- token novo: o link antigo do portal morre junto
    update responsaveis
       set nome = 'Responsável removido', parentesco = null, telefone = null, email = null,
           token = gerar_token()
     where id = a.responsavel_id;
  end if;

  insert into pedidos_titular (escolinha_id, tipo, atletas, feito_por)
  values (a.escolinha_id, 'exclusao', cardinality(v_ids), auth.uid());

  return jsonb_build_object('atletas', cardinality(v_ids), 'fotos', to_jsonb(v_fotos));
end;
$$;

revoke execute on function exportar_titular(uuid)               from public, anon;
revoke execute on function registrar_exportacao(uuid)           from public, anon;
revoke execute on function anonimizar_titular(uuid, text)       from public, anon;
grant execute on function exportar_titular(uuid)               to authenticated;
grant execute on function registrar_exportacao(uuid)           to authenticated;
grant execute on function anonimizar_titular(uuid, text)       to authenticated;
