# Textos jurídicos — minuta

Os textos ficam em `frontend/src/juridico/` e o app os mostra:

| Arquivo | Quem lê | Onde aparece |
|---|---|---|
| `termos-de-uso.md` | gestor e professor | `#/termos`, no cadastro e na tela de aceite |
| `acordo-de-tratamento-de-dados.md` | o gestor | `#/acordo`, idem |
| `politica-de-privacidade.md` | quem tem conta e visitante | `#/privacidade`, idem |
| `aviso-de-privacidade-da-escolinha.md` | os pais | "Como a escolinha cuida dos seus dados", no rodapé da matrícula, do portal e da aula experimental |

O aviso aos pais é preenchido com os dados de cada escolinha, porque quem
responde perante eles é a escolinha, não a plataforma.

## Antes de publicar

1. **Preencha `frontend/src/lib/juridico.js`** (`PLATAFORMA`): nome da
   plataforma, quem é o titular (pessoa física ou CNPJ), documento, e-mail,
   suporte, foro e data de início. Enquanto não preencher, os textos mostram
   os colchetes, de propósito.
2. **Isto é uma minuta, não parecer jurídico.** Foi escrita a partir da LGPD,
   do Marco Civil, do ECA, do Código Civil, do CTN e das resoluções da ANPD
   vigentes até meados de 2026, e do que o sistema faz de fato. Quando houver
   faturamento, uma revisão por advogado vale a pena, sobretudo no limite de
   responsabilidade e no foro.
3. Mudou o texto de verdade? Suba `VERSAO_TERMOS` em `juridico.js`: todo
   usuário aceita de novo no próximo acesso.

## Ajustes no sistema que os textos pressupõem

Feitos: imagem desmarcada, aviso de saúde, aceite no cadastro e no primeiro
acesso, aviso nas três páginas públicas. Pendentes:

- **Registros de acesso por 6 meses.** O Marco Civil (art. 15) obriga o
  provedor de aplicação **constituído como pessoa jurídica** a guardá-los
  por 6 meses. O plano gratuito do Supabase guarda os logs por pouco tempo.
  Se a plataforma for operada por CNPJ, é preciso guardar esses registros
  (exportando os logs, ou pelo plano pago); se for pessoa física, ajuste a
  frase da Política.
- (Recomendado) **Fontes servidas pelo próprio site**, em vez do Google Fonts,
  para o IP dos pais não ir ao Google sem necessidade. Se continuar com o
  Google, o aviso já menciona.
