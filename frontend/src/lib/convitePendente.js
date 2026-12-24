/* Token do convite que a pessoa abriu antes de ter conta. Com confirmação
   de e-mail ligada, ela volta pelo login sem o link na mão — e sem isto
   cairia em "crie a sua escolinha". */
const CHAVE = 'convite:pendente';

export function guardarConvite(token) {
  try {
    localStorage.setItem(CHAVE, token);
  } catch { /* sem storage: ela abre o link do convite de novo */ }
}

export function convitePendente() {
  try {
    return localStorage.getItem(CHAVE);
  } catch {
    return null;
  }
}

export function esquecerConvite() {
  try {
    localStorage.removeItem(CHAVE);
  } catch { /* nada a fazer */ }
}
