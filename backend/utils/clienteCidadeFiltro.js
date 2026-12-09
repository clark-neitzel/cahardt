/**
 * Agrupamento das cidades da tela Clientes (menu do filtro + o próprio filtro).
 *
 * Por que existe: `clientes.End_Cidade` guarda a grafia que veio do cadastro/CA/sync, e em
 * produção a MESMA cidade aparece de vários jeitos ("Joinville" 651, "joinville" 10, "JOINVILLE" 5,
 * " Joinville " com espaço). Agrupar/filtrar pelo texto exato fazia o menu mostrar a cidade
 * repetida e quem marcava uma delas perdia os clientes das outras sem aviso.
 *
 * A regra de "mesma cidade" é a do cadastro oficial: `chaveCidade` (sem acento, minúscula,
 * espaços aparados e colapsados — utils/cidade.js). Aqui só há funções PURAS (sem banco).
 */
const { chaveCidade, temAcento } = require('./cidade');

const colapsar = (v) => String(v).replace(/\s+/g, ' ').trim();
// "Joinville" (mista) ganha de "JOINVILLE"/"joinville" no desempate.
const caixaMista = (s) => s !== s.toUpperCase() && s !== s.toLowerCase();

/**
 * @param {Array<{valor: string|null, total: number}>} grupos  grafias distintas de End_Cidade + contagem
 * @param {Map<string,string>} [oficiais]  chave -> nome oficial (tabela `cidades`, só as ativas)
 * @returns {{ cidades: Array<{cidade: string, total: number, chave: string}>, semCidade: number, totalClientes: number }}
 */
function agruparCidades(grupos, oficiais = new Map()) {
    const porChave = new Map();
    let semCidade = 0;
    let totalClientes = 0;
    for (const g of grupos) {
        const n = g.total;
        totalClientes += n;
        const chave = chaveCidade(g.valor);
        if (!chave) { semCidade += n; continue; } // null, '' e só-espaços
        let item = porChave.get(chave);
        if (!item) { item = { chave, total: 0, grafias: new Map() }; porChave.set(chave, item); }
        item.total += n;
        const exibida = colapsar(g.valor);
        item.grafias.set(exibida, (item.grafias.get(exibida) || 0) + n);
    }
    const cidades = [...porChave.values()].map((item) => {
        let nome = oficiais.get(item.chave);
        if (!nome) {
            // mais clientes > tem acento > caixa mista > ordem alfabética (determinístico)
            nome = [...item.grafias.entries()].sort((a, b) =>
                (b[1] - a[1])
                || (Number(temAcento(b[0])) - Number(temAcento(a[0])))
                || (Number(caixaMista(b[0])) - Number(caixaMista(a[0])))
                || a[0].localeCompare(b[0], 'pt-BR'))[0][0];
        }
        return { cidade: nome, total: item.total, chave: item.chave };
    });
    cidades.sort((a, b) => a.cidade.localeCompare(b.cidade, 'pt-BR', { sensitivity: 'base' }));
    return { cidades, semCidade, totalClientes };
}

/**
 * Valores crus de End_Cidade que contam como as cidades pedidas.
 * @param {Array<{valor: string|null}>} grupos  grafias distintas existentes
 * @param {string[]} nomes        cidades pedidas (qualquer grafia: "JOINVILLE", " joinville ")
 * @param {boolean} incluirSemCidade  também devolve as grafias "vazias" ('' e só-espaços; null é por fora)
 * @returns {string[]}
 */
function variantesDasCidades(grupos, nomes, incluirSemCidade = false) {
    const chaves = new Set(nomes.map(chaveCidade).filter(Boolean));
    const saida = [];
    for (const g of grupos) {
        if (g.valor === null || g.valor === undefined) continue;
        const chave = chaveCidade(g.valor);
        if (chave ? chaves.has(chave) : incluirSemCidade) saida.push(g.valor);
    }
    return saida;
}

module.exports = { agruparCidades, variantesDasCidades };
