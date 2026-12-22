/* Textos jurídicos: termos, acordo de tratamento, política de privacidade
   e o aviso que os pais leem. Os textos ficam em src/juridico/*.md; os
   dados de quem opera a plataforma, só aqui.

   O CPF vai mascarado de propósito: estes textos são públicos (site e
   repositório) e CPF inteiro à vista é convite a fraude. Nome, e-mail e
   o meio mascarado bastam para identificar o titular; o número completo
   é informado à escolinha que pedir. */
export const PLATAFORMA = {
  nome: 'Craque do Amanhã',
  titular: 'Breno Santos',
  tipo_documento: 'CPF',
  documento: '•••.586.031-••',
  email: 'brenoosant19@gmail.com',
  suporte: 'brenoosant19@gmail.com ou WhatsApp (64) 98148-1343',
  contato_privacidade: 'Breno Santos',
  foro: 'Goiânia/GO',
  vigencia: '1º de janeiro de 2027',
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
