/* Textos jurídicos: termos, acordo de tratamento, política de privacidade
   e o aviso que os pais leem. Os textos ficam em src/juridico/*.md; os
   dados de quem opera a plataforma, só aqui.

   PREENCHA antes de publicar. Enquanto houver campo com "[…]", a tela
   mostra o texto assim mesmo — é melhor um colchete à vista do que um
   nome inventado num contrato. */
export const PLATAFORMA = {
  nome: '[NOME DA PLATAFORMA]',
  titular: '[NOME COMPLETO OU RAZÃO SOCIAL]',
  tipo_documento: '[CPF ou CNPJ]',
  documento: '[NÚMERO]',
  email: '[E-MAIL DE CONTATO]',
  suporte: '[E-MAIL OU WHATSAPP DO SUPORTE]',
  contato_privacidade: '[NOME DE QUEM RESPONDE SOBRE DADOS]',
  foro: '[CIDADE/UF]',
  vigencia: '[DATA DE INÍCIO]',
};

/* Subir a versão faz todo usuário aceitar de novo no próximo acesso.
   Só suba quando o texto mudar de verdade. */
export const VERSAO_TERMOS = '1.0';

/* Troca {{grupo.campo}} pelo valor. Campo sem valor fica à vista, para
   não sair um aviso com buraco silencioso. */
export function preencher(texto, valores) {
  return texto.replace(/\{\{\s*([a-z_]+)\.([a-z_]+)\s*\}\}/g, (todo, grupo, campo) => {
    const v = valores?.[grupo]?.[campo];
    return v == null || v === '' ? todo : String(v);
  });
}

/* "Fulano Esportes LTDA (CNPJ 00.000.000/0001-00), Goiânia" — com o que
   a página tiver. O link de matrícula só tem nome e cidade, de propósito:
   o documento pode ser o CPF do professor, e o link circula em grupo. */
export function identificacaoDaEscolinha(e) {
  if (!e) return '';
  const nome = e.razao_social || e.nome;
  const doc = e.documento ? ` (${String(e.documento).replace(/\D/g, '').length > 11 ? 'CNPJ' : 'CPF'} ${e.documento})` : '';
  return `${nome}${doc}${e.cidade ? `, ${e.cidade}` : ''}`;
}
