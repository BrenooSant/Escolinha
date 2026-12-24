/* Quanto a cobrança valia num dia, para sugerir o valor quando o gestor
   confirma um pagamento feito antes de hoje. Espelha valor_atualizado()
   (20260919100000_regras_cobranca.sql): se a regra mudar lá, muda aqui.
   É só a sugestão — o campo é editável. */
export function valorNaData(m, data) {
  const base = m.valor_centavos;
  if (!data || !m.vencimento) return base;
  if (m.desconto_ate && data <= m.desconto_ate) {
    return Math.max(base - (m.desconto_centavos ?? 0), 0);
  }
  if (data <= m.vencimento) return base;

  const dias = Math.round((Date.parse(data) - Date.parse(m.vencimento)) / 864e5);
  // percentuais têm duas casas: em inteiros para não errar o arredondamento
  const multa = Math.round((base * Math.round(Number(m.multa_percentual ?? 0) * 100)) / 10_000);
  const juros = Math.round((base * Math.round(Number(m.juros_mes_percentual ?? 0) * 100) * dias) / 300_000);
  return base + multa + juros;
}
