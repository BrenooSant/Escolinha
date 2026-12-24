import { useState } from 'react';
import { Alerta, Btn, Field, Input, Sheet, SheetFoot, useToast } from '../ui.jsx';
import { useAcao } from '../hooks/dados.js';
import * as apiFinanceiro from '../api/financeiro.js';
import { brl, dataBR, deCentavos, hojeISO, paraCentavos, paraISO } from '../lib/format.js';
import { valorNaData } from '../lib/valorNaData.js';

/* O responsável avisou que pagou: a baixa é do dia do pagamento, não do
   dia em que o gestor conferiu o extrato — senão cobra multa de quem
   pagou em dia. Monte com `key` pela mensalidade. */
export default function ConfirmarPagamento({ mensalidade: m, onFechar }) {
  const toast = useToast();
  const hoje = hojeISO();
  const avisado = m.avisado_em ? paraISO(new Date(m.avisado_em)) : hoje;
  const [data, setData] = useState(avisado);
  /* null = ninguém digitou: o valor acompanha a data. */
  const [digitado, setDigitado] = useState(null);
  const [erro, setErro] = useState(null);
  const valor = digitado ?? deCentavos(valorNaData(m, data));

  const baixar = useAcao((dados) => apiFinanceiro.registrarPagamento(m.id, dados), {
    silencioso: true,
    sucesso: (pago) => {
      toast(`Pagamento de ${brl(pago)} registrado — já entrou no caixa`);
      onFechar();
    },
  });

  const enviar = (e) => {
    e.preventDefault();
    setErro(null);
    const centavos = paraCentavos(valor);
    if (!data) return setErro('Informe o dia do pagamento.');
    if (data > hoje) return setErro('O pagamento não pode ser no futuro.');
    if (centavos <= 0) return setErro('Informe o valor que entrou.');
    baixar.mutate({ data, valor: centavos }, { onError: (err) => setErro(err.message) });
  };

  return (
    <Sheet aberto onFechar={onFechar} largura="max-w-sm" rotulo="Confirmar pagamento">
      <form onSubmit={enviar} noValidate>
        <div className="px-5 pt-5 pb-1">
          <h3 className="text-lg">Confirmar pagamento</h3>
          <p className="mt-1.5 text-[13px] text-ink3">
            {m.aluno_nome ? `${m.aluno_nome} · ` : ''}venceu em {dataBR(m.vencimento)}. Confira no
            extrato o dia e o valor que entraram.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 px-5 py-4">
          <Field label="Pago em">
            <Input type="date" value={data} max={hoje} onChange={(e) => setData(e.target.value)} />
          </Field>
          <Field label="Valor recebido (R$)">
            <Input inputMode="decimal" value={valor} onChange={(e) => setDigitado(e.target.value)} />
          </Field>
          <Alerta>{erro}</Alerta>
        </div>
        <SheetFoot>
          <Btn variante="ghost" type="button" onClick={onFechar}>Cancelar</Btn>
          <Btn type="submit" carregando={baixar.isPending}>Dar baixa</Btn>
        </SheetFoot>
      </form>
    </Sheet>
  );
}
