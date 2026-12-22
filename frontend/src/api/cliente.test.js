import { describe, expect, it } from 'vitest';
import { PAGINA, todas } from './cliente.js';

/* Uma consulta de mentira que se comporta como o PostgREST: respeita o
   range e nunca devolve mais que PAGINA linhas. */
function tabela(total) {
  const linhas = Array.from({ length: total }, (_, i) => ({ id: i }));
  const pedidos = [];
  const montar = () => ({
    range(de, ate) {
      pedidos.push([de, ate]);
      return Promise.resolve({ data: linhas.slice(de, Math.min(ate + 1, de + PAGINA)), error: null });
    },
  });
  return { montar, pedidos };
}

describe('todas()', () => {
  it('junta as páginas até vir uma incompleta', async () => {
    const t = tabela(2 * PAGINA + 7);
    const r = await todas(t.montar);
    expect(r).toHaveLength(2 * PAGINA + 7);
    expect(new Set(r.map((l) => l.id)).size).toBe(r.length);
    expect(t.pedidos).toEqual([[0, PAGINA - 1], [PAGINA, 2 * PAGINA - 1], [2 * PAGINA, 3 * PAGINA - 1]]);
  });

  it('lista pequena custa um pedido só', async () => {
    const t = tabela(12);
    expect(await todas(t.montar)).toHaveLength(12);
    expect(t.pedidos).toHaveLength(1);
  });

  it('múltiplo exato de PAGINA pede uma página vazia no fim e para', async () => {
    const t = tabela(PAGINA);
    expect(await todas(t.montar)).toHaveLength(PAGINA);
    expect(t.pedidos).toHaveLength(2);
  });

  it('erro em qualquer página vira exceção, não lista pela metade', async () => {
    let n = 0;
    const montar = () => ({
      range: () => Promise.resolve(n++ === 0
        ? { data: Array(PAGINA).fill({}), error: null }
        : { data: null, error: { message: 'caiu' } }),
    });
    await expect(todas(montar)).rejects.toThrow();
  });
});
