import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contextoGuardado, ehFalhaDeRede, ehRecusaDoBanco, guardarContexto, itemDaFila, lerFila,
  lerRascunho, porNaFila, sincronizarFila, tirarDaFila,
} from './offline.js';

const doBanco = (code, message) => Object.assign(new Error(message), { original: { code, message } });

const item = (treinoId, extra = {}) => ({
  treinoId, marcas: { a1: 'P' }, motivos: {}, perfilId: 'u1', turma: 'Sub-11', data: '2026-12-21', ...extra,
});
const semRede = () => Object.assign(new Error('Sem conexão com o servidor. Confira a internet.'), {
  original: { message: 'TypeError: Failed to fetch' },
});

beforeEach(() => localStorage.clear());

describe('falha de rede', () => {
  it('reconhece o fetch que não saiu, e não a recusa do banco', () => {
    expect(ehFalhaDeRede(semRede())).toBe(true);
    expect(ehFalhaDeRede(new TypeError('Load failed'))).toBe(true); // Safari
    expect(ehFalhaDeRede(new Error('Atleta com mensalidade em atraso'))).toBe(false);
  });
});

describe('fila da chamada', () => {
  it('um item por treino: salvar de novo substitui', () => {
    porNaFila(item('t1'));
    porNaFila(item('t1', { marcas: { a1: 'F' } }));
    porNaFila(item('t2'));
    expect(lerFila()).toHaveLength(2);
    expect(itemDaFila('t1').marcas).toEqual({ a1: 'F' });
    tirarDaFila('t1');
    expect(lerFila().map((i) => i.treinoId)).toEqual(['t2']);
  });

  it('a lista é a mesma referência enquanto nada muda', () => {
    porNaFila(item('t1'));
    expect(lerFila()).toBe(lerFila());
  });

  it('sobe o que é de quem está logado e tira da fila', async () => {
    porNaFila(item('t1'));
    porNaFila(item('t2', { perfilId: 'outra-pessoa' }));
    const salvar = vi.fn(async () => {});
    const enviados = await sincronizarFila({ perfilId: 'u1', salvar });
    expect(salvar).toHaveBeenCalledTimes(1);
    expect(salvar).toHaveBeenCalledWith('t1', { a1: 'P' }, {});
    expect(enviados.map((i) => i.treinoId)).toEqual(['t1']);
    expect(lerFila().map((i) => i.treinoId)).toEqual(['t2']);
  });

  it('sem sinal de novo, para e mantém tudo na fila', async () => {
    porNaFila(item('t1'));
    porNaFila(item('t2'));
    const salvar = vi.fn(async () => { throw semRede(); });
    await sincronizarFila({ perfilId: 'u1', salvar });
    expect(salvar).toHaveBeenCalledTimes(1);
    expect(lerFila()).toHaveLength(2);
  });

  it('recusa do banco sai da fila e volta como rascunho para corrigir', async () => {
    porNaFila(item('t1', { marcas: { a1: 'P', a2: 'F' } }));
    porNaFila(item('t2'));
    const aoRecusar = vi.fn();
    const salvar = vi.fn(async (id) => {
      if (id === 't1') throw doBanco('P0001', 'Davi está com mensalidade em atraso');
    });
    await sincronizarFila({ perfilId: 'u1', salvar, aoRecusar });
    expect(lerFila()).toHaveLength(0); // t2 subiu mesmo com t1 recusado
    expect(lerRascunho('t1').marcas).toEqual({ a1: 'P', a2: 'F' });
    expect(aoRecusar).toHaveBeenCalledWith(expect.objectContaining({ treinoId: 't1' }), expect.any(Error));
  });

  it('correção salva durante o envio continua na fila', async () => {
    porNaFila(item('t1'));
    const salvar = vi.fn(async () => { porNaFila(item('t1', { marcas: { a1: 'F' } })); });
    await sincronizarFila({ perfilId: 'u1', salvar });
    expect(itemDaFila('t1').marcas).toEqual({ a1: 'F' });
  });

  it('recusa de uma versão antiga não apaga a correção', async () => {
    porNaFila(item('t1'));
    const aoRecusar = vi.fn();
    const salvar = vi.fn(async () => {
      porNaFila(item('t1', { marcas: { a1: 'F' } }));
      throw doBanco('P0001', 'Atleta bloqueado');
    });
    await sincronizarFila({ perfilId: 'u1', salvar, aoRecusar });
    expect(itemDaFila('t1').marcas).toEqual({ a1: 'F' });
    expect(aoRecusar).not.toHaveBeenCalled();
  });

  it.each([
    ['JWT expirado', doBanco('PGRST301', 'JWT expired')],
    ['anônimo por sessão vencida', doBanco('42501', 'permission denied for function salvar_chamada')],
    ['timeout do banco', doBanco('57014', 'canceling statement due to statement timeout')],
    ['5xx sem código', new Error('Internal Server Error')],
  ])('%s não é recusa: fica na fila', async (_, erro) => {
    porNaFila(item('t1'));
    const aoRecusar = vi.fn();
    await sincronizarFila({ perfilId: 'u1', salvar: async () => { throw erro; }, aoRecusar });
    expect(lerFila()).toHaveLength(1);
    expect(lerRascunho('t1')).toBeNull();
    expect(aoRecusar).not.toHaveBeenCalled();
  });

  it('códigos de regra e de permissão são recusa', () => {
    for (const codigo of ['22023', '23505', 'P0001', 'P0002', '42501']) {
      expect(ehRecusaDoBanco(doBanco(codigo, 'x'))).toBe(true);
    }
  });
});

describe('contexto da sessão', () => {
  it('só devolve o contexto guardado para a mesma pessoa', () => {
    guardarContexto('u1', { nome: 'Ana' }, [{ id: 'e1' }]);
    expect(contextoGuardado('u1').escolinhas).toEqual([{ id: 'e1' }]);
    expect(contextoGuardado('u2')).toBeNull();
  });
});
