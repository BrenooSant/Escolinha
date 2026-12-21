/* Markdown mínimo para os textos jurídicos: títulos, parágrafos, listas,
   tabelas, citação, linha, **negrito**, *itálico* e `código`. Monta
   elementos React — nada de innerHTML —, então texto nunca vira código. */

function inline(texto, chave = 'i') {
  const partes = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g;
  let ultimo = 0;
  let m;
  let n = 0;
  while ((m = re.exec(texto))) {
    if (m.index > ultimo) partes.push(texto.slice(ultimo, m.index));
    const t = m[0];
    const k = `${chave}-${n++}`;
    if (t.startsWith('**')) partes.push(<strong key={k} className="font-semibold text-ink">{inline(t.slice(2, -2), k)}</strong>);
    else if (t.startsWith('`')) partes.push(<code key={k} className="rounded bg-surface2 px-1 text-[0.92em]">{t.slice(1, -1)}</code>);
    else partes.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    ultimo = m.index + t.length;
  }
  if (ultimo < texto.length) partes.push(texto.slice(ultimo));
  return partes;
}

const celulas = (linha) => linha.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function Markdown({ texto }) {
  const linhas = texto.replace(/\r/g, '').split('\n');
  const blocos = [];
  let i = 0;
  let k = 0;

  while (i < linhas.length) {
    const l = linhas[i];
    if (!l.trim()) { i++; continue; }

    const titulo = /^(#{1,3})\s+(.*)$/.exec(l);
    if (titulo) {
      const nivel = titulo[1].length;
      const Tag = `h${nivel}`;
      const cls = nivel === 1 ? 'text-2xl mb-3' : nivel === 2 ? 'text-lg mt-7 mb-2' : 'text-base mt-5 mb-1.5';
      blocos.push(<Tag key={k++} className={cls}>{inline(titulo[2])}</Tag>);
      i++;
      continue;
    }

    if (/^-{3,}\s*$/.test(l)) {
      blocos.push(<hr key={k++} className="my-6 border-line" />);
      i++;
      continue;
    }

    if (l.trim().startsWith('|')) {
      const tabela = [];
      while (i < linhas.length && linhas[i].trim().startsWith('|')) tabela.push(linhas[i++]);
      const [cab, , ...corpo] = tabela;
      blocos.push(
        <div key={k++} className="my-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12.5px]">
            <thead>
              <tr>{celulas(cab).map((c, j) => <th key={j} className="border-b border-line px-2 py-1.5 font-semibold text-ink">{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {corpo.map((r, ri) => (
                <tr key={ri}>{celulas(r).map((c, j) => <td key={j} className="border-b border-line px-2 py-1.5 align-top">{inline(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (l.startsWith('>')) {
      const cit = [];
      while (i < linhas.length && linhas[i].startsWith('>')) cit.push(linhas[i++].replace(/^>\s?/, ''));
      blocos.push(
        <blockquote key={k++} className="my-3 rounded-lg bg-surface2 px-3.5 py-2.5">{inline(cit.join(' '))}</blockquote>
      );
      continue;
    }

    if (/^\s*-\s+/.test(l)) {
      const itens = [];
      while (i < linhas.length && (/^\s*-\s+/.test(linhas[i]) || (/^\s{2,}\S/.test(linhas[i]) && itens.length))) {
        if (/^\s*-\s+/.test(linhas[i])) itens.push(linhas[i].replace(/^\s*-\s+/, ''));
        else itens[itens.length - 1] += ' ' + linhas[i].trim();
        i++;
      }
      blocos.push(
        <ul key={k++} className="my-2 list-disc space-y-1 pl-5">{itens.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>
      );
      continue;
    }

    const par = [];
    while (
      i < linhas.length && linhas[i].trim() &&
      !/^(#{1,3}\s|-{3,}\s*$|\||>|\s*-\s+)/.test(linhas[i])
    ) par.push(linhas[i++].trim());
    blocos.push(<p key={k++} className="my-2">{inline(par.join(' '))}</p>);
  }

  return <div className="text-left text-[13.5px] leading-relaxed text-ink2">{blocos}</div>;
}
