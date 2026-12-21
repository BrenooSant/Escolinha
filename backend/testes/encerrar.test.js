/* Encerrar a escolinha: a cópia de tudo tem de sair sem segredo, e o
   apagar tem de levar tudo — inclusive as fotos, que o banco não apaga. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  apagarEscolinha, clienteAnonimo, configurado, entrar, novaEscolinha, novoAluno, novoResponsavel,
  pngMinimo, porNaEquipe,
} from './ajuda.js';

describe.skipIf(!configurado)('encerrar a escolinha', () => {
  let gestor, professor, esc, aluno, resp, encerrada = false;

  beforeAll(async () => {
    gestor = await entrar('dono');
    professor = await entrar('colega');
    esc = await novaEscolinha(gestor, 'encerrar');
    await porNaEquipe(gestor, professor, esc.id);
    resp = await novoResponsavel(gestor, { escolinhaId: esc.id, nome: 'Rosa Encerra', telefone: '(62) 99555-3030' });
    aluno = await novoAluno(gestor, {
      escolinhaId: esc.id, turmaId: esc.turmas[0].id, nome: 'Theo Encerra', numero: 41, responsavel_id: resp.id,
    });
    // uma foto de atleta e uma de ficha, nas duas pastas que a tela limpa
    for (const caminho of [`${esc.id}/${aluno.id}-1.png`, `pre/${esc.id}/ficha-1.png`]) {
      const { error } = await gestor.storage.from('fotos').upload(caminho, pngMinimo(), { contentType: 'image/png' });
      if (error) throw new Error('foto: ' + error.message);
    }
  });

  afterAll(async () => {
    if (!encerrada) await apagarEscolinha(gestor, esc?.id);
  });

  it('o professor não exporta nem encerra', async () => {
    expect((await professor.rpc('exportar_escolinha', { p_escolinha: esc.id })).error).toBeTruthy();
    const r = await professor.rpc('encerrar_escolinha', { p_escolinha: esc.id, p_confirmacao: esc.escolinha.nome });
    expect(r.error).toBeTruthy();
  });

  it('o anônimo não chega às funções', async () => {
    const { error } = await clienteAnonimo().rpc('exportar_escolinha', { p_escolinha: esc.id });
    expect(error).toBeTruthy();
  });

  it('a cópia traz as tabelas da escolinha, sem token nem chave', async () => {
    const { data, error } = await gestor.rpc('exportar_escolinha', { p_escolinha: esc.id });
    expect(error).toBeNull();
    expect(data.escolinha.id).toBe(esc.id);
    expect(data.alunos.map((a) => a.nome)).toEqual(['Theo Encerra']);
    expect(data.responsaveis[0].nome).toBe('Rosa Encerra');
    expect(data.responsaveis[0]).not.toHaveProperty('token');
    expect(data.turmas.length).toBeGreaterThan(0);
    expect(data.membros.length).toBe(2);
    for (const fora of ['asaas_segredo', 'tentativas_publicas', 'asaas_eventos']) {
      expect(data).not.toHaveProperty(fora);
    }
    expect(JSON.stringify(data)).not.toMatch(/"token"|"webhook_token"|"api_key"/);
  });

  it('com o nome errado, não apaga', async () => {
    const { error } = await gestor.rpc('encerrar_escolinha', { p_escolinha: esc.id, p_confirmacao: 'outra' });
    expect(error?.message ?? '').toMatch(/Digite o nome/);
    const { data } = await gestor.from('escolinhas').select('id').eq('id', esc.id);
    expect(data).toHaveLength(1);
  });

  it('o gestor lista e apaga as fotos das duas pastas, como a tela faz', async () => {
    for (const pasta of [esc.id, `pre/${esc.id}`]) {
      const { data } = await gestor.storage.from('fotos').list(pasta);
      const arquivos = data.filter((f) => f.id).map((f) => `${pasta}/${f.name}`);
      expect(arquivos).toHaveLength(1);
      const { data: removidos, error } = await gestor.storage.from('fotos').remove(arquivos);
      expect(error).toBeNull();
      expect(removidos).toHaveLength(1);
    }
  });

  it('com o nome certo, apaga tudo e o professor perde o acesso', async () => {
    const { error } = await gestor.rpc('encerrar_escolinha', {
      p_escolinha: esc.id, p_confirmacao: `  ${esc.escolinha.nome} `,
    });
    expect(error).toBeNull();
    encerrada = true;

    expect((await gestor.from('escolinhas').select('id').eq('id', esc.id)).data).toEqual([]);
    expect((await gestor.from('alunos').select('id').eq('id', aluno.id)).data).toEqual([]);
    expect((await professor.from('membros').select('perfil_id').eq('escolinha_id', esc.id)).data).toEqual([]);
  });

  it('o registro do encerramento não fica à vista de ninguém de fora', async () => {
    const { data, error } = await gestor.from('escolinhas_encerradas').select('*');
    // sem grant: erro de permissão, ou nada
    expect(error || data.length === 0).toBeTruthy();
  });
});
