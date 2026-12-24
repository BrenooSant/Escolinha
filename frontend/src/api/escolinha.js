import { supabase } from '../lib/supabase.js';
import { exec, rpc } from './cliente.js';

/* A RLS deixa ver todos os membros das escolinhas em que você está —
   sem o filtro pelo seu id, a linha do gestor vinha junto e o professor
   herdava o papel dele na tela. */
export async function minhasEscolinhas() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return [];
  const linhas = await exec(
    supabase
      .from('membros')
      .select('papel, escolinha:escolinhas(id, nome, cidade, local_padrao, chave_pix, whatsapp, razao_social, documento, dia_vencimento, tolerancia_atraso, bloqueio_inadimplencia, dias_bloqueio, codigo_matricula, matriculas_abertas, exige_contrato)')
      .eq('perfil_id', session.user.id)
      .order('criado_em', { ascending: true })
  );
  return (linhas ?? [])
    .filter((l) => l.escolinha)
    .map((l) => ({ ...l.escolinha, papel: l.papel }));
}

export async function salvarEscolinha(id, dados) {
  return exec(supabase.from('escolinhas').update(dados).eq('id', id).select().single());
}

/* Só o dono consegue, pela RLS. O `select` no fim é essencial: sem ele,
   um delete barrado pela política volta sem erro e sem ter apagado nada. */

export async function trocarCodigoMatricula(id) {
  return rpc('trocar_codigo_matricula', { p_escolinha: id });
}

export async function equipe(escolinhaId) {
  return exec(
    supabase
      .from('membros')
      .select('papel, criado_em, perfil:perfis(id, nome, telefone)')
      .eq('escolinha_id', escolinhaId)
      .order('criado_em')
  );
}

export async function painelResumo(escolinhaId) {
  return rpc('painel_resumo', { p_escolinha: escolinhaId });
}

/* ---------------- encerrar ----------------
   Exportar devolve um JSON com todas as tabelas da escolinha (sem
   segredos). Encerrar apaga as fotos e depois a escolinha, nessa
   ordem: depois de apagada, o gestor já não pode mexer no Storage. */
export async function exportarTudo(id) {
  return rpc('exportar_escolinha', { p_escolinha: id });
}

async function arquivosDaPasta(pasta) {
  const caminhos = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from('fotos').list(pasta, { limit: 1000, offset });
    if (error) throw new Error('Não deu para listar as fotos: ' + error.message);
    // item sem id é subpasta; as fotos ficam direto na pasta
    caminhos.push(...data.filter((f) => f.id).map((f) => `${pasta}/${f.name}`));
    if (data.length < 1000) return caminhos;
  }
}

export async function encerrar(id, confirmacao) {
  const fotos = [...(await arquivosDaPasta(id)), ...(await arquivosDaPasta(`pre/${id}`))];
  for (let i = 0; i < fotos.length; i += 100) {
    const { error } = await supabase.storage.from('fotos').remove(fotos.slice(i, i + 100));
    if (error) throw new Error('Não deu para apagar as fotos: ' + error.message);
  }
  await rpc('encerrar_escolinha', { p_escolinha: id, p_confirmacao: confirmacao });
}
