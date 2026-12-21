import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { identificacaoDaEscolinha, preencher } from './juridico.js';
import { Markdown } from './markdown.jsx';
import termos from '../juridico/termos-de-uso.md?raw';
import acordo from '../juridico/acordo-de-tratamento-de-dados.md?raw';
import privacidade from '../juridico/politica-de-privacidade.md?raw';
import aviso from '../juridico/aviso-de-privacidade-da-escolinha.md?raw';

describe('preencher', () => {
  it('troca os campos e deixa à vista o que faltar', () => {
    expect(preencher('{{a.x}} e {{a.y}}', { a: { x: 'um' } })).toBe('um e {{a.y}}');
  });

  it('os textos só usam campos que o sistema conhece', () => {
    const conhecidos = /^\{\{(plataforma\.(nome|titular|tipo_documento|documento|email|suporte|contato_privacidade|foro|vigencia)|escolinha\.(nome|identificacao))\}\}$/;
    for (const t of [termos, acordo, privacidade, aviso]) {
      for (const campo of t.match(/\{\{[^}]+\}\}/g) ?? []) expect(campo).toMatch(conhecidos);
    }
  });
});

describe('identificação da escolinha', () => {
  it('usa razão social e diz se o documento é CPF ou CNPJ', () => {
    expect(identificacaoDaEscolinha({ nome: 'Craque', razao_social: 'Craque LTDA', documento: '12.345.678/0001-90', cidade: 'Goiânia' }))
      .toBe('Craque LTDA (CNPJ 12.345.678/0001-90), Goiânia');
    expect(identificacaoDaEscolinha({ nome: 'Craque', cidade: 'Goiânia' })).toBe('Craque, Goiânia');
  });
});

describe('markdown', () => {
  it('monta título, lista, tabela e negrito sem virar HTML', () => {
    render(<Markdown texto={'# Título\n\nUm **forte** <b>x</b>\n\n- item um\n  continua\n\n| A | B |\n|---|---|\n| 1 | 2 |'} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Título' })).toBeInTheDocument();
    expect(screen.getByText('forte').tagName).toBe('STRONG');
    expect(screen.getByText(/<b>x<\/b>/)).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('item um continua');
    expect(screen.getByRole('cell', { name: '2' })).toBeInTheDocument();
  });

  it('os quatro textos montam sem quebrar', () => {
    for (const t of [termos, acordo, privacidade, aviso]) {
      const { unmount } = render(<Markdown texto={t} />);
      unmount();
    }
  });
});
