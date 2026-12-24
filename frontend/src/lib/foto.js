/* Reduz a foto no próprio aparelho antes de enviar: foto de câmera tem
   vários MB e o link é preenchido no 4G. Sai sempre em JPEG (o que também
   deixa para trás a localização gravada no arquivo original).

   Se o navegador não conseguir abrir a imagem, devolve o arquivo como
   veio — quem chama confere tipo e tamanho depois. */
export async function reduzirFoto(arquivo, maximo = 1200, qualidade = 0.85) {
  if (typeof createImageBitmap !== 'function') return arquivo;
  try {
    const imagem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' });
    const escala = Math.min(1, maximo / Math.max(imagem.width, imagem.height));
    const tela = document.createElement('canvas');
    tela.width = Math.round(imagem.width * escala);
    tela.height = Math.round(imagem.height * escala);
    const pincel = tela.getContext('2d');
    // JPEG não tem transparência: sem fundo, o PNG recortado fica preto
    pincel.fillStyle = 'white';
    pincel.fillRect(0, 0, tela.width, tela.height);
    pincel.drawImage(imagem, 0, 0, tela.width, tela.height);
    imagem.close?.();
    const blob = await new Promise((ok) => tela.toBlob(ok, 'image/jpeg', qualidade));
    return blob ? new File([blob], 'foto.jpg', { type: 'image/jpeg' }) : arquivo;
  } catch {
    return arquivo;
  }
}
