/* LGPD: o responsável pede os dados dele e dos filhos, ou pede para
   apagar. Exportar tem de trazer tudo; excluir tem de tirar tudo que
   identifica — sem levar junto o registro fiscal e sem tocar em quem
   não pediu nada. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  apagarEscolinha, clienteAnonimo, configurado, entrar, novaEscolinha, novoAluno, novoResponsavel,
  novoTreino, pngMinimo, porNaEquipe,
} from './ajuda.js';

describe.skipIf(!configurado)('LGPD: exportar e excluir os dados de um titular', () => {
  let gestor, professor, esc, turma, resp, mais, irma, vizinho, mensalidade, tokenAntigo, caminhoFoto;

  beforeAll(async () => {
    gestor = await entrar('dono');
    professor = await entrar('colega');
    esc = await novaEscolinha(gestor, 'lgpd');
    turma = esc.turmas[0];
    await porNaEquipe(gestor, professor, esc.id);

    resp = await novoResponsavel(gestor, {
      escolinhaId: esc.id, nome: 'Marina Quintela', telefone: '(62) 99777-1212',
    });
    mais = await novoAluno(gestor, {
      escolinhaId: esc.id, turmaId: turma.id, nome: 'Heitor Quintela', numero: 21,
      responsavel_id: resp.id, observacoes: 'Asma leve', nascimento: '2016-04-02',
    });
    irma = await novoAluno(gestor, {
      escolinhaId: esc.id, turmaId: turma.id, nome: 'Lis Quintela', numero: 22, responsavel_id: resp.id,
    });
    const outro = await novoResponsavel(gestor, { escolinhaId: esc.id, nome: 'Vizinho Pai', telefone: '(62) 98888-0000' });
    vizinho = await novoAluno(gestor, {
      escolinhaId: esc.id, turmaId: turma.id, nome: 'Davi Vizinho', numero: 23, responsavel_id: outro.id,
    });

    // foto, chamada com motivo, avaliação, mensalidade paga, lead e ficha
    caminhoFoto = `${esc.id}/${mais.id}.png`;
    await gestor.storage.from('fotos').upload(caminhoFoto, pngMinimo(), { contentType: 'image/png', upsert: true });
    await gestor.from('alunos').update({ foto_path: caminhoFoto }).eq('id', mais.id);

    const treino = await novoTreino(gestor, { escolinhaId: esc.id, turmaId: turma.id, data: '2026-08-03' });
    await gestor.rpc('salvar_chamada', {
      p_treino: treino.id, p_marcas: [{ aluno_id: mais.id, marca: 'J', motivo: 'Crise de asma' }],
    });

    const { data: quesitos } = await gestor
      .from('quesitos_avaliacao').select('id').eq('escolinha_id', esc.id).order('ordem');
    await gestor.rpc('salvar_avaliacao', {
      p_aluno: mais.id, p_data: '2026-08-01',
      p_notas: [{ quesito_id: quesitos[0].id, nota: 4 }], p_observacao: 'Tímido com o grupo',
    });

    const { data: m } = await gestor
      .from('mensalidades')
      .insert({ escolinha_id: esc.id, aluno_id: mais.id, competencia: '2036-01-01', valor_centavos: 15000, vencimento: '2036-01-10' })
      .select('id')
      .single();
    mensalidade = m;
    await gestor.rpc('registrar_pagamento', { p_mensalidade: m.id, p_metodo: 'pix' });

    // mesmo telefone, escrito de outro jeito
    const { error: eLead } = await gestor.from('leads').insert({
      escolinha_id: esc.id, aluno_nome: 'Lis Quintela', resp_nome: 'Marina', telefone: '62997771212', origem: 'whatsapp',
    });
    if (eLead) throw new Error('lead: ' + eLead.message);
    await clienteAnonimo().rpc('enviar_pre_matricula', {
      p_codigo: esc.escolinha.codigo_matricula,
      p_dados: { aluno_nome: 'Caçula Quintela', resp_nome: 'Marina Quintela', resp_telefone: '62 99777-1212' },
    });

    tokenAntigo = (await gestor.rpc('token_responsavel', { p_responsavel: resp.id })).data;
  });

  afterAll(async () => {
    await gestor?.storage.from('fotos').remove([caminhoFoto]);
    await apagarEscolinha(gestor, esc?.id);
  });

  describe('quem pode', () => {
    it('o professor não exporta nem exclui', async () => {
      const exp = await professor.rpc('exportar_titular', { p_aluno: mais.id });
      expect(exp.error).toBeTruthy();
      const exc = await professor.rpc('anonimizar_titular', { p_aluno: mais.id, p_confirmacao: 'Heitor Quintela' });
      expect(exc.error).toBeTruthy();
    });

    it('o anônimo não chega às funções', async () => {
      const { error } = await clienteAnonimo().rpc('exportar_titular', { p_aluno: mais.id });
      expect(error).toBeTruthy();
    });
  });

  describe('exportar', () => {
    let dados;
    beforeAll(async () => {
      const { data, error } = await gestor.rpc('exportar_titular', { p_aluno: mais.id });
      if (error) throw new Error('exportar: ' + error.message);
      dados = data;
    });

    it('traz o responsável e os dois filhos — e não o vizinho', () => {
      expect(dados.responsavel.nome).toBe('Marina Quintela');
      expect(dados.atletas.map((a) => a.nome).sort()).toEqual(['Heitor Quintela', 'Lis Quintela']);
      expect(JSON.stringify(dados)).not.toContain('Davi Vizinho');
    });

    it('traz presença com motivo, avaliação e mensalidade', () => {
      const heitor = dados.atletas.find((a) => a.nome === 'Heitor Quintela');
      expect(heitor.observacoes).toBe('Asma leve');
      expect(heitor.presencas[0]).toMatchObject({ marca: 'J', motivo: 'Crise de asma' });
      expect(heitor.avaliacoes[0].observacao).toBe('Tímido com o grupo');
      expect(heitor.mensalidades[0].status).toBe('paga');
      expect(heitor.tem_foto).toBe(true);
    });

    it('acha lead e ficha pelo telefone, mesmo escrito de outro jeito', () => {
      expect(dados.contatos_de_interesse.map((l) => l.aluno_nome)).toContain('Lis Quintela');
      expect(dados.fichas_de_matricula.map((f) => f.aluno_nome)).toContain('Caçula Quintela');
    });

    it('o pedido fica registrado, sem dado pessoal', async () => {
      await gestor.rpc('registrar_exportacao', { p_aluno: mais.id });
      const { data } = await gestor.from('pedidos_titular').select('*').eq('escolinha_id', esc.id);
      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({ tipo: 'exportacao', atletas: 2 });
      expect(JSON.stringify(data)).not.toMatch(/Quintela|99777/);
    });
  });

  describe('excluir', () => {
    it('sem digitar o nome certo, não apaga nada', async () => {
      const { error } = await gestor.rpc('anonimizar_titular', { p_aluno: mais.id, p_confirmacao: 'Heitor' });
      expect(error?.message ?? '').toMatch(/Digite o nome/);
      const { data } = await gestor.from('alunos').select('nome').eq('id', mais.id).single();
      expect(data.nome).toBe('Heitor Quintela');
    });

    it('com o nome certo, anonimiza os dois filhos e devolve a foto para apagar', async () => {
      const { data, error } = await gestor.rpc('anonimizar_titular', {
        p_aluno: mais.id, p_confirmacao: '  heitor quintela ',
      });
      expect(error).toBeNull();
      expect(data.atletas).toBe(2);
      expect(data.fotos).toContain(caminhoFoto);

      const { data: alunos } = await gestor
        .from('alunos').select('nome, nascimento, observacoes, foto_path, ativo, numero')
        .in('id', [mais.id, irma.id]);
      for (const a of alunos) {
        expect(a).toMatchObject({ nome: 'Atleta removido', nascimento: null, observacoes: null, foto_path: null, ativo: false, numero: null });
      }
    });

    it('o responsável perde nome, telefone e e-mail — e o link antigo morre', async () => {
      const { data } = await gestor.from('responsaveis').select('nome, telefone, email, parentesco').eq('id', resp.id).single();
      expect(data).toEqual({ nome: 'Responsável removido', telefone: null, email: null, parentesco: null });

      const { data: portal } = await clienteAnonimo().rpc('portal_responsavel', { p_token: tokenAntigo });
      expect(portal).toBeNull();
    });

    it('somem avaliação, motivo da falta, lead e ficha', async () => {
      const { data: av } = await gestor.from('avaliacoes').select('id').eq('aluno_id', mais.id);
      expect(av).toEqual([]);
      const { data: pr } = await gestor.from('presencas').select('marca, motivo').eq('aluno_id', mais.id);
      expect(pr).toEqual([{ marca: 'J', motivo: null }]);
      const { data: leads } = await gestor.from('leads').select('id').eq('escolinha_id', esc.id);
      expect(leads).toEqual([]);
      const { data: fichas } = await gestor.from('pre_matriculas').select('id').eq('escolinha_id', esc.id);
      expect(fichas).toEqual([]);
    });

    it('o registro fiscal fica, mas sem o nome', async () => {
      const { data: m } = await gestor.from('mensalidades').select('status, valor_centavos').eq('id', mensalidade.id).single();
      expect(m).toEqual({ status: 'paga', valor_centavos: 15000 });
      const { data: l } = await gestor.from('lancamentos').select('descricao').eq('mensalidade_id', mensalidade.id).single();
      expect(l.descricao).not.toContain('Heitor');
      expect(l.descricao).toContain('Atleta removido');
    });

    it('quem não pediu nada continua intacto', async () => {
      const { data } = await gestor.from('alunos').select('nome, ativo').eq('id', vizinho.id).single();
      expect(data).toEqual({ nome: 'Davi Vizinho', ativo: true });
    });

    it('os dois pedidos ficam registrados', async () => {
      const { data } = await gestor.from('pedidos_titular').select('tipo').eq('escolinha_id', esc.id).order('feito_em');
      expect(data.map((p) => p.tipo)).toEqual(['exportacao', 'exclusao']);
    });
  });
});
