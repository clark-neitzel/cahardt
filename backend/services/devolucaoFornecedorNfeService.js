// NF-e de DEVOLUÇÃO A FORNECEDOR (devolução de COMPRA) pela Focus NFe.
// Nota de SAÍDA, finalidade 4, com o EMITENTE da nota de origem como destinatário.
// Regras fiscais fechadas com a contabilidade em 17/12/2026 — docs/devolucao-fornecedor/ESPECIFICACAO.md
// e docs/focus-nfe-api.md: CSOSN 900 destacando ICMS na proporção devolvida (mesma base e alíquota
// da origem), sem IBS/CBS.
//
// NÃO confundir com a devolução de CLIENTE (focusNfeEmissaoService.emitirDevolucao, fluxo protegido
// do Caixa): aqui não há Devolucao, pedido, estoque nem contas a pagar — só a nota fiscal.
// Sem $transaction: cada passo grava uma linha só.
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const focusNfe = require('./focusNfeService');
const emissao = require('./focusNfeEmissaoService');
const { parseNfeOrigem } = require('./nfeOrigemParser');
const { assertNaoAgente } = require('../utils/agenteContexto');
const { normalizarChaveNFe } = require('../utils/documento');
const { montarInfoComplementar } = require('../utils/infoComplementarNfe');

const { EMITENTE } = emissao;
const TIPO = 'DEVOLUCAO_FORNECEDOR';
const STATUS_QUE_CONSOMEM_SALDO = ['AUTORIZADO', 'PROCESSANDO'];
const MINUTOS_PARA_DESISTIR = 5; // Focus não conhece a ref depois disso = o envio não chegou lá
const STATUS_NOTA_BLOQUEADOS = {
    CANCELADA_EMITENTE: 'A nota de origem foi cancelada pelo fornecedor.',
    RECUSADA: 'Esta nota foi recusada na SEFAZ (desconhecimento ou operação não realizada).',
    IGNORADA: 'Esta nota está ignorada em Notas Recebidas. Reative a nota antes de devolver.',
};
// Referência da nota de origem desta devolução: SEMPRE no cabeçalho (`notas_referenciadas`), nunca por item.
// Motivo (homologação Focus, 17/12/2026): na nota de SAÍDA a referência POR ITEM
// (chave_acesso_dfe_referenciado + numero_item_dfe_referenciado) foi REJEITADA pela SEFAZ com
// "321 NF-e de devolucao de mercadoria nao possui documento fiscal referenciado"; só a do cabeçalho
// autorizou (NF 5031/5032). Vale só para a devolução a fornecedor — a config global
// `nfe_devolucao_ref_item` (venda, bonificação, devolução de cliente) NÃO é consultada aqui.
const REF_POR_ITEM = false;
// Regra fiscal desta devolução (CRT 1 + CSOSN 900) foi aprovada pela Kontisa SÓ para o Simples Nacional.
// A partir de 01/01/2027 a Hardt emite em regime normal (CRT 3): sem regra aprovada, FALHA FECHADA.
const MSG_REGIME_NORMAL = 'Devolução a fornecedor no regime normal (a partir de 01/01/2027): aguardando a regra da contabilidade. A nota não foi emitida.';
const MSG_SEM_RESPOSTA = 'Sem resposta da Focus no envio. Não emita de novo: clique em "Consultar" para saber se a nota saiu.';

class ErroDevolucao extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
        this.name = 'ErroDevolucao';
    }
}

// Arredondamentos sem o erro de ponto flutuante (249.048 -> 249.05; 24.9048 -> 24.90).
const arred = (n, casas) => Math.round(Number((n * 10 ** casas).toFixed(6))) / 10 ** casas;
const round2 = (n) => arred(n, 2);
const round4 = (n) => arred(n, 4);
const brl = (n) => Number(n).toFixed(2).replace('.', ',');
const qtdBR = (n) => String(n).replace('.', ',');

const caminhoXmlNota = (nota) => {
    if (nota.xmlPath) {
        return path.isAbsolute(nota.xmlPath) ? nota.xmlPath : path.join(__dirname, '..', nota.xmlPath);
    }
    return path.join(__dirname, '../uploads/notas-xml', `${nota.chave}.xml`);
};

function lerOrigem(nota) {
    const arquivo = caminhoXmlNota(nota);
    if (!fs.existsSync(arquivo)) return { origem: null, erro: 'O XML desta nota não está no servidor. Baixe ou reimporte o XML em Notas Recebidas.' };
    try {
        return { origem: parseNfeOrigem(fs.readFileSync(arquivo, 'utf8')), erro: null };
    } catch (e) {
        return { origem: null, erro: `Não foi possível ler o XML da nota: ${e.message}` };
    }
}

// Por que esta nota NÃO pode ser devolvida (null = pode). A ordem vai do mais geral ao mais específico.
function motivoDeBloqueio(nota, origem, erroXml) {
    if (nota.tipo !== 'NFE') return 'Só é possível devolver NF-e de produto (esta é uma nota de serviço).';
    if (STATUS_NOTA_BLOQUEADOS[nota.status]) return STATUS_NOTA_BLOQUEADOS[nota.status];
    if (String(nota.chave || '').startsWith('MANUAL-') || !normalizarChaveNFe(nota.chave)) {
        return 'Esta nota não tem chave de acesso de NF-e válida (lançamento manual).';
    }
    if (erroXml) return erroXml;
    if (!origem) return 'XML da nota indisponível.';
    if (origem.chave !== normalizarChaveNFe(nota.chave)) return 'O XML salvo não é desta nota (chave diferente). Reimporte o XML.';
    if (origem.modelo && origem.modelo !== '55') return 'Só é possível devolver NF-e modelo 55.';
    if (origem.finNFe === '4') return 'Esta nota de origem já é uma nota de devolução.';
    if (origem.destinatario.documento !== EMITENTE.cnpj_emitente) return 'O XML desta nota não tem a Hardt como destinatária — não há compra nossa para devolver.';
    const e = origem.emitente;
    const faltando = [];
    if (!e.cnpj && !e.cpf) faltando.push('CNPJ/CPF');
    if (!e.nome) faltando.push('nome');
    if (!e.logradouro) faltando.push('rua');
    if (!e.numero) faltando.push('número');
    if (!e.bairro) faltando.push('bairro');
    if (!e.municipio) faltando.push('cidade');
    if (!e.uf) faltando.push('UF');
    if (!e.cep) faltando.push('CEP');
    if (faltando.length) return `A nota de origem não traz os dados completos do fornecedor (falta ${faltando.join(', ')}).`;
    if (!origem.itens.length) return 'A nota de origem não tem itens.';
    return null;
}

async function carregar(notaEntradaId) {
    const nota = await prisma.notaEntrada.findUnique({ where: { id: notaEntradaId } });
    if (!nota) throw new ErroDevolucao(404, 'Nota não encontrada.');
    // Uma leitura só: dela saem o saldo, o "em andamento" e o número da próxima ref. É isso que
    // faz dois cliques simultâneos caírem na mesma ref (e o @unique barrar o segundo).
    const registros = await prisma.notaFiscalApp.findMany({
        where: { notaEntradaId: nota.id, tipo: TIPO },
        orderBy: { criadoEm: 'desc' },
    });
    const { origem, erro } = nota.tipo === 'NFE' ? lerOrigem(nota) : { origem: null, erro: null };
    return { nota, registros, origem, motivoBloqueio: motivoDeBloqueio(nota, origem, erro) };
}

// Map numeroItem -> quantidade já devolvida (autorizada ou em processamento) neste ambiente.
function devolvidoPorItem(registros, ambiente) {
    const mapa = new Map();
    for (const r of registros) {
        if (r.ambiente !== ambiente || !STATUS_QUE_CONSOMEM_SALDO.includes(r.status)) continue;
        for (const i of Array.isArray(r.devolucaoItens) ? r.devolucaoItens : []) {
            const n = Number(i.numeroItem);
            mapa.set(n, round4((mapa.get(n) || 0) + Number(i.quantidade || 0)));
        }
    }
    return mapa;
}

const ehInterestadual = (origem) => String(origem?.emitente?.uf || EMITENTE.uf_emitente).toUpperCase() !== EMITENTE.uf_emitente;

function opcoesCfop(origem) {
    const p = ehInterestadual(origem) ? '6' : '5';
    return {
        padrao: `${p}201`,
        opcoes: [
            { valor: `${p}201`, rotulo: `${p}201 - Compra para industrialização` },
            { valor: `${p}202`, rotulo: `${p}202 - Compra para comercialização` },
        ],
    };
}

const temSt = (it) => !!it.icms && (it.icms.vBCST > 0 || it.icms.vICMSST > 0);
const temIpi = (it) => !!it.ipi && it.ipi.vIPI > 0;
const temDestaque = (it) => !!it.icms && it.icms.vBC > 0 && it.icms.pICMS > 0 && it.icms.vICMS > 0;

// Avisos do item (não bloqueiam a emissão — são para quem emite conferir).
function avisosDoItem(it) {
    const nome = `"${it.xProd}"`;
    const codigo = it.icms?.csosn ? `CSOSN ${it.icms.csosn}` : it.icms?.cst ? `CST ${it.icms.cst}` : 'sem código de ICMS';
    const avisos = [];
    if (temSt(it)) {
        avisos.push(`${nome} tem ICMS-ST na nota de origem: a ST vai destacada na proporção. O CFOP 5411/6411 pode ser o correto — confirme com a contabilidade (o app não troca sozinho).`);
    } else if (['60', '500'].includes(it.icms?.csosn || it.icms?.cst)) {
        avisos.push(`${nome} veio com ICMS-ST já recolhido antes (${codigo}). O CFOP 5411/6411 pode ser o correto — confirme com a contabilidade.`);
    }
    if (!temDestaque(it)) {
        avisos.push(`${nome} não tem ICMS destacado na nota de origem (${codigo}): sai com CSOSN 900 sem base nem alíquota.`);
    } else if (Math.abs(round2(it.icms.vBC * it.icms.pICMS / 100) - it.icms.vICMS) > 0.01) {
        avisos.push(`${nome}: o ICMS da origem (R$ ${brl(it.icms.vICMS)}) não bate com base x alíquota (diferimento ou benefício). A devolução usa base x alíquota — confirme com a contabilidade.`);
    }
    if (/^[56](91\d|949)$/.test(it.cfop || '')) {
        avisos.push(`${nome} veio com CFOP ${it.cfop} (bonificação/remessa, não é compra comum). Confirme o CFOP da devolução com a contabilidade.`);
    }
    const acessorios = [['desconto', it.vDesc], ['frete', it.vFrete], ['seguro', it.vSeg], ['outras despesas', it.vOutro]].filter(([, v]) => v > 0);
    if (acessorios.length) {
        avisos.push(`${nome} tem ${acessorios.map(([n, v]) => `${n} de R$ ${brl(v)}`).join(', ')} na origem: a devolução sai só com o valor do produto.`);
    }
    if (it.icms?.vFCP > 0) {
        avisos.push(`${nome} tem FCP destacado na origem: o CSOSN 900 não leva FCP próprio — confirme com a contabilidade.`);
    }
    return avisos;
}

/**
 * Monta a nota (função sem efeito colateral: não grava e não chama a Focus).
 * Devolve { cfop, itens, totais, informacoesComplementares, avisos, payload, devolucaoItens }.
 */
function montar({ origem, devolvido, selecionados, cfop, motivo, usarRefItem, cfg, agora }) {
    if (!Array.isArray(selecionados) || !selecionados.length) throw new ErroDevolucao(400, 'Informe a quantidade a devolver de pelo menos um item.');

    const cfops = opcoesCfop(origem);
    const cfopEscolhido = String(cfop || cfops.padrao);
    if (!cfops.opcoes.some((o) => o.valor === cfopEscolhido)) {
        throw new ErroDevolucao(400, `CFOP ${cfopEscolhido} não vale para este fornecedor. Use ${cfops.opcoes.map((o) => o.valor).join(' ou ')}.`);
    }

    const porNumero = new Map(origem.itens.map((i) => [i.numeroItem, i]));
    const vistos = new Set();
    const escolhidos = selecionados.map((s) => {
        const numeroItem = Number(s?.numeroItem);
        const it = porNumero.get(numeroItem);
        if (!it) throw new ErroDevolucao(400, `O item ${s?.numeroItem} não existe na nota de origem.`);
        if (vistos.has(numeroItem)) throw new ErroDevolucao(400, `O item ${numeroItem} foi informado mais de uma vez.`);
        vistos.add(numeroItem);
        const q = Number(s.quantidade);
        if (!Number.isFinite(q) || q <= 0) throw new ErroDevolucao(400, `Quantidade inválida em "${it.xProd}": informe um número maior que zero.`);
        if (Math.abs(q - round4(q)) > 1e-9) throw new ErroDevolucao(400, `Quantidade de "${it.xProd}" aceita no máximo 4 casas decimais.`);
        const jaFoi = devolvido.get(numeroItem) || 0;
        const saldo = round4(it.qCom - jaFoi);
        if (q > saldo + 1e-9) {
            throw new ErroDevolucao(400, `"${it.xProd}": dá para devolver no máximo ${qtdBR(Math.max(saldo, 0))} ${it.uCom} (a nota tem ${qtdBR(it.qCom)}${jaFoi ? ` e ${qtdBR(jaFoi)} já foram devolvidas` : ''}).`);
        }
        return { it, q: round4(q) };
    }).sort((a, b) => a.it.numeroItem - b.it.numeroItem);

    const chaveOrigem = origem.chave;
    const avisos = [];
    const itens = [];
    const items = [];
    const soma = { valorProdutos: 0, baseIcms: 0, valorIcms: 0, baseIcmsSt: 0, valorIcmsSt: 0, valorFcpSt: 0, valorIpiDevolvido: 0 };

    escolhidos.forEach(({ it, q }, idx) => {
        const fracao = q / it.qCom;
        const prop = (v) => round2(v * q / it.qCom);
        let valorBruto = round2(q * it.vUnCom);
        const qTrib = round4(it.qTrib * q / it.qCom);
        let vUnTrib = it.vUnTrib;
        // A SEFAZ confere qTrib x vUnTrib contra o valor do item (tolerância de centavo).
        if (Math.abs(qTrib * vUnTrib - valorBruto) > 0.01) vUnTrib = Number((valorBruto / qTrib).toFixed(10));

        const item = {
            numero_item: idx + 1,
            codigo_produto: it.cProd,
            descricao: it.xProd,
            // Referência da nota de origem NO ITEM (NT 2025.002) — ou no cabeçalho, nunca os dois.
            ...(usarRefItem ? { chave_acesso_dfe_referenciado: chaveOrigem, numero_item_dfe_referenciado: String(it.numeroItem) } : {}),
            cfop: cfopEscolhido,
            codigo_ncm: it.ncm,
            ...(it.cest ? { cest: it.cest } : {}),
            unidade_comercial: it.uCom,
            unidade_tributavel: it.uTrib,
            quantidade_comercial: q,
            quantidade_tributavel: qTrib,
            valor_unitario_comercial: it.vUnCom,
            valor_unitario_tributavel: vUnTrib,
            valor_bruto: valorBruto,
            inclui_no_total: 1,
            icms_origem: Number(it.icms?.orig ?? 0),
            icms_situacao_tributaria: '900',
            pis_situacao_tributaria: '99',
            cofins_situacao_tributaria: '99',
        };

        const linha = {
            numeroItem: it.numeroItem, codigo: it.cProd, descricao: it.xProd, unidade: it.uCom, quantidade: q,
            valorUnitario: it.vUnCom, valorProdutos: valorBruto, unidadeTributavel: it.uTrib, quantidadeTributavel: qTrib,
            csosn: '900', baseIcms: 0, aliquotaIcms: 0, valorIcms: 0, baseIcmsSt: 0, valorIcmsSt: 0, valorIpiDevolvido: 0,
        };

        // ICMS próprio: só destaca o que a origem destacou (nunca inventar base/alíquota).
        if (temDestaque(it)) {
            const base = prop(it.icms.vBC);
            const valor = round2(base * it.icms.pICMS / 100);
            item.icms_modalidade_base_calculo = Number(it.icms.modBC ?? 3);
            item.icms_base_calculo = base;
            if (it.icms.pRedBC != null && it.icms.pRedBC > 0) item.icms_reducao_base_calculo = it.icms.pRedBC;
            item.icms_aliquota = it.icms.pICMS;
            item.icms_valor = valor;
            linha.baseIcms = base;
            linha.aliquotaIcms = it.icms.pICMS;
            linha.valorIcms = valor;
        }

        if (temSt(it)) {
            const baseSt = prop(it.icms.vBCST);
            const valorSt = prop(it.icms.vICMSST);
            item.icms_modalidade_base_calculo_st = Number(it.icms.modBCST ?? 4);
            if (it.icms.pMVAST != null) item.icms_margem_valor_adicionado_st = it.icms.pMVAST;
            if (it.icms.pRedBCST != null && it.icms.pRedBCST > 0) item.icms_reducao_base_calculo_st = it.icms.pRedBCST;
            item.icms_base_calculo_st = baseSt;
            item.icms_aliquota_st = it.icms.pICMSST;
            item.icms_valor_st = valorSt;
            if (it.icms.vFCPST > 0) {
                item.fcp_base_calculo_st = prop(it.icms.vBCFCPST);
                item.fcp_percentual_st = it.icms.pFCPST;
                item.fcp_valor_st = prop(it.icms.vFCPST);
                soma.valorFcpSt = round2(soma.valorFcpSt + item.fcp_valor_st);
            }
            linha.baseIcmsSt = baseSt;
            linha.valorIcmsSt = valorSt;
        }

        // IPI: só quando a origem tem VALOR (CST sozinho gera IPITrib inválido).
        if (temIpi(it)) {
            const valorIpi = prop(it.ipi.vIPI);
            item.percentual_devolvido = Math.min(100, Math.max(0.01, round2(fracao * 100)));
            item.valor_ipi_devolvido = valorIpi;
            linha.valorIpiDevolvido = valorIpi;
        }

        for (const k of ['valorProdutos', 'baseIcms', 'valorIcms', 'baseIcmsSt', 'valorIcmsSt', 'valorIpiDevolvido']) {
            soma[k] = round2(soma[k] + linha[k]);
        }
        itens.push(linha);
        items.push(item);
        avisos.push(...avisosDoItem(it));
        if (it.uTrib.toUpperCase() !== it.uCom.toUpperCase()) {
            avisos.push(`"${it.xProd}": a unidade tributável da origem é ${it.uTrib}. ${qtdBR(q)} ${it.uCom} = ${qtdBR(qTrib)} ${it.uTrib} (proporcional).`);
        }
    });

    const valorNota = round2(soma.valorProdutos + soma.valorIcmsSt + soma.valorFcpSt + soma.valorIpiDevolvido);
    if (soma.valorFcpSt > 0) avisos.push(`O total da nota inclui R$ ${brl(soma.valorFcpSt)} de FCP-ST.`);

    const data = String(origem.dataEmissao || '').slice(0, 10).split('-').reverse().join('/');
    const motivoLinha = emissao.obsEmUmaLinha(motivo);
    // Uma informação por linha; textos legais separados embaixo (utils/infoComplementarNfe.js).
    const proprias = [
        `DEVOLUCAO DE COMPRA REFERENTE A NF-e N ${origem.serie || 1}-${origem.numero || ''} DE ${data} CHAVE ${chaveOrigem}`,
        motivoLinha ? `MOTIVO: ${motivoLinha}` : null,
        soma.valorIcms > 0 ? 'ICMS DESTACADO CONFORME NF-e DE ORIGEM' : null,
    ].filter(Boolean);
    // nunca a frase do crédito do CSOSN 101, mesmo que alguém a tenha posto nos textos legais
    const legais = cfg.textosLegais.filter((t) => !/APROVEITAMENTO DO CR[EÉ]DITO/i.test(t));
    const linhas = [...proprias, ...legais];

    const forn = origem.emitente;
    const ie = String(forn.ie || '').replace(/\D/g, '');
    const indicadorIe = ie ? 1 : (forn.cnpj ? 2 : 9);
    // `agora` vem do chamador: é a MESMA data que decidiu o regime (e que vai em data_emissao)
    const payload = {
        natureza_operacao: 'Devolucao de compra',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 1, // SAÍDA
        finalidade_emissao: 4, // devolução
        local_destino: ehInterestadual(origem) ? 2 : 1,
        consumidor_final: indicadorIe === 9 ? 1 : 0, // não contribuinte (CPF sem IE) exige consumidor final
        presenca_comprador: 9, // igual à nota de origem da Seara
        indicador_intermediario: 0, // exigido com presença 9
        ...EMITENTE,
        nome_destinatario: forn.nome,
        ...(forn.cnpj ? { cnpj_destinatario: forn.cnpj } : { cpf_destinatario: forn.cpf }),
        indicador_inscricao_estadual_destinatario: indicadorIe,
        ...(ie ? { inscricao_estadual_destinatario: ie } : {}),
        logradouro_destinatario: forn.logradouro,
        numero_destinatario: forn.numero,
        ...(forn.complemento ? { complemento_destinatario: forn.complemento } : {}),
        bairro_destinatario: forn.bairro,
        municipio_destinatario: forn.municipio,
        uf_destinatario: forn.uf,
        cep_destinatario: forn.cep,
        pais_destinatario: 'Brasil',
        modalidade_frete: 9,
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        ...(soma.valorIpiDevolvido > 0 ? { valor_ipi_devolvido: soma.valorIpiDevolvido } : {}),
        valor_produtos: soma.valorProdutos,
        valor_total: valorNota,
        formas_pagamento: [{ forma_pagamento: '90', valor_pagamento: 0 }],
        ...(usarRefItem ? {} : { notas_referenciadas: [{ chave_nfe: chaveOrigem }] }),
        informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias, legais }),
        items,
    };

    const { valorFcpSt, ...totais } = soma;
    return {
        cfop: cfopEscolhido,
        itens,
        totais: { ...totais, valorNota },
        informacoesComplementares: linhas,
        avisos,
        payload,
        devolucaoItens: escolhidos.map(({ it, q }) => ({ numeroItem: it.numeroItem, quantidade: q })),
    };
}

function formatarDevolucao(reg, nomePorId = new Map()) {
    const p = reg.payloadEnviado || {};
    return {
        id: reg.id,
        status: reg.status,
        ambiente: reg.ambiente,
        numero: reg.numero ?? null,
        serie: reg.serie ?? null,
        chave: reg.chave || null,
        mensagemSefaz: reg.mensagemSefaz || null,
        motivo: reg.motivo || null,
        cfop: p.items?.[0]?.cfop || null,
        valorTotal: p.valor_total ?? null,
        itens: Array.isArray(reg.devolucaoItens) ? reg.devolucaoItens : [],
        criadoEm: reg.criadoEm,
        criadoPorNome: (reg.criadoPorId && nomePorId.get(reg.criadoPorId)) || null,
    };
}

async function nomesDe(registros) {
    const ids = [...new Set(registros.map((r) => r.criadoPorId).filter(Boolean))];
    if (!ids.length) return new Map();
    const vendedores = await prisma.vendedor.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true } });
    return new Map(vendedores.map((v) => [v.id, v.nome]));
}

const responder = async (reg) => formatarDevolucao(reg, await nomesDe([reg]));

/** GET — dados da nota de origem, itens com saldo e devoluções já emitidas. */
async function consultar(notaEntradaId) {
    const { nota, registros, origem, motivoBloqueio } = await carregar(notaEntradaId);
    const ambiente = focusNfe.ambiente();
    const devolvido = devolvidoPorItem(registros, ambiente);
    const itens = (origem?.itens || []).map((it) => {
        const quantidadeDevolvida = devolvido.get(it.numeroItem) || 0;
        return {
            numeroItem: it.numeroItem,
            codigo: it.cProd,
            descricao: it.xProd,
            unidade: it.uCom,
            quantidade: it.qCom,
            quantidadeDevolvida,
            saldo: Math.max(0, round4(it.qCom - quantidadeDevolvida)),
            valorUnitario: it.vUnCom,
            valorTotal: it.vProd,
            cfopOrigem: it.cfop,
            icms: {
                origem: it.icms?.orig ?? null,
                cst: it.icms?.cst ?? null,
                csosn: it.icms?.csosn ?? null,
                base: it.icms?.vBC ?? 0,
                aliquota: it.icms?.pICMS ?? 0,
                valor: it.icms?.vICMS ?? 0,
            },
            temSt: temSt(it),
            temIpi: temIpi(it),
        };
    });
    const tudoDevolvido = itens.length > 0 && itens.every((i) => i.saldo <= 0);
    const bloqueio = motivoBloqueio || (tudoDevolvido ? 'Todos os itens desta nota já foram devolvidos (ou estão em processamento).' : null);
    const nomes = await nomesDe(registros);
    const forn = origem?.emitente;
    return {
        ambiente,
        elegivel: !bloqueio,
        motivoBloqueio: bloqueio,
        emAndamento: registros.some((r) => r.ambiente === ambiente && r.status === 'PROCESSANDO'),
        nota: {
            id: nota.id,
            numero: nota.numero,
            serie: nota.serie,
            emissao: nota.emissao,
            chave: nota.chave,
            fornecedor: {
                nome: forn?.nome || nota.fornecedorNome,
                documento: forn?.cnpj || forn?.cpf || nota.fornecedorCnpj,
                ie: forn?.ie || null,
                municipio: forn?.municipio || null,
                uf: forn?.uf || null,
            },
        },
        cfop: opcoesCfop(origem),
        itens,
        avisos: bloqueio ? [] : (origem?.itens || []).flatMap(avisosDoItem),
        devolucoes: registros.map((r) => formatarDevolucao(r, nomes)),
    };
}

/**
 * Trava do regime: decide pela data de emissão de HOJE em Brasília (a mesma que vai em data_emissao).
 * Só o Simples tem regra aprovada; regime normal recusa (4xx) antes de montar, gravar ou chamar a Focus.
 * `forcar` ('normal'|'simples') só é honrado em homologação (resolverRegimeNota/regimeParaData cuidam disso).
 * Devolve `agora` para o chamador usar na montagem do payload.
 */
async function exigirRegimeSimples(forcar = null) {
    const agora = emissao.agoraBrasilia();
    const rg = await emissao.resolverRegimeNota(agora, { forcar });
    if (rg.regime !== 'simples') throw new ErroDevolucao(422, MSG_REGIME_NORMAL);
    return agora;
}

/** Prévia: calcula valores e o payload. Não grava e não chama a Focus. */
async function montarPrevia(notaEntradaId, dados = {}, opts = {}) {
    const agora = await exigirRegimeSimples(opts.regimeForcado);
    const { registros, origem, motivoBloqueio } = await carregar(notaEntradaId);
    if (motivoBloqueio) throw new ErroDevolucao(400, motivoBloqueio);
    const ambiente = focusNfe.ambiente();
    const m = montar({
        origem,
        devolvido: devolvidoPorItem(registros, ambiente),
        selecionados: dados.itens,
        cfop: dados.cfop,
        motivo: dados.motivo,
        usarRefItem: REF_POR_ITEM, // sempre false nesta devolução (ver nota acima)
        cfg: await emissao.getConfig(),
        agora,
    });
    const { devolucaoItens, ...resposta } = m;
    return { ambiente, ...resposta };
}

const mensagemFocus = (data) => data?.mensagem
    || data?.erros?.map?.((e) => e.mensagem).join('; ')
    || data?.erro_html
    || JSON.stringify(data || {}).slice(0, 300);

const atualizar = (id, data) => prisma.notaFiscalApp.update({ where: { id }, data });

// `nfdf-<h|p>-<notaEntradaId>-<sequencia>`
const sequenciaDaRef = (ref) => Number(String(ref).split('-').pop()) || 0;

const ultimoEnvio = (registros, ambiente) => registros
    .filter((r) => r.ambiente === ambiente)
    .sort((a, b) => sequenciaDaRef(b.ref) - sequenciaDaRef(a.ref))[0];

/**
 * Antes de reaproveitar a ref de um registro em ERRO (e trocar as quantidades dele), confere o que a
 * Focus tem nela. Só deixa seguir se não houver nada (404) ou só uma rejeição (erro_autorizacao).
 * Se houver nota, grava o retorno dela SEM mexer nos dados do envio anterior (nem em `criadoEm`).
 */
async function conferirEnvioAnterior({ id, ref }) {
    let resposta;
    let falha = null;
    try {
        resposta = await focusNfe.consultar(ref);
    } catch (e) {
        falha = e.message;
    }
    if (!falha) {
        const { httpStatus, data } = resposta;
        if (httpStatus === 404) return;
        if (httpStatus >= 400) falha = mensagemFocus(data);
        else if (!emissao.MAPA_STATUS[data?.status]) falha = `status não reconhecido: ${data?.status}`;
        else if (data.status === 'erro_autorizacao') return;
    }
    if (falha) {
        console.error(`[NFDevFornecedor] falha ao conferir ${ref} antes do reenvio:`, falha);
        // 409 (não 400): a tela mostra "Este envio não foi feito" em vez de "A nota não foi emitida".
        throw new ErroDevolucao(409, `Não foi possível conferir na Focus o envio anterior desta devolução (${falha}). Nada foi emitido: tente de novo em instantes.`);
    }
    await prisma.notaFiscalApp.updateMany({
        where: { id, status: 'ERRO' },
        data: { ...emissao.aplicarRetornoFocus(resposta.data), mensagemSefaz: resposta.data.mensagem_sefaz || null },
    });
    throw new ErroDevolucao(409, 'A Focus já tem a nota do envio anterior desta devolução, com as quantidades daquele envio. Nada novo foi emitido: confira a lista de devoluções desta nota.');
}

async function reservarRegistro({ ultimo, ambiente, notaEntradaId, dados }) {
    // Último envio deu ERRO: reaproveita a mesma ref (a Focus aceita reenvio depois de rejeição).
    if (ultimo?.status === 'ERRO') {
        const tomado = await prisma.notaFiscalApp.updateMany({
            where: { id: ultimo.id, status: 'ERRO' },
            data: {
                ...dados, status: 'PROCESSANDO', mensagemSefaz: null, criadoEm: new Date(),
                numero: null, serie: null, chave: null, caminhoXml: null, caminhoDanfe: null,
            },
        });
        if (tomado.count !== 1) throw new ErroDevolucao(409, 'Esta devolução já está sendo enviada. Aguarde e atualize a tela.');
        return { id: ultimo.id, ref: ultimo.ref };
    }

    const ref = `nfdf-${ambiente === 'producao' ? 'p' : 'h'}-${notaEntradaId}-${sequenciaDaRef(ultimo?.ref || '-0') + 1}`;
    try {
        const criado = await prisma.notaFiscalApp.create({
            data: { ...dados, ref, ambiente, tipo: TIPO, notaEntradaId, status: 'PROCESSANDO' },
        });
        return { id: criado.id, ref };
    } catch (e) {
        if (e.code === 'P2002') throw new ErroDevolucao(409, 'Esta devolução já está sendo enviada. Aguarde e atualize a tela.');
        throw e;
    }
}

/** Emite a NF-e de devolução a fornecedor. */
async function emitir(notaEntradaId, dados = {}, usuario = null, opts = {}) {
    assertNaoAgente('NFE'); // agente de IA nunca emite NF-e (utils/agenteContexto.js)
    const motivo = emissao.obsEmUmaLinha(typeof dados.motivo === 'string' ? dados.motivo : '');
    if (motivo.length < 3 || motivo.length > 200) throw new ErroDevolucao(400, 'Informe o motivo da devolução (de 3 a 200 caracteres).');

    const ambiente = focusNfe.ambiente();
    if (dados.ambienteEsperado !== ambiente) {
        throw new ErroDevolucao(409, `O servidor emite em ${ambiente === 'producao' ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO'} e a tela esperava outro ambiente. Atualize a tela e confira antes de emitir.`);
    }

    const agora = await exigirRegimeSimples(opts.regimeForcado); // antes de gravar qualquer coisa ou falar com a Focus

    const { nota, registros, origem, motivoBloqueio } = await carregar(notaEntradaId);
    if (motivoBloqueio) throw new ErroDevolucao(400, motivoBloqueio);
    if (registros.some((r) => r.ambiente === ambiente && r.status === 'PROCESSANDO')) {
        throw new ErroDevolucao(409, 'Já há uma devolução desta nota em processamento. Clique em "Consultar" e aguarde o resultado antes de emitir outra.');
    }

    const m = montar({
        origem,
        devolvido: devolvidoPorItem(registros, ambiente),
        selecionados: dados.itens,
        cfop: dados.cfop,
        motivo,
        usarRefItem: REF_POR_ITEM, // sempre false nesta devolução (ver nota acima)
        cfg: await emissao.getConfig(),
        agora,
    });

    // Sem token nada sai: recusa antes de gravar. Depois disto, erro no envio é sempre "sem resposta".
    try {
        focusNfe.exigirToken();
    } catch (e) {
        throw new ErroDevolucao(400, `Não foi possível enviar a nota: ${e.message}`);
    }

    const ultimo = ultimoEnvio(registros, ambiente);
    if (ultimo?.status === 'ERRO') await conferirEnvioAnterior(ultimo);

    const { id, ref } = await reservarRegistro({
        ultimo, ambiente, notaEntradaId: nota.id,
        dados: { motivo, criadoPorId: usuario?.id || null, devolucaoItens: m.devolucaoItens, payloadEnviado: m.payload },
    });

    // Status explícito: um "Consultar" concorrente pode ter marcado ERRO no meio do envio.
    const semResposta = { status: 'PROCESSANDO', mensagemSefaz: MSG_SEM_RESPOSTA };
    let resposta;
    try {
        resposta = await focusNfe.emitir(ref, m.payload);
    } catch (e) {
        // Qualquer exceção aqui (tempo esgotado, conexão que cai lendo a resposta...) pode ter
        // acontecido DEPOIS de a Focus receber: fica PROCESSANDO até "Consultar" esclarecer.
        console.error(`[NFDevFornecedor] falha ao enviar ${ref}:`, e.message);
        return responder(await atualizar(id, semResposta));
    }

    const { httpStatus, data } = resposta;
    // 5xx: a Focus pode ter recebido — tratar como "sem resposta", nunca liberar reenvio direto.
    if (httpStatus >= 500) return responder(await atualizar(id, semResposta));
    if (httpStatus >= 400) {
        const msg = mensagemFocus(data);
        await atualizar(id, { status: 'ERRO', mensagemSefaz: `Validação Focus: ${msg}`.slice(0, 900) });
        throw new ErroDevolucao(400, `Nota de devolução recusada na validação: ${msg}`);
    }
    return responder(await atualizar(id, emissao.aplicarRetornoFocus(data)));
}

async function acharRegistro(notaEntradaId, notaId) {
    const reg = await prisma.notaFiscalApp.findUnique({ where: { id: notaId } });
    if (!reg || reg.tipo !== TIPO || reg.notaEntradaId !== notaEntradaId) {
        throw new ErroDevolucao(404, 'Devolução não encontrada para esta nota.');
    }
    if (reg.ambiente !== focusNfe.ambiente()) {
        throw new ErroDevolucao(409, `Esta devolução foi emitida em ${reg.ambiente} e o servidor está em ${focusNfe.ambiente()}.`);
    }
    return reg;
}

/** Consulta o status na Focus e atualiza o registro. */
async function consultarNota(notaEntradaId, notaId) {
    const reg = await acharRegistro(notaEntradaId, notaId);
    let resposta;
    try {
        resposta = await focusNfe.consultar(reg.ref);
    } catch (e) {
        throw new ErroDevolucao(400, `Não foi possível falar com a Focus agora: ${e.message}`);
    }
    const { httpStatus, data } = resposta;
    if (httpStatus === 404) {
        const parada = Date.now() - new Date(reg.atualizadoEm).getTime() > MINUTOS_PARA_DESISTIR * 60 * 1000;
        if (reg.status !== 'PROCESSANDO' || !parada) return responder(reg);
        return responder(await atualizar(reg.id, {
            status: 'ERRO',
            mensagemSefaz: 'A Focus não recebeu esta nota (o envio não chegou). Pode emitir de novo.',
        }));
    }
    if (httpStatus >= 400) throw new ErroDevolucao(400, `A Focus não respondeu à consulta: ${mensagemFocus(data)}`);
    if (!emissao.MAPA_STATUS[data?.status]) return responder(reg); // status desconhecido não rebaixa a nota
    return responder(await atualizar(reg.id, emissao.aplicarRetornoFocus(data)));
}

/** Cancela na Focus/SEFAZ (prazo legal ~24h). Só muda o registro se o cancelamento for aceito. */
async function cancelar(notaEntradaId, notaId, justificativa) {
    assertNaoAgente('NFE');
    const texto = String(justificativa || '').trim();
    if (texto.length < 15 || texto.length > 255) throw new ErroDevolucao(400, 'A justificativa do cancelamento precisa ter de 15 a 255 caracteres.');
    const reg = await acharRegistro(notaEntradaId, notaId);
    if (reg.status !== 'AUTORIZADO') throw new ErroDevolucao(409, 'Só é possível cancelar uma nota autorizada.');

    let resposta;
    try {
        resposta = await focusNfe.cancelar(reg.ref, texto);
    } catch (e) {
        throw new ErroDevolucao(400, `Sem resposta da Focus (${e.message}). Clique em "Consultar" para saber se a nota foi cancelada.`);
    }
    const { data } = resposta;
    if (data?.status !== 'cancelado') {
        throw new ErroDevolucao(400, `Cancelamento não aceito: ${data?.mensagem_sefaz || mensagemFocus(data)}`);
    }
    return responder(await atualizar(reg.id, { status: 'CANCELADO', mensagemSefaz: data.mensagem_sefaz || null }));
}

module.exports = { TIPO, MSG_REGIME_NORMAL, ErroDevolucao, consultar, montarPrevia, emitir, consultarNota, cancelar };
