/* Rotinas automáticas isoladas por escolinha: se a geração do dia 1º
   quebrar numa escolinha, as outras têm de sair mesmo assim, e o erro
   tem de ficar anotado.

   As rotinas não são expostas pela API (nem ao gestor), então este
   teste fala direto com o Postgres — e só com um Postgres LOCAL: ele
   roda a rotina para todas as escolinhas do banco. Sem BANCO_URL
   apontando para 127.0.0.1, é pulado. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { apagarEscolinha, configurado, entrar, novaEscolinha, novoAluno } from './ajuda.js';

const BANCO_URL = process.env.BANCO_URL;
const LOCAL = /@(127\.0\.0\.1|localhost)(:\d+)?\//.test(BANCO_URL ?? '');

// competência e dia que nenhum outro teste usa, para limpar sem dúvida
const COMPETENCIA = '2040-03-01';
const DIA_FILA = '2040-03-05';

describe.skipIf(!configurado || !LOCAL)('rotinas isoladas por escolinha', () => {
  let banco, gestor, quebra, sadia, inicio;

  beforeAll(async () => {
    banco = new pg.Client({ connectionString: BANCO_URL });
    await banco.connect();
    gestor = await entrar('dono');
    quebra = await novaEscolinha(gestor, 'rotina-quebra');
    sadia = await novaEscolinha(gestor, 'rotina-sadia');
    await novoAluno(gestor, { escolinhaId: quebra.id, turmaId: quebra.turmas[0].id, nome: 'Atleta Quebra', numero: 61 });
    await novoAluno(gestor, { escolinhaId: sadia.id, turmaId: sadia.turmas[0].id, nome: 'Atleta Sadia', numero: 62 });

    // um defeito que só existe numa escolinha
    await banco.query(`
      create or replace function teste_quebra_mensalidade() returns trigger language plpgsql as $$
      begin
        if new.escolinha_id = '${quebra.id}' then raise exception 'defeito de teste nesta escolinha'; end if;
        return new;
      end $$;
      create trigger teste_quebra before insert on mensalidades
        for each row execute function teste_quebra_mensalidade();
    `);
    inicio = (await banco.query('select now() as t')).rows[0].t;
  });

  afterAll(async () => {
    if (banco) {
      await banco.query('drop trigger if exists teste_quebra on mensalidades; drop function if exists teste_quebra_mensalidade()');
      // a rotina passou por todas as escolinhas do banco local: tira o que ela criou nas datas do teste
      await banco.query(`delete from fila_mensagens where agendada_para::date = $1`, [DIA_FILA]);
      await banco.query(`delete from mensalidades where competencia = $1`, [COMPETENCIA]);
      await banco.end();
    }
    await apagarEscolinha(gestor, quebra?.id);
    await apagarEscolinha(gestor, sadia?.id);
  });

  const mensalidades = async (esc) =>
    (await gestor.from('mensalidades').select('id').eq('escolinha_id', esc.id).eq('competencia', COMPETENCIA)).data;

  const registros = async (rotina, esc) =>
    (await banco.query(
      'select ok, total, erro from rotinas_execucoes where rotina = $1 and escolinha_id = $2 and em >= $3 order by em',
      [rotina, esc.id, inicio]
    )).rows;

  it('a escolinha com defeito não derruba a outra', async () => {
    await banco.query(`call rodar_rotina('mensalidades', $1)`, [COMPETENCIA]);
    expect(await mensalidades(quebra)).toHaveLength(0);
    expect(await mensalidades(sadia)).toHaveLength(1);
  });

  it('o erro fica anotado, e o acerto também', async () => {
    const [q] = await registros('mensalidades', quebra);
    expect(q).toMatchObject({ ok: false, total: null });
    expect(q.erro).toMatch(/defeito de teste/);
    expect(await registros('mensalidades', sadia)).toEqual([{ ok: true, total: 1, erro: null }]);
  });

  it('corrigido o defeito, rodar de novo completa sem duplicar', async () => {
    await banco.query('drop trigger teste_quebra on mensalidades');
    const { rows: [{ total }] } = await banco.query('select gerar_mensalidades_todas($1) as total', [COMPETENCIA]);
    expect(total).toBeGreaterThanOrEqual(1);
    expect(await mensalidades(quebra)).toHaveLength(1);
    expect(await mensalidades(sadia)).toHaveLength(1);
  });

  it('a fila de mensagens também roda escolinha por escolinha', async () => {
    await banco.query(`call rodar_rotina('mensagens', $1)`, [DIA_FILA]);
    for (const esc of [quebra, sadia]) {
      const r = await registros('mensagens', esc);
      expect(r.at(-1)).toMatchObject({ ok: true });
    }
  });

  it('rotina desconhecida é recusada antes de começar', async () => {
    await expect(banco.query(`call rodar_rotina('outra')`)).rejects.toThrow(/Rotina desconhecida/);
  });

  it('o gestor não lê o registro das rotinas nem chama a rotina', async () => {
    const { data, error } = await gestor.from('rotinas_execucoes').select('id').limit(1);
    expect(error || data.length === 0).toBeTruthy();
    const r = await gestor.rpc('rotina_da_escolinha', { p_rotina: 'mensalidades', p_escolinha: sadia.id });
    expect(r.error).toBeTruthy();
  });
});
