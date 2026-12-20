/* Link público de matrícula: a única porta por onde entra gente de fora.
   O que ela devolve, o que ela aceita, e onde o visitante pode gravar. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EH_LOCAL, apagarEscolinha, clienteAnonimo, configurado, entrar, novaEscolinha, novoAluno, pngMinimo,
} from './ajuda.js';

describe.skipIf(!configurado)('link público de matrícula', () => {
  let sb, anon, esc, turma, codigo, caminhoFoto;

  const ficha = (extra = {}) => ({
    aluno_nome: 'Gabriel Souza Antunes',
    nascimento: '2015-03-12',
    posicao: 'Meia',
    turma_id: turma.id,
    resp_nome: 'Cristiane Antunes',
    resp_parentesco: 'Mãe',
    resp_telefone: '(62) 99401-7788',
    observacoes: 'Usa óculos de grau; joga sem.',
    ...extra,
  });

  beforeAll(async () => {
    sb = await entrar('dono');
    anon = clienteAnonimo();
    esc = await novaEscolinha(sb, 'matricula');
    turma = esc.turmas[1];
    codigo = esc.escolinha.codigo_matricula;
  });

  afterAll(async () => { await apagarEscolinha(sb, esc?.id); });

  it('o código tem 8 caracteres sem letras ambíguas', () => {
    expect(codigo).toMatch(/^[A-Z2-9]{8}$/);
    expect(codigo).not.toMatch(/[OI01]/);
  });

  it('a página pública mostra turmas e vagas, nunca a lista de atletas', async () => {
    await novoAluno(sb, { escolinhaId: esc.id, turmaId: turma.id, nome: 'Atleta Sigiloso', numero: 5 });

    const { data } = await anon.rpc('escolinha_publica', { p_codigo: codigo });
    expect(data.nome).toBe(esc.nome);
    expect(data.turmas).toHaveLength(4);
    expect(data.turmas[0]).toHaveProperty('vagas');
    expect(JSON.stringify(data)).not.toContain('Atleta Sigiloso');
  });

  it('aceita o código em minúsculas', async () => {
    const { data } = await anon.rpc('escolinha_publica', { p_codigo: codigo.toLowerCase() });
    expect(data.nome).toBe(esc.nome);
  });

  it('código inexistente devolve nulo', async () => {
    const { data } = await anon.rpc('escolinha_publica', { p_codigo: 'NAOEXIST' });
    expect(data).toBeNull();
  });

  it('com as matrículas encerradas, o link para de responder', async () => {
    await sb.from('escolinhas').update({ matriculas_abertas: false }).eq('id', esc.id);
    const { data } = await anon.rpc('escolinha_publica', { p_codigo: codigo });
    expect(data).toBeNull();

    const { error } = await anon.rpc('enviar_pre_matricula', { p_codigo: codigo, p_dados: ficha() });
    expect(error).toBeTruthy();

    await sb.from('escolinhas').update({ matriculas_abertas: true }).eq('id', esc.id);
  });

  it('sem ficha, o visitante não grava foto em lugar nenhum', async () => {
    const inventado = await anon.storage
      .from('fotos').upload(`pre/${esc.id}/${crypto.randomUUID()}.png`, pngMinimo(), { contentType: 'image/png' });
    expect(inventado.error).toBeTruthy();

    const foraDePre = await anon.storage.from('fotos').upload(`${esc.id}/direto.png`, pngMinimo());
    expect(foraDePre.error).toBeTruthy();

    const pastaTorta = await anon.storage.from('fotos').upload('pre/naoehuuid/x.png', pngMinimo());
    expect(pastaTorta.error).toBeTruthy();
  });

  it('a ficha é aceita, devolve um protocolo e reserva o caminho da foto', async () => {
    const { data } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo, p_dados: ficha({ foto_ext: 'png' }),
    });
    expect(data.ok).toBe(true);
    expect(data.protocolo).toMatch(/^[0-9A-F]{6}$/);
    expect(data.foto_path).toMatch(new RegExp(`^pre/${esc.id}/[0-9a-f-]{36}\\.png$`));
    caminhoFoto = data.foto_path;
  });

  it('a foto sobe no caminho reservado — uma vez só', async () => {
    const ok = await anon.storage.from('fotos').upload(caminhoFoto, pngMinimo(), { contentType: 'image/png' });
    expect(ok.error).toBeNull();

    const deNovo = await anon.storage.from('fotos').upload(caminhoFoto, pngMinimo(), { contentType: 'image/png' });
    expect(deNovo.error).toBeTruthy();
  });

  it('o responsável envia mas não lê o que mandou', async () => {
    const { data } = await anon.storage.from('fotos').list(`pre/${esc.id}`);
    expect(data ?? []).toEqual([]);
  });

  it('a mesma ficha enviada de novo é barrada', async () => {
    const { error } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo, p_dados: ficha(),
    });
    expect(error?.message ?? '').toMatch(/já foi enviada/i);
  });

  it.each([
    ['nome curto', { aluno_nome: 'Jo' }],
    ['sem responsável', { resp_nome: '' }],
    ['telefone sem DDD', { resp_telefone: '99999' }],
  ])('recusa ficha com %s', async (_, quebrado) => {
    const { error } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Outro Nome', resp_telefone: '(62) 91111-2222', ...quebrado }),
    });
    expect(error).toBeTruthy();
  });

  it('ignora caminho de foto inventado pelo visitante', async () => {
    const { data } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({
        aluno_nome: 'Foto Alheia',
        resp_telefone: '(62) 93333-4444',
        foto_path: 'pre/00000000-0000-0000-0000-000000000000/x.png',
      }),
    });
    expect(data.foto_path).toBeNull();
    const { data: guardada } = await sb
      .from('pre_matriculas').select('foto_path').eq('escolinha_id', esc.id).eq('aluno_nome', 'Foto Alheia').single();
    expect(guardada.foto_path).toBeNull();
    await sb.from('pre_matriculas').delete().eq('escolinha_id', esc.id).eq('aluno_nome', 'Foto Alheia');
  });

  it('recusa foto que não é imagem', async () => {
    const { error } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Arquivo Estranho', resp_telefone: '(62) 93333-5555', foto_ext: 'exe' }),
    });
    expect(error?.message ?? '').toMatch(/JPG, PNG ou WEBP/);
  });

  it('a reserva da foto vence em 30 minutos', async () => {
    const { data } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Foto Atrasada', resp_telefone: '(62) 93333-6666', foto_ext: 'jpg' }),
    });
    await sb.from('pre_matriculas')
      .update({ enviada_em: new Date(Date.now() - 31 * 60e3).toISOString() })
      .eq('escolinha_id', esc.id).eq('aluno_nome', 'Foto Atrasada');

    const tarde = await anon.storage.from('fotos').upload(data.foto_path, pngMinimo(), { contentType: 'image/jpeg' });
    expect(tarde.error).toBeTruthy();
    await sb.from('pre_matriculas').delete().eq('escolinha_id', esc.id).eq('aluno_nome', 'Foto Atrasada');
  });

  it('o campo-isca finge que deu certo e não grava nada', async () => {
    const { data } = await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Robo Preenchedor', resp_telefone: '(62) 93333-7777', site: 'http://spam' }),
    });
    expect(data.ok).toBe(true);
    const { data: linhas } = await sb
      .from('pre_matriculas').select('id').eq('escolinha_id', esc.id).eq('aluno_nome', 'Robo Preenchedor');
    expect(linhas).toEqual([]);
  });

  it('a ficha não vira aluno sozinha', async () => {
    const { data } = await sb.from('vw_alunos').select('nome').eq('escolinha_id', esc.id);
    expect(data.map((a) => a.nome)).not.toContain('Gabriel Souza Antunes');
  });

  it('aprovar cria responsável, atleta, mensalidade — e leva a foto junto', async () => {
    const { data: pend } = await sb
      .from('pre_matriculas').select('*').eq('escolinha_id', esc.id).eq('status', 'pendente');
    expect(pend).toHaveLength(1);

    const { data: novoId } = await sb.rpc('aprovar_pre_matricula', {
      p_id: pend[0].id, p_turma_id: turma.id, p_numero: null,
    });

    const { data: aluno } = await sb.from('vw_alunos').select('*').eq('id', novoId).single();
    expect(aluno.nome).toBe('Gabriel Souza Antunes');
    expect(aluno.turma_nome).toBe(turma.nome);
    expect(aluno.responsavel_nome).toBe('Cristiane Antunes');
    expect(aluno.foto_path).toBe(caminhoFoto);
    expect(aluno.mensalidade_id).toBeTruthy();
    expect(aluno.numero).toBeTruthy();
  });

  it('o professor lê a foto que o pai mandou, por URL assinada', async () => {
    const { data } = await sb.storage.from('fotos').createSignedUrl(caminhoFoto, 60);
    expect(data?.signedUrl).toContain('token=');
  });

  it('irmão com o mesmo telefone entra sob o mesmo responsável', async () => {
    await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Irmã Antunes' }),
    });

    const { data: pend } = await sb
      .from('pre_matriculas').select('*').eq('escolinha_id', esc.id).eq('status', 'pendente');
    const { data: irmaId } = await sb.rpc('aprovar_pre_matricula', { p_id: pend[0].id });

    const { data: alunos } = await sb
      .from('vw_alunos').select('*').eq('escolinha_id', esc.id).eq('ativo', true);
    const irma = alunos.find((a) => a.id === irmaId);
    const gabriel = alunos.find((a) => a.nome === 'Gabriel Souza Antunes');
    expect(irma.responsavel_id).toBe(gabriel.responsavel_id);
  });

  it('recusar não cria atleta nenhum', async () => {
    await anon.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: 'Não Vai Entrar', resp_telefone: '(62) 95555-6666' }),
    });
    const { data: pend } = await sb
      .from('pre_matriculas').select('*').eq('escolinha_id', esc.id).eq('status', 'pendente');

    await sb.rpc('recusar_pre_matricula', { p_id: pend[0].id, p_motivo: 'Sem vaga na categoria' });

    const { data: decidida } = await sb.from('pre_matriculas').select('*').eq('id', pend[0].id).single();
    expect(decidida.status).toBe('recusada');
    expect(decidida.aluno_id).toBeNull();

    const { data: alunos } = await sb.from('vw_alunos').select('nome').eq('escolinha_id', esc.id);
    expect(alunos.map((a) => a.nome)).not.toContain('Não Vai Entrar');
  });

  it.skipIf(!EH_LOCAL)('o mesmo aparelho para na 11ª ficha da hora; outro aparelho passa', async () => {
    const aparelho = clienteAnonimo({ 'cf-connecting-ip': '203.0.113.7' });
    const outro = clienteAnonimo({ 'cf-connecting-ip': '203.0.113.8' });
    const enviar = (cliente, i) => cliente.rpc('enviar_pre_matricula', {
      p_codigo: codigo,
      p_dados: ficha({ aluno_nome: `Atleta Limite ${i}`, resp_telefone: `(62) 97000-00${String(i).padStart(2, '0')}` }),
    });

    for (let i = 1; i <= 10; i++) {
      const { error } = await enviar(aparelho, i);
      expect(error, `ficha ${i}`).toBeNull();
    }
    const { error: barrada } = await enviar(aparelho, 11);
    expect(barrada?.message ?? '').toMatch(/deste aparelho/i);

    const { error: liberada } = await enviar(outro, 12);
    expect(liberada).toBeNull();
  });

  it('trocar o código invalida o link antigo', async () => {
    const { data: novo } = await sb.rpc('trocar_codigo_matricula', { p_escolinha: esc.id });
    expect(novo).not.toBe(codigo);

    const { data: velho } = await anon.rpc('escolinha_publica', { p_codigo: codigo });
    expect(velho).toBeNull();
  });
});
