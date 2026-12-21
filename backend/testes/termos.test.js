/* Aceite dos termos: a prova do contrato precisa ser do próprio usuário,
   com a hora do servidor. E o uso de imagem nasce desmarcado. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apagarEscolinha, clienteAnonimo, configurado, entrar, novaEscolinha, novoAluno } from './ajuda.js';

// versão de teste, para não marcar a versão real das contas fixas
const VERSAO = 'teste-0';

describe.skipIf(!configurado)('aceite dos termos e uso de imagem', () => {
  let gestor, colega, esc;

  beforeAll(async () => {
    gestor = await entrar('dono');
    colega = await entrar('colega');
    esc = await novaEscolinha(gestor, 'termos');
  });

  afterAll(async () => {
    await apagarEscolinha(gestor, esc?.id);
  });

  it('aceitar grava a hora do servidor, e aceitar de novo não muda a data', async () => {
    const antes = Date.now();
    const { data: primeira, error } = await gestor.rpc('aceitar_termos', { p_versao: VERSAO });
    expect(error).toBeNull();
    // aceite de rodada anterior vale; o que importa é não ser data do futuro
    expect(new Date(primeira).getTime()).toBeLessThanOrEqual(antes + 60_000);

    const { data: segunda } = await gestor.rpc('aceitar_termos', { p_versao: VERSAO });
    expect(segunda).toBe(primeira);
  });

  it('cada um só vê os próprios aceites', async () => {
    const { data: meus } = await gestor.from('aceites_termos').select('perfil_id').eq('versao', VERSAO);
    const { data: { user } } = await gestor.auth.getUser();
    expect(meus.every((a) => a.perfil_id === user.id)).toBe(true);
    expect(meus).toHaveLength(1);
  });

  it('ninguém escreve o aceite direto, nem em nome de outro', async () => {
    const { data: { user } } = await colega.auth.getUser();
    const { error } = await gestor.from('aceites_termos').insert({ perfil_id: user.id, versao: 'forjada' });
    expect(error).toBeTruthy();
    const { error: e2 } = await gestor.from('aceites_termos')
      .update({ aceito_em: '2000-01-01T00:00:00Z' }).eq('versao', VERSAO).select();
    // sem grant de update: erro, ou nenhuma linha
    const { data: depois } = await gestor.from('aceites_termos').select('aceito_em').eq('versao', VERSAO).single();
    expect(e2 || !depois.aceito_em.startsWith('2000')).toBeTruthy();
    expect(depois.aceito_em.startsWith('2000')).toBe(false);
  });

  it('o anônimo não aceita nada', async () => {
    const { error } = await clienteAnonimo().rpc('aceitar_termos', { p_versao: VERSAO });
    expect(error).toBeTruthy();
  });

  it('atleta cadastrado sem dizer nada nasce sem autorização de imagem', async () => {
    const a = await novoAluno(gestor, { escolinhaId: esc.id, turmaId: esc.turmas[0].id, nome: 'Imagem Padrão', numero: 51 });
    const { data } = await gestor.from('alunos').select('autoriza_imagem').eq('id', a.id).single();
    expect(data.autoriza_imagem).toBe(false);
  });

  it('ficha enviada sem o campo também', async () => {
    const r = await clienteAnonimo().rpc('enviar_pre_matricula', {
      p_codigo: esc.escolinha.codigo_matricula,
      p_dados: { aluno_nome: 'Ficha Sem Campo', resp_nome: 'Mãe Teste', resp_telefone: '(62) 99111-5151' },
    });
    expect(r.error).toBeNull();
    const { data } = await gestor.from('pre_matriculas').select('autoriza_imagem').eq('escolinha_id', esc.id).single();
    expect(data.autoriza_imagem).toBe(false);
  });
});
