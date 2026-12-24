import { describe, expect, it } from 'vitest';
import { valorNaData } from './valorNaData.js';

const m = {
  valor_centavos: 13000, vencimento: '2026-12-10', desconto_ate: '2026-12-05',
  desconto_centavos: 1000, multa_percentual: 2, juros_mes_percentual: 1,
};

describe('valor da cobrança numa data', () => {
  it('com desconto, cheio e com multa e juros', () => {
    expect(valorNaData(m, '2026-12-05')).toBe(12000);
    expect(valorNaData(m, '2026-12-10')).toBe(13000);
    expect(valorNaData(m, '2026-12-13')).toBe(13000 + 260 + 13);
  });

  it('sem regra, é o valor original', () => {
    expect(valorNaData({ valor_centavos: 9000, vencimento: '2026-12-10' }, '2026-12-20')).toBe(9000);
    expect(valorNaData({ valor_centavos: 9000 }, '2026-12-20')).toBe(9000);
  });
});
