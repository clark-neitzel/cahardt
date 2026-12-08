// "Receita sugerida" dos Indicadores de Gestão (E2 do plano docs/plano-indicadores-margem-alvo.md,
// seção DECISÕES DO DONO): o MESMO percentual de corte em tudo que não é embalagem; a quantidade de
// peças do pacote nunca muda. Funções PURAS (testadas em receitaSugerida.casos.js). Nada é gravado.

export const CORTE_AVISO_PCT = 15;
// até 1 centavo de diferença é arredondamento (mesma folga do painel "Como chegar")
const FOLGA_CENTAVO = 0.0105;

const num = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const sigla = (u) => String(u || '').trim().toUpperCase();

const PESO = { KG: 1000, KILOGRAMA: 1000, QUILO: 1000, G: 1, GR: 1, GRAMA: 1 };
const VOLUME = { L: 1000, LT: 1000, LITRO: 1000, ML: 1 };

/** Como a unidade aparece na tela: peso vira g, volume vira ml, o resto vem como está. */
export function medida(unidade) {
    const u = sigla(unidade);
    if (PESO[u]) return { rotulo: 'g', fator: PESO[u], tipo: 'peso' };
    if (VOLUME[u]) return { rotulo: 'ml', fator: VOLUME[u], tipo: 'volume' };
    return { rotulo: u ? u.toLowerCase() : '', fator: 1, tipo: 'outro' };
}

// Subproduto "UN-..." fora de UN é peça cadastrada com a unidade errada: o corte mudaria a QUANTIDADE de peças.
const ehPecaForaDeUn = (l) => l.tipo === 'SUB' && /^\s*UN-/i.test(String(l.nome || '')) && sigla(l.unidade) !== 'UN';

export const mensagemPecaForaDeUn = (p) => `‘${p.nome}’ parece ser uma peça, mas está cadastrado em ${p.unidade || 'outra unidade'}. Troque a unidade para UN em PCP → Itens.`;
export const AVISO_PESO = 'O peso de cada peça diminui. Confira o peso informado no nome e no rótulo do produto.';

const casasPara = (v) => {
    const a = Math.abs(v);
    if (a >= 1000) return 0;
    if (a >= 10) return 1;
    if (a >= 1) return 2;
    if (a >= 0.1) return 3;
    if (a >= 0.01) return 4;
    return 5;
};
const arred = (v, casas) => Math.round(v * 10 ** casas) / 10 ** casas;
const texto = (v, casas) => v.toLocaleString('pt-BR', { maximumFractionDigits: casas });

/** Textos de uma linha. A diferença sai dos números JÁ arredondados, para a folha "fechar" na cozinha. */
export function textosDaLinha(l) {
    const m = medida(l.unidade);
    const un = m.rotulo ? ` ${m.rotulo}` : '';
    if (!num(l.qtdHoje)) return { hoje: '—', sugerido: '—', diferenca: '' };
    const hoje = Number(l.qtdHoje) * m.fator;
    const casas = casasPara(hoje);
    const h = arred(hoje, casas);
    if (l.fixo) return { hoje: `${texto(h, casas)}${un}`, sugerido: 'não muda', diferenca: '' };
    const s = arred(Number(l.qtdNova) * m.fator, casas);
    const d = arred(s - h, casas);
    return {
        hoje: `${texto(h, casas)}${un}`,
        sugerido: `${texto(s, casas)}${un}`,
        diferenca: d === 0 ? `0${un}` : `${d > 0 ? '+' : '−'}${texto(Math.abs(d), casas)}${un}`,
    };
}

export const textoPeso = (v, rotulo) => `${texto(arred(v, casasPara(v)), casasPara(v))} ${rotulo}`;

/** "20 peças", "1 peça", "cerca de 67 peças"; null quando a ficha não tem peças. */
export function textoPecas(n) {
    if (!num(n) || !(Number(n) > 0)) return null;
    const v = Number(n);
    const r = Math.max(1, Math.round(v));
    const nome = r === 1 ? 'peça' : 'peças';
    return Math.abs(v - r) < 0.05 ? `${r} ${nome}` : `cerca de ${r} ${nome}`;
}

export const textoPct = (pct) => `${Number(pct).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

/** A frase do topo (tela e folha). */
export function fraseCorte(receita) {
    const pecas = textoPecas(receita.pecas);
    return `Reduza ${textoPct(receita.pct)} em cada ingrediente. Embalagem não muda.${pecas ? ` O pacote continua com ${pecas}.` : ''}`;
}

const unicos = (lista) => [...new Set(lista)];

/**
 * @param ficha      resposta `ficha` de GET /produtos/:id/ficha-margem
 * @param custoIdeal custo ideal (C_s) do ponto da régua que o painel mostra
 * @returns status: 'peca_fora_de_un' | 'sem_dado' | 'sem_corte' | 'inviavel' | 'ok'
 */
export function calcularReceitaSugerida(ficha, custoIdeal) {
    const grupos = Array.isArray(ficha?.grupos) ? ficha.grupos : [];
    const linhas = grupos.flatMap((g) => (Array.isArray(g.linhas) ? g.linhas : []));
    // o servidor decide o que é fixo: embalagem e contagem de peças
    const fixa = (l) => l.fixo === true;
    const base = {
        fecha: ficha?.fecha === true,
        semPreco: unicos(linhas.filter((l) => l.semPreco).map((l) => l.nome)),
        pecas: num(ficha?.pecasNoPacote) ? Number(ficha.pecasNoPacote) : 0,
        pecasForaDeUn: [...new Map(linhas.filter(ehPecaForaDeUn).map((l) => [l.nome, { nome: l.nome, unidade: l.unidade }])).values()],
        contagens: [...new Map(linhas.filter((l) => l.contagem).map((l) => [l.nome, { nome: l.nome, prontoComFicha: !!l.prontoComFicha }])).values()],
        custoHoje: num(ficha?.custoFichaUn) ? Number(ficha.custoFichaUn) : null,
        custoIdeal: num(custoIdeal) ? Number(custoIdeal) : null,
        f: null, pct: null, custoSugerido: null, corteAlto: false, contadosCortados: [], grupos: [],
    };
    if (base.pecasForaDeUn.length) return { ...base, status: 'peca_fora_de_un' };
    if (!linhas.length || base.custoHoje == null || base.custoIdeal == null) return { ...base, status: 'sem_dado' };

    const excesso = base.custoHoje - base.custoIdeal;
    if (excesso <= FOLGA_CENTAVO) return { ...base, status: 'sem_corte', f: 0, pct: 0 };

    const U = linhas.reduce((s, l) => s + (fixa(l) ? 0 : Number(l.custoPorProduto) || 0), 0);
    const f = U > 0 ? excesso / U : null;
    if (f == null || f >= 1) return { ...base, status: 'inviavel' };

    let custoSugerido = 0;
    const contados = [];
    const saida = grupos.map((g) => {
        const ehPeca = g.peca != null;
        const ls = (g.linhas || []).map((l) => {
            const fixo = fixa(l);
            const qtdHoje = ehPeca ? l.qtdPorPeca : l.qtdPorProduto;
            custoSugerido += (Number(l.custoPorProduto) || 0) * (fixo ? 1 : 1 - f);
            // contado em unidade e entrando no corte: pode ser embalagem cadastrada como matéria-prima
            if (!fixo && medida(l.unidade).tipo === 'outro' && (!ehPeca || Number(qtdHoje) >= 1)) contados.push(l.nome);
            return {
                id: l.id, nome: l.nome, unidade: l.unidade, tipo: l.tipo, fixo, semPreco: !!l.semPreco,
                qtdHoje: num(qtdHoje) ? Number(qtdHoje) : null,
                qtdNova: num(qtdHoje) ? Number(qtdHoje) * (fixo ? 1 : 1 - f) : null,
            };
        });
        // peso por peça só quando TUDO que é cortado nela é peso/volume e não falta nada na soma
        // (outra peça dentro, ou item contado que fica de fora)
        let peso = null;
        const cortaveis = ls.filter((l) => !l.fixo);
        const incompleto = g.contemPeca === true || (g.linhas || []).some((l) => l.contagem);
        if (ehPeca && !incompleto && cortaveis.length && cortaveis.every((l) => l.qtdHoje != null && medida(l.unidade).tipo !== 'outro')) {
            const hoje = cortaveis.reduce((s, l) => s + l.qtdHoje * medida(l.unidade).fator, 0);
            const rotulo = cortaveis.every((l) => medida(l.unidade).tipo === 'volume') ? 'ml' : 'g';
            peso = { hoje, sugerido: hoje * (1 - f), rotulo };
        }
        return { id: g.id, peca: g.peca, pecasPorProduto: g.pecasPorProduto, linhas: ls, peso };
    });

    return {
        ...base, status: 'ok', f, pct: f * 100, custoSugerido,
        corteAlto: f * 100 > CORTE_AVISO_PCT, contadosCortados: unicos(contados), grupos: saida,
    };
}

/** Avisos da receita — vão para a tela E para a folha da cozinha, por isso NUNCA levam preço, R$ ou margem. */
export function avisosReceita(receita, ficha) {
    const avisos = [];
    if (receita.status === 'peca_fora_de_un') return avisos; // a mensagem própria substitui a receita
    if (!receita.fecha) avisos.push({ id: 'nao-fecha', texto: 'A soma dos ingredientes não bate com o total da ficha. Confira a ficha antes de usar: a impressão fica bloqueada.' });
    const pecaReduzida = receita.grupos.some((g) => g.peca != null && g.linhas.some((l) => !l.fixo && l.qtdHoje > 0));
    if (receita.status === 'ok' && pecaReduzida) avisos.push({ id: 'peso', texto: AVISO_PESO });
    if (receita.status === 'ok' || receita.status === 'inviavel') {
        receita.contagens.forEach((c, i) => avisos.push({ id: `contagem-${i}`, texto: `‘${c.nome}’ ${c.prontoComFicha ? 'é um produto pronto' : 'não tem ficha'}: não foi reduzido.` }));
    }
    if (receita.corteAlto) avisos.push({ id: 'corte-alto', texto: `Redução acima de ${CORTE_AVISO_PCT}%: o cliente costuma perceber.` });
    if (receita.semPreco.length) avisos.push({ id: 'sem-preco', texto: `Ingrediente sem preço: a conta pode estar errada (${receita.semPreco.join(', ')}).` });
    if (receita.contadosCortados.length) avisos.push({ id: 'contados', texto: `Contados em unidade e incluídos na redução: ${receita.contadosCortados.join(', ')}. Se algum for embalagem, marque como Embalagem em PCP → Itens (embalagem não muda).` });
    if (ficha?.tipoFicha === 'REFERENCIA') avisos.push({ id: 'referencia', texto: `Esta receita vem da ficha de ${ficha.produtoOrigem || 'outro produto'} (ficha de referência). Mudar a ficha muda os dois produtos.` });
    return avisos;
}
