/* O PostgREST corta toda resposta em max_rows (1000) sem avisar. O front
   pagina com range (todas(), em frontend/src/api/cliente.js); este teste
   confere, no banco de verdade, as duas metades disso: o corte existe, e
   paginar por range com ordem total traz tudo, sem repetir nem pular. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apagarEscolinha, configurado, entrar, novaEscolinha } from './ajuda.js';

const TOTAL = 1005;

describe.skipIf(!configurado)('listas maiores que 1000 linhas', () => {
  let gestor, esc;

  beforeAll(async () => {
    gestor = await entrar('dono');
    esc = await novaEscolinha(gestor, 'paginacao');
    // todos no mesmo dia: a ordem por data empata e só o id desempata
    const linhas = Array.from({ length: TOTAL }, (_, i) => ({
      escolinha_id: esc.id, descricao: `Lançamento ${i + 1}`, tipo: 'entrada',
      valor_centavos: 100, data: '2031-05-10',
    }));
    const { error } = await gestor.from('lancamentos').insert(linhas);
    if (error) throw new Error('lançamentos: ' + error.message);
  }, 60_000);

  afterAll(async () => {
    await apagarEscolinha(gestor, esc?.id);
  });

  const consulta = () =>
    gestor.from('lancamentos').select('id, valor_centavos').eq('escolinha_id', esc.id)
      .order('data', { ascending: false }).order('id');

  it('sem paginar, a resposta para em 1000 — sem erro nenhum', async () => {
    const { data, error } = await consulta();
    expect(error).toBeNull();
    expect(data).toHaveLength(1000);
  });

  it('paginando por range, vêm todas, cada uma uma vez', async () => {
    const todas = [];
    for (let de = 0; ; de += 1000) {
      const { data, error } = await consulta().range(de, de + 999);
      expect(error).toBeNull();
      todas.push(...data);
      if (data.length < 1000) break;
    }
    expect(todas).toHaveLength(TOTAL);
    expect(new Set(todas.map((l) => l.id)).size).toBe(TOTAL);
    expect(todas.reduce((s, l) => s + l.valor_centavos, 0)).toBe(TOTAL * 100);
  });
});
