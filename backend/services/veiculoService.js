const prisma = require('../config/database');
const { tipoValido, TIPOS_VEICULO } = require('../config/checklistVeiculoAngulos');

// Normalização de campos opcionais numéricos/data: '' / null → null; inválido → erro em português (400)
const _vazio = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
function normDecimal(v, rotulo) {
    if (_vazio(v)) return null;
    const n = Number(typeof v === 'string' ? v.replace(',', '.') : v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${rotulo} inválido(a). Informe um número.`);
    return n;
}
function normInt(v, rotulo) {
    if (_vazio(v)) return null;
    const n = parseInt(v, 10);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${rotulo} inválido(a). Informe um número inteiro.`);
    return n;
}
function normData(v, rotulo) {
    if (_vazio(v)) return null;
    const d = new Date(v);
    if (isNaN(d.getTime())) throw new Error(`${rotulo} inválida. Informe uma data válida.`);
    return d;
}

function validarTipo(tipo) {
    if (tipo !== undefined && tipo !== null && !tipoValido(tipo)) {
        throw new Error(`Tipo de veículo inválido. Use: ${TIPOS_VEICULO.join(', ')}.`);
    }
}

// Campos de contexto da IA do checklist (Dia 2). undefined = não mexer.
const TIPOS_VARETA = ['PLASTICO_QUADRICULADA', 'METAL_MARCAS'];
function normCampoIa(dados) {
    const out = {};
    if (dados.tipoVareta !== undefined) {
        const v = _vazio(dados.tipoVareta) ? null : String(dados.tipoVareta).trim();
        if (v !== null && !TIPOS_VARETA.includes(v)) {
            const e = new Error(`Tipo de vareta inválido. Use: ${TIPOS_VARETA.join(', ')}.`);
            e.codigo = 'TIPO_VARETA_INVALIDO';
            throw e;
        }
        out.tipoVareta = v;
    }
    if (dados.reservatorioOpaco !== undefined) {
        const v = dados.reservatorioOpaco;
        if (v === true || v === 'true') out.reservatorioOpaco = true;
        else if (v === false || v === 'false') out.reservatorioOpaco = false;
        else throw new Error('Reservatório opaco precisa ser verdadeiro ou falso.');
    }
    for (const [campo, rotulo] of [['normalDentro', 'O campo "o que é normal ter dentro"'], ['avariasConhecidas', 'O campo "avarias conhecidas"']]) {
        if (dados[campo] === undefined) continue;
        const t = dados[campo] === null ? '' : String(dados[campo]).trim();
        if (t.length > 500) {
            const e = new Error(`${rotulo} passa de 500 caracteres.`);
            e.codigo = 'TEXTO_LONGO';
            throw e;
        }
        out[campo] = t || null;
    }
    return out;
}

const veiculoService = {
    listar: async () => {
        return await prisma.veiculo.findMany({
            orderBy: { placa: 'asc' }
        });
    },

    listarAtivos: async () => {
        return await prisma.veiculo.findMany({
            where: { ativo: true },
            orderBy: { placa: 'asc' }
        });
    },

    obterPorId: async (id) => {
        const veiculo = await prisma.veiculo.findUnique({
            where: { id },
            include: {
                diarios: {
                    include: {
                        vendedor: { select: { nome: true } }
                    },
                    orderBy: { dataReferencia: 'desc' },
                    take: 20
                }
            }
        });
        if (!veiculo) throw new Error('Veículo não encontrado');
        return veiculo;
    },

    // Retorna o último KM final registrado nos diários para pré-preenchimento do KM inicial
    ultimoKmFinal: async (veiculoId) => {
        const ultimo = await prisma.diarioVendedor.findFirst({
            where: { veiculoId, kmFinal: { not: null } },
            orderBy: { dataReferencia: 'desc' },
            select: { kmFinal: true, dataReferencia: true }
        });
        return ultimo || null;
    },

    /**
     * Piso de KM do veículo (regra do dono: "o KM não pode ser menor que o de quem usou por último").
     * Fonte: SOMENTE diários (kmFinal e kmInicial) — é o único dado que o escritório consegue corrigir na ficha do veículo.
     * Checklist (KM digitado) e leitura da IA NÃO entram, para um erro ali nunca travar o carro.
     * opcoes: { ateData: 'YYYY-MM-DD' (só diários até esse dia),
     *           excluirDiarioId, antesDe: Date (só diários que começaram ANTES desse instante — troca de motorista no mesmo dia) }.
     * Devolve { km, fonte, dataReferencia } ou null quando o carro não tem histórico.
     */
    ultimoKmConhecido: async (veiculoId, opcoes = {}) => {
        if (!veiculoId) return null;
        const filtro = {
            veiculoId,
            ...(opcoes.ateData ? { dataReferencia: { lte: opcoes.ateData } } : {}),
            ...(opcoes.excluirDiarioId ? { id: { not: String(opcoes.excluirDiarioId) } } : {}),
            ...(opcoes.antesDe ? { inicioHora: { lt: opcoes.antesDe } } : {}),
        };
        const ordem = [{ dataReferencia: 'desc' }, { inicioHora: 'desc' }];
        const [dFinal, dInicial] = await Promise.all([
            prisma.diarioVendedor.findFirst({ where: { ...filtro, kmFinal: { not: null } }, orderBy: ordem, select: { kmFinal: true, dataReferencia: true } }),
            prisma.diarioVendedor.findFirst({ where: { ...filtro, kmInicial: { not: null } }, orderBy: ordem, select: { kmInicial: true, dataReferencia: true } }),
        ]);
        const cands = [];
        if (dFinal?.kmFinal != null) cands.push({ km: dFinal.kmFinal, fonte: 'diario_km_final', dataReferencia: dFinal.dataReferencia });
        if (dInicial?.kmInicial != null) cands.push({ km: dInicial.kmInicial, fonte: 'diario_km_inicial', dataReferencia: dInicial.dataReferencia });
        if (!cands.length) return null;
        return cands.reduce((a, b) => (b.km > a.km ? b : a));
    },

    // KM abaixo do piso? Exceção: hodômetro que virou (piso >= 900 mil e KM < 20% dele) não conta como menor.
    kmAbaixoDoPiso: (km, piso) => {
        if (!Number.isInteger(km) || !Number.isInteger(piso) || piso <= 0) return false;
        if (piso >= 900000 && km < piso * 0.2) return false;
        return km < piso;
    },

    // Retorna o KM do abastecimento mais recente para validação ao registrar novo
    ultimoKmAbastecimento: async (veiculoId) => {
        const resultado = await prisma.despesa.findFirst({
            where: {
                veiculoId,
                categoria: 'COMBUSTIVEL',
                kmNoAbastecimento: { not: null }
            },
            orderBy: [{ dataReferencia: 'desc' }, { id: 'desc' }],
            select: { kmNoAbastecimento: true, dataReferencia: true, litros: true }
        });
        return resultado || null;
    },

    // Ficha completa do veículo com médias calculadas
    obterFicha: async (id) => {
        const veiculo = await prisma.veiculo.findUnique({
            where: { id },
            include: {
                diarios: {
                    include: {
                        vendedor: { select: { id: true, nome: true } }
                    },
                    orderBy: { dataReferencia: 'desc' },
                    take: 100
                },
                alertasManutencao: {
                    orderBy: { createdAt: 'desc' }
                },
                despesas: {
                    where: { categoria: 'COMBUSTIVEL' },
                    orderBy: { kmNoAbastecimento: 'desc' },
                    take: 100
                }
            }
        });

        if (!veiculo) throw new Error('Veículo não encontrado');

        // Calcular KM médio por dia (apenas diários com KM inicial e final)
        const diariosComKm = veiculo.diarios.filter(d => d.kmInicial && d.kmFinal);
        const kmMedioPorDia = diariosComKm.length > 0
            ? Math.round(diariosComKm.reduce((sum, d) => sum + (d.kmFinal - d.kmInicial), 0) / diariosComKm.length)
            : null;

        // Calcular consumo médio real (km/L) — últimos 30 registros com KM e litros válidos
        // Método: km percorrido no período (último KM - primeiro KM) / total de litros abastecidos
        // Isso é mais preciso que somar médias parciais de cada par de abastecimentos
        const combsComKm = veiculo.despesas
            .filter(d => d.litros && Number(d.litros) > 0 && d.kmNoAbastecimento && Number(d.kmNoAbastecimento) > 0)
            .map(d => ({ litros: Number(d.litros), km: Number(d.kmNoAbastecimento) }))
            .sort((a, b) => a.km - b.km) // ordena por km crescente
            .slice(-30); // últimos 30 registros

        let consumoMedioReal = null;

        if (combsComKm.length >= 2) {
            const kmPercorrido = combsComKm[combsComKm.length - 1].km - combsComKm[0].km;
            // Soma litros do 2º ao último (o primeiro abastecimento "começa" o período, não conta os litros)
            const totalLitros = combsComKm.slice(1).reduce((s, d) => s + d.litros, 0);
            if (kmPercorrido > 0 && totalLitros > 0) {
                consumoMedioReal = parseFloat((kmPercorrido / totalLitros).toFixed(2));
            }
        }

        // KM atual estimado (último kmFinal registrado)
        const kmAtual = diariosComKm.length > 0 ? diariosComKm[0].kmFinal : null;

        return {
            ...veiculo,
            // IMPORTANTE: retorna veiculo.despesas original (com todos os campos: valor, categoria, kmNoAbastecimento, etc)
            // Não sobrescreve! O spread ...veiculo já inclui despesas; apenas stats são adicionados
            stats: {
                kmAtual,
                kmMedioPorDia,
                consumoMedioReal,
                precoMedioLitro: (() => {
                    const validos = combsComKm.filter(d => d.litros >= 5);
                    // usa despesas originais p/ ter o valor
                    const despesasValidas = veiculo.despesas
                        .filter(d => d.litros && Number(d.litros) >= 5 && d.valor && Number(d.valor) > 0)
                        .slice(0, 20);
                    if (despesasValidas.length === 0) return null;
                    const totalV = despesasValidas.reduce((s, d) => s + Number(d.valor), 0);
                    const totalL = despesasValidas.reduce((s, d) => s + Number(d.litros), 0);
                    return parseFloat((totalV / totalL).toFixed(3));
                })(),
                totalDiarios: veiculo.diarios.length,
                totalAbastecimentos: veiculo.despesas.filter(d => d.litros && Number(d.litros) > 0).length,
                alertasPendentes: veiculo.alertasManutencao.filter(a => !a.concluido).length,
                seguroVencendoEm30Dias: veiculo.seguroVencimento
                    ? (new Date(veiculo.seguroVencimento) - new Date()) < 30 * 24 * 60 * 60 * 1000
                    : false
            }
        };
    },

    criar: async (dados) => {
        validarTipo(dados.tipo);
        const extraIa = normCampoIa(dados);
        const existente = await prisma.veiculo.findUnique({ where: { placa: dados.placa } });
        if (existente) throw new Error('Já existe um veículo cadastrado com esta placa.');

        return await prisma.veiculo.create({
            data: {
                placa: dados.placa.toUpperCase(),
                modelo: dados.modelo,
                ativo: dados.ativo !== undefined ? dados.ativo : true,
                documentoUrl: dados.documentoUrl || null,
                seguroVencimento: normData(dados.seguroVencimento, 'Vencimento do seguro'),
                seguroApolice: dados.seguroApolice || null,
                seguroSeguradora: dados.seguroSeguradora || null,
                seguroApoliceUrl: dados.seguroApoliceUrl || null,
                capacidadeTanque: normDecimal(dados.capacidadeTanque, 'Capacidade do tanque'),
                kmMedioSugerido: normInt(dados.kmMedioSugerido, 'KM médio sugerido'),
                tipoCombustivel: dados.tipoCombustivel || null,
                observacoes: dados.observacoes || null,
                tipo: dados.tipo || 'CARGA',
                ...extraIa
            }
        });
    },

    atualizar: async (id, dados) => {
        validarTipo(dados.tipo);
        const extraIa = normCampoIa(dados);
        if (dados.placa) {
            const existente = await prisma.veiculo.findFirst({
                where: { placa: dados.placa, id: { not: id } }
            });
            if (existente) throw new Error('Já existe outro veículo cadastrado com esta placa.');
        }

        return await prisma.veiculo.update({
            where: { id },
            data: {
                placa: dados.placa ? dados.placa.toUpperCase() : undefined,
                modelo: dados.modelo,
                ativo: dados.ativo,
                documentoUrl: dados.documentoUrl !== undefined ? dados.documentoUrl : undefined,
                seguroVencimento: dados.seguroVencimento !== undefined
                    ? normData(dados.seguroVencimento, 'Vencimento do seguro')
                    : undefined,
                seguroApolice: dados.seguroApolice !== undefined ? dados.seguroApolice : undefined,
                seguroSeguradora: dados.seguroSeguradora !== undefined ? dados.seguroSeguradora : undefined,
                seguroApoliceUrl: dados.seguroApoliceUrl !== undefined ? dados.seguroApoliceUrl : undefined,
                capacidadeTanque: dados.capacidadeTanque !== undefined ? normDecimal(dados.capacidadeTanque, 'Capacidade do tanque') : undefined,
                kmMedioSugerido: dados.kmMedioSugerido !== undefined
                    ? normInt(dados.kmMedioSugerido, 'KM médio sugerido')
                    : undefined,
                tipoCombustivel: dados.tipoCombustivel !== undefined ? (dados.tipoCombustivel || null) : undefined,
                observacoes: dados.observacoes !== undefined ? dados.observacoes : undefined,
                tipo: dados.tipo ? dados.tipo : undefined,
                ...extraIa
            }
        });
    },

    // Preço médio por litro dos últimos 20 abastecimentos com litros e valor registrados
    precoMedioLitro: async (veiculoId) => {
        const registros = await prisma.despesa.findMany({
            where: {
                veiculoId,
                categoria: 'COMBUSTIVEL',
                litros: { gt: 0 },
                valor: { gt: 0 }
            },
            orderBy: { createdAt: 'desc' },
            take: 20,
            select: { valor: true, litros: true }
        });
        if (registros.length === 0) return null;
        const validos = registros.filter(r => Number(r.litros) >= 5);
        if (validos.length === 0) return null;
        const totalValor = validos.reduce((s, r) => s + Number(r.valor), 0);
        const totalLitros = validos.reduce((s, r) => s + Number(r.litros), 0);
        return parseFloat((totalValor / totalLitros).toFixed(3));
    },

    excluir: async (id) => {
        const temDiarios = await prisma.diarioVendedor.findFirst({ where: { veiculoId: id } });
        if (temDiarios) {
            throw new Error('Não é possível excluir o veículo, pois existem registros de uso atrelados a ele. Apenas inative-o.');
        }

        return await prisma.veiculo.delete({
            where: { id }
        });
    },

    /**
     * Um abastecimento não pode ter mais litros que cabem no tanque (35 mil litros inflavam a média).
     * Devolve a mensagem de erro (400) ou null se estiver ok. Veículo sem capacidade cadastrada não trava.
     */
    async erroAbastecimento(veiculoId, litros, valor) {
        const num = (v) => (_vazio(v) ? NaN : Number(typeof v === 'string' ? v.replace(',', '.') : v));
        if (!(num(litros) > 0)) return 'Informe a quantidade de litros do abastecimento.';
        if (!(num(valor) > 0)) return 'Informe o valor total do abastecimento.';
        return this.erroLitrosAcimaDoTanque(veiculoId, litros);
    },

    async erroLitrosAcimaDoTanque(veiculoId, litros) {
        if (!veiculoId || _vazio(litros)) return null;
        const l = Number(typeof litros === 'string' ? litros.replace(',', '.') : litros);
        if (!Number.isFinite(l)) return null;
        const v = await prisma.veiculo.findUnique({ where: { id: veiculoId }, select: { capacidadeTanque: true, placa: true } });
        const cap = v?.capacidadeTanque != null ? Number(v.capacidadeTanque) : 0;
        if (cap > 0 && l > cap) {
            return `Litros informados (${l} L) é mais do que cabe no tanque deste veículo (${cap} L). Confira o valor.`;
        }
        return null;
    }
};

module.exports = veiculoService;
