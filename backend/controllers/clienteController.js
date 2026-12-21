const crypto = require('crypto');
const prisma = require('../config/database');
const consultaCnpjService = require('../services/consultaCnpjService');
const { normalizarDoc, validarDoc, ehCnpj, ehCpf } = require('../utils/documento');
const nomeCadastroSvc = require('../services/clienteNomeCadastroService'); // "cadastro a corrigir" derivado + chave + trava
const { validarIeCnpjNoCadastro } = require('../utils/cadastroFiscal'); // CNPJ sem IE não entra no cadastro (21/12/2026)
const nomeCadastro = require('../utils/nomeCadastro'); // regra única: CPF = nome+sobrenome; CNPJ = razão+fantasia
const { normalizarCidade, chaveCidade } = require('../utils/cidade');
const { agruparCidades, variantesDasCidades } = require('../utils/clienteCidadeFiltro'); // filtro/menu de cidade por CHAVE (Joinville = joinville = JOINVILLE) // grafia oficial da cidade (Fase 1 — blindagem da escrita)
const enderecoHistorico = require('../services/clienteEnderecoHistoricoService'); // trilha do endereço (quem/quando/restaurar)
const cidadeService = require('../services/cidadeService'); // cadastro oficial de cidades (09/2026): só aceita cidade da lista
// v1.6.3: normalização compartilhada com iaClienteService.adicionarWhatsapp — um número grava com
// a mesma cara não importa se foi pela tela de Clientes ou pela API da IA (painel do bot).
const { soDigitosWhatsapp, whatsappValido } = require('../utils/whatsapp');
const historico = require('../services/clienteHistoricoService'); // histórico de alterações (quem/quando/antes→depois)

// Quem está logado (vem do JWT) e de que tela veio a alteração — para o histórico.
const atorHistorico = (req) => ({ id: req.user?.id || null, nome: req.user?.nome || req.user?.login || null });
const telaHistorico = (req, padrao) => {
    const o = req.body?.origem;
    return (typeof o === 'string' && o.trim()) ? o.trim().slice(0, 80) : padrao;
};

// Campos cuja mudança é auditada em audit_logs (CLIENTE_ALTERADO) — reorganizam a carteira
// (dia de entrega/venda, vendedor, categoria) ou o WhatsApp de contato. É o que
// rotaHistoricaService lê para reconstruir "como era a rota num dia passado" — qualquer
// caminho que grave estes campos sem passar por essa auditoria faz o caixa retroativo voltar
// a cobrar cliente que só entrou na rota depois (ver PATCH /clientes/:uuid e PUT /clientes/lote).
const CAMPOS_AUDITADOS_CLIENTE = ['Dia_de_entrega', 'Dia_de_venda', 'idVendedor', 'categoriaClienteId', 'Telefone_Celular', 'Ativo'];
const normAuditoria = (v) => (v === undefined || v === null || v === '') ? null : String(v);

// WhatsApps vinculados ao cadastro (tabela lateral cliente_whatsapps — usados pelo painel do
// bot de WhatsApp para achar o cliente). Normaliza para só dígitos, sem vazios nem repetidos.
// Devolve null quando o campo não veio no body (= não mexer no que está salvo).
function normalizarWhatsapps(lista, erros) {
    if (!Array.isArray(lista)) return null;
    const nums = [...new Set(lista.map(soDigitosWhatsapp).filter(Boolean))];
    for (const n of nums) {
        if (!whatsappValido(n)) {
            erros.push(`WhatsApp "${n}" inválido — informe DDD + número (10 a 13 dígitos)`);
        }
    }
    return nums;
}

// Copia o telefone do cadastro para um contato sem nome, se esse número ainda
// não tiver pessoa. Falha aqui não desfaz o cliente (já gravado).
async function espelharContatos(cliente, req, numeros) {
    try {
        const contatos = require('../services/clienteContatoService');
        await contatos.garantirTelefonesDoCadastro(cliente.UUID, {
            Telefone: cliente.Telefone,
            Telefone_Celular: cliente.Telefone_Celular,
            Telefone_Comercial: cliente.Telefone_Comercial,
            numeros: numeros || null,
        }, { id: req.user?.id || null, nome: req.user?.nome || null });
    } catch (e) {
        console.error('[ClienteContato] espelho do cadastro falhou (cliente já salvo):', e.message);
    }
}

// IE varia por UF; em SC são 9 dígitos. Devolve mensagem de erro ou null se ok.
function validarIe(ie, uf) {
    if (!ie) return null;
    if (!/^\d{2,14}$/.test(ie)) return 'Inscrição Estadual deve ter só números (2 a 14 dígitos)';
    if (String(uf || '').toUpperCase() === 'SC' && ie.length !== 9) {
        return 'Inscrição Estadual de SC deve ter 9 dígitos';
    }
    return null;
}

// Mantém a tabela `fornecedores` (usada pelo Contas a Pagar e Notas de Entrada) em dia
// com um cadastro que também é fornecedor. Upsert por documento; reativa se estava inativo.
async function upsertFornecedorDoCadastro(dados) {
    const doc = dados.Documento;
    const base = {
        razaoSocial: dados.Nome,
        nomeFantasia: dados.NomeFantasia || null,
        inscricaoEstadual: dados.InscricaoEstadual || null,
        email: dados.Email || null,
        telefone: dados.Telefone_Celular || dados.Telefone || null,
        // `dados.End_Cidade` já vem RESOLVIDO pelo cadastro de cidades em `dadosComuns`
        // (`cidadeService.resolver`, modo estrito); o normalizador é idempotente sobre um
        // nome da tabela e fica aqui como cinto de segurança para quem chamar esta função
        // com um objeto montado em outro lugar.
        cidade: normalizarCidade(dados.End_Cidade),
        uf: dados.End_Estado || null,
        ativo: true
    };
    const existente = await prisma.fornecedor.findFirst({ where: { cnpjCpf: doc } });
    if (existente) {
        return prisma.fornecedor.update({ where: { id: existente.id }, data: base });
    }
    return prisma.fornecedor.create({
        data: { ...base, cnpjCpf: doc, origem: 'APP', statusEnvioCA: 'ENVIAR' }
    });
}

// Valor especial do filtro de cidade: "clientes sem cidade preenchida" (null OU string vazia).
const CIDADE_SEM_VALOR = '__sem_cidade__';

// Lê o parâmetro de query `cidade` (UMA ou VÁRIAS cidades) e devolve { nomes, semCidade }.
// Formatos aceitos (todos equivalentes):
//   ?cidade=Joinville                       → 1 cidade
//   ?cidade=Joinville|Araquari|__sem_cidade__ → várias, separadas por "|" (nome de cidade não tem "|",
//                                             mas pode ter vírgula, p.ex. "Sao Paulo, SP" — por isso não vírgula)
//   ?cidade[]=Joinville&cidade[]=Araquari   → array (axios/qs); também ?cidade=A&cidade=B
// O casamento é por CHAVE da cidade (sem acento, minúscula, espaços colapsados — `chaveCidade`), não pelo
// texto exato: "Joinville" traz também "joinville", "JOINVILLE" e " Joinville " (ver condicaoCidade).
// Entrada hostil (objeto `cidade[foo]=bar`, array gigante, texto enorme) é descartada/limitada, nunca derruba.
const CIDADE_MAX_ITENS = 100;
const CIDADE_MAX_TAMANHO = 120;
function lerFiltroCidade(valor) {
    if (valor === undefined || valor === null) return null;
    const lista = (Array.isArray(valor) ? valor : [valor]).slice(0, CIDADE_MAX_ITENS * 5);
    const bruto = lista.filter(v => typeof v === 'string').flatMap(v => v.slice(0, CIDADE_MAX_TAMANHO * CIDADE_MAX_ITENS).split('|'));
    const itens = [...new Set(bruto.map(v => v.trim().slice(0, CIDADE_MAX_TAMANHO)).filter(Boolean))].slice(0, CIDADE_MAX_ITENS);
    if (itens.length === 0) return null;
    return {
        nomes: itens.filter(v => v !== CIDADE_SEM_VALOR),
        semCidade: itens.includes(CIDADE_SEM_VALOR),
    };
}

// Grafias distintas de End_Cidade existentes (todas as carteiras — o escopo de permissão é aplicado à parte).
async function grafiasDeCidade() {
    const grupos = await prisma.cliente.groupBy({ by: ['End_Cidade'] });
    return grupos.map(g => ({ valor: g.End_Cidade }));
}

// Condição Prisma do filtro de cidade (vai dentro de where.AND — nunca em where.OR, que é da busca textual).
// Pega TODAS as grafias existentes da(s) cidade(s) pedida(s) (mesma chave) — "Joinville" = "joinville" =
// "JOINVILLE" = " Joinville ". Cidade pedida sem nenhuma grafia existente → `in: []` → 0 resultados
// (nunca "sem filtro"). "Sem cidade" = null + '' + só-espaços, igual à contagem de `cidadesOpcoes`.
// Prisma: `in` não pega NULL — o "sem cidade" é OR explícito com null.
async function condicaoCidade(filtro) {
    if (!filtro) return null;
    const grafias = await grafiasDeCidade();
    const ou = [];
    if (filtro.nomes.length) ou.push({ End_Cidade: { in: variantesDasCidades(grafias, filtro.nomes) } });
    if (filtro.semCidade) {
        ou.push({ End_Cidade: null });
        const vazias = variantesDasCidades(grafias, [], true);
        if (vazias.length) ou.push({ End_Cidade: { in: vazias } });
    }
    return ou.length ? { OR: ou } : null;
}

// Escopo de visibilidade da carteira — FONTE ÚNICA da listagem e das opções de filtro.
// Sem permissão explícita para ver TODOS os clientes, o usuário só enxerga os dele.
function aplicarEscopoClientes(where, req) {
    if (req.user) {
        const permissaoPedidos = req.user.permissoes?.pedidos || {};
        if (permissaoPedidos.clientes !== 'todos') {
            where.idVendedor = req.user.id;
        }
    }
    return where;
}

const clienteController = {
    // Listar clientes com paginação e busca
    // Listar clientes com paginação e busca
    listar: async (req, res) => {
        try {
            const { page = 1, limit = 10, search = '', ativo, idVendedor, diaEntrega, diaVenda, condicaoPagamento, condicaoPermitida, semVenda, semVendaDe, semVendaAte, perfil, whatsapp, excluirPausados, regime, cadastroACorrigir: filtroCorrigir, cidade } = req.query;
            const skip = (page - 1) * limit;

            const where = {};

            // Filtro de busca textual expandida
            if (search) {
                where.OR = [
                    { Nome: { contains: search, mode: 'insensitive' } },
                    { NomeFantasia: { contains: search, mode: 'insensitive' } },
                    { Documento: { contains: search, mode: 'insensitive' } },
                    { Codigo: { contains: search, mode: 'insensitive' } },
                    { End_Cidade: { contains: search, mode: 'insensitive' } },
                    { End_Bairro: { contains: search, mode: 'insensitive' } },
                    { End_Logradouro: { contains: search, mode: 'insensitive' } },
                    { Telefone: { contains: search, mode: 'insensitive' } },
                    { Telefone_Celular: { contains: search, mode: 'insensitive' } }
                ];
            }

            // Filtros Específicos
            // Padrão: SÓ ativos. Cliente desativado (ex.: virou só fornecedor) não pode
            // aparecer em rota, novo pedido, catálogo nem autocomplete. A lista de
            // clientes pede explicitamente ativo=false na aba "Inativos"; ativo=todos traz os dois.
            if (ativo === undefined) {
                where.Ativo = true;
            } else if (ativo !== 'todos') {
                where.Ativo = ativo === 'true';
            }
            if (idVendedor) {
                where.idVendedor = idVendedor;
            }
            // Tempo sem vendas (pela data de venda do pedido; pedido válido = não bonificação,
            // não excluído, não cancelado/devolvido no CA):
            //   semVenda='nunca'      → nunca teve pedido válido
            //   semVendaDe=X          → última compra há X dias ou mais (quem nunca comprou NÃO entra —
            //                           para isso existe o 'nunca'; senão a faixa vira sempre "todo mundo")
            //   semVendaAte=Y         → última compra há no máximo Y dias
            //   De+Até juntos         → faixa: última compra entre X e Y dias atrás
            // (semVenda numérico é o formato antigo do filtro — tratado como semVendaDe)
            if (semVenda || semVendaDe || semVendaAte) {
                const pedidoValido = {
                    bonificacao: false,
                    statusEnvio: { not: 'EXCLUIDO' },
                    OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'DEVOLVIDO', 'EXCLUIDO'] } }]
                };
                if (semVenda === 'nunca') {
                    where.pedidos = { none: pedidoValido };
                } else {
                    const de = parseInt(semVendaDe !== undefined && semVendaDe !== '' ? semVendaDe : semVenda);
                    const ate = parseInt(semVendaAte);
                    const conds = [];
                    if (!isNaN(de) && de > 0) {
                        const corteDe = new Date(Date.now() - de * 24 * 60 * 60 * 1000);
                        conds.push({ pedidos: { none: { ...pedidoValido, dataVenda: { gte: corteDe } } } });
                        conds.push({ pedidos: { some: pedidoValido } }); // já comprou alguma vez
                    }
                    if (!isNaN(ate) && ate > 0) {
                        const corteAte = new Date(Date.now() - ate * 24 * 60 * 60 * 1000);
                        conds.push({ pedidos: { some: { ...pedidoValido, dataVenda: { gte: corteAte } } } });
                    }
                    if (conds.length > 0) where.AND = [...(where.AND || []), ...conds];
                }
            }
            // Perfil do cadastro: 'fornecedor' = também é fornecedor; 'cliente' = só cliente
            // (o toggle "Também é fornecedor" mantém o campo Perfis em dia)
            if (perfil === 'fornecedor') {
                where.Perfis = { contains: 'fornecedor', mode: 'insensitive' };
            } else if (perfil === 'cliente') {
                where.NOT = [...(where.NOT || []), { Perfis: { contains: 'fornecedor', mode: 'insensitive' } }];
            }
            if (diaEntrega) {
                where.Dia_de_entrega = { contains: diaEntrega };
            }
            if (diaVenda) {
                where.Dia_de_venda = { contains: diaVenda };
            }
            if (condicaoPagamento) {
                where.Condicao_de_pagamento = condicaoPagamento;
            }
            if (condicaoPermitida) {
                where.condicoes_pagamento_permitidas = { has: condicaoPermitida };
            }

            // Situação do WhatsApp do cadastro:
            //   EM_USO | SEM_HISTORICO | COM_PROBLEMA | SEM_NUMERO | DISPENSADO
            // (ausente = todos, comportamento idêntico ao de antes deste filtro).
            //
            // Entra no MESMO `where` que alimenta o `count` logo abaixo — é isso que
            // faz o contador da tela acertar sozinho. Filtrar em memória depois do
            // `take` filtraria só a página aberta: o total mentiria e, como "em uso"
            // ainda é minoria, a página 1 viria quase sempre vazia.
            //
            // Vai em `AND` e NUNCA em `where.OR`: o `OR` já é do campo de busca
            // (Nome/Documento/cidade...) e sobrescrevê-lo transformaria "buscar X com
            // WhatsApp em uso" em "buscar X OU qualquer um em uso".
            //
            // Valor DESCONHECIDO é IGNORADO (vira "todos"), não 400: `GET /clientes` é
            // compartilhada por NovoPedido, Catálogo, Lista de Clientes,
            // ModalReferenciarCliente e Detalhe do Cliente. Um valor errado (JS antigo
            // em cache depois de um deploy) derrubaria essas telas inteiras; ignorando,
            // o pior caso é a lista vir sem o filtro — visivelmente "sem filtro", nunca
            // uma lista vazia que se leia como "não existe ninguém".
            if (whatsapp) {
                const whatsCliente = require('../services/whatsappClienteService');
                const condWhats = await whatsCliente.whereSituacao(String(whatsapp));
                if (condWhats) where.AND = [...(where.AND || []), condWhats];
                else console.warn(`[Clientes] filtro whatsapp="${whatsapp}" desconhecido — ignorado (sem filtro).`);
            }

            // Filtro de regime tributário (cliente_fiscal). Valor desconhecido é IGNORADO (mesma
            // razão do filtro whatsapp: GET /clientes é compartilhada por várias telas).
            if (regime) {
                const r = String(regime).toUpperCase();
                if (['SIMPLES', 'MEI', 'NORMAL', 'DESCONHECIDO'].includes(r)) {
                    where.AND = [...(where.AND || []), { fiscal: { is: { regimeTributario: r } } }];
                } else if (r === 'NAO_CONSULTADO') {
                    // Prisma: `not` exclui null — por isso o OR explícito (sem linha OU sem data de consulta)
                    where.AND = [...(where.AND || []), { OR: [{ fiscal: { is: null } }, { fiscal: { is: { regimeConsultadoEm: null } } }] }];
                } else {
                    console.warn(`[Clientes] filtro regime="${regime}" desconhecido — ignorado (sem filtro).`);
                }
            }

            // ?cadastroACorrigir=1 → só clientes com cadastro a corrigir (CPF de nome único e CNPJ sem
            // fantasia). Derivado (sem coluna): os UUIDs saem do helper (cache 60s) e entram no MESMO
            // `where` do count — o total e a paginação acertam sozinhos. `=CPF_NOME_UNICO` ou
            // `=CNPJ_SEM_FANTASIA` restringe a um tipo. Falha no cálculo NÃO derruba a lista.
            if (filtroCorrigir === '1' || filtroCorrigir === 'true' || nomeCadastroSvc.TIPOS.includes(String(filtroCorrigir))) {
                try {
                    const tipoFiltro = nomeCadastroSvc.TIPOS.includes(String(filtroCorrigir)) ? String(filtroCorrigir) : undefined;
                    const idsCorrigir = await nomeCadastroSvc.idsAfetados({ tipo: tipoFiltro });
                    where.AND = [...(where.AND || []), { UUID: { in: idsCorrigir } }];
                } catch (corrigirErr) {
                    console.error('[Clientes] filtro cadastroACorrigir falhou (lista segue sem o filtro):', corrigirErr.message);
                }
            }

            // ?cidade=A|B|__sem_cidade__ (UMA ou VÁRIAS cidades; ver lerFiltroCidade). Ausente = sem filtro.
            // Entra no MESMO `where` do count (total/paginação acertam) e combina em AND com todos os outros.
            const condCidade = await condicaoCidade(lerFiltroCidade(cidade));
            if (condCidade) where.AND = [...(where.AND || []), condCidade];

            // ?excluirPausados=1 (lista da Rota): esconde clientes com visitas pausadas (pausadoAte > agora).
            // As demais telas que usam /clientes (NovoPedido, Catálogo...) NÃO passam o param e seguem vendo todos.
            if (excluirPausados === '1' || excluirPausados === 'true') {
                where.AND = [...(where.AND || []), { OR: [{ pausa: { is: null } }, { pausa: { is: { pausadoAte: { lte: new Date() } } } }] }];
            }

            // Controle de visibilidade com base no nível de permissão (Vendedor/Admin)
            // (função compartilhada com `cidadesOpcoes` — a regra de visibilidade existe num lugar só)
            aplicarEscopoClientes(where, req);

            const total = await prisma.cliente.count({ where });
            const clientes = await prisma.cliente.findMany({
                where,
                skip: Number(skip),
                take: Number(limit),
                orderBy: { Nome: 'asc' },
                include: {
                    // Campos de regime (achatados em `regimeFiscal` abaixo) + a IE, que só alimenta `ieNota`
                    // (a IE em si NÃO sai na lista — `fiscal` é removido do item antes da resposta).
                    fiscal: { select: { ...require('../services/regimeTributarioService').SELECT_REGIME, inscricaoEstadual: true } },
                    vendedor: {
                        select: {
                            id: true,
                            nome: true,
                            ativo: true
                        }
                    },
                    categoriaCliente: {
                        select: {
                            id: true,
                            nome: true,
                            isentoFlex: true,
                            semLimiteDesconto: true
                        }
                    },
                    clienteInsights: {
                        select: {
                            insightPrincipalTipo: true,
                            insightPrincipalResumo: true,
                            proximaAcaoSugerida: true,
                            orientacaoIaJson: true,
                            statusRecompra: true,
                            diasSemComprar: true,
                            scoreRisco: true,
                        }
                    },
                    // Selo de WhatsApp para a linha da lista (Rota → Atendimento e
                    // Atendidos). É SÓ ADIÇÃO: quem já consumia /clientes (NovoPedido,
                    // Catálogo, ListaClientes...) ignora o campo novo.
                    // Relação 1-1 por @id → uma query extra com WHERE IN, não N+1.
                    // `null` quando o cliente nunca entrou na tabela lateral.
                    //
                    // SÓ `selo`, de propósito: a lista desenha 4 estados (sem número,
                    // com problema, já saiu mensagem, neutro) e NÃO tem estado
                    // "dispensado" — a dispensa silencia o bloqueio do ENVIAR, mas na
                    // lista o que importa é "falta número, pega agora". Trazer
                    // `dispensaMotivo`/`dispensaEm` aqui seria payload morto × até 2000
                    // linhas. A ficha individual do cliente (o findUnique mais abaixo)
                    // continua trazendo a dispensa, porque lá ela é mostrada.
                    whatsappStatus: { select: { selo: true } },
                    // Pausa de visitas (tabela lateral) — vira `pausadoAte` achatado abaixo
                    pausa: { select: { pausadoAte: true } }
                }
            });

            // Inadimplência por cliente — FONTE ÚNICA: services/inadimplenciaService.
            // Boleto apontado na entrega NÃO é pago (aparece em atraso); Pix/dinheiro dentro do prazo,
            // compra de funcionário e especial não entregue ficam fora; Pix/dinheiro apontado há mais de
            // N dias vira "a confirmar" (amarelo). Falha aqui não pode derrubar a lista de clientes.
            const clienteIds = clientes.map(c => c.UUID);
            let situacaoMap = new Map();
            if (clienteIds.length > 0) {
                try {
                    situacaoMap = await require('../services/inadimplenciaService').situacaoPorClientes(clienteIds);
                } catch (inadErr) {
                    console.error('[Clientes] Falha ao calcular inadimplência (lista segue sem o selo):', inadErr);
                }
            }

            // `fiscalApto` (09/2026): este cliente pode RECEBER nota fiscal?
            // Campo NOVO, só adição — quem já consumia /clientes ignora.
            // Sem query nova: é um map sobre o que já veio (Documento + End_* são
            // escalares do Cliente e vêm no `include` acima).
            // Serve à bonificação COM NOTA: o vendedor vê na hora o que falta no
            // cadastro, em vez de descobrir com a nota travada no Financeiro.
            const { fiscalApto, ieNota: ieNotaCliente } = require('../utils/cadastroFiscal');
            const { paraRegimeFiscal } = require('../services/regimeTributarioService');
            // `cadastroACorrigir` (11/2026, aditivo): null se ok; senão { tipo, campo, mensagem, bloqueia }.
            // Calculado do próprio registro (Documento/Nome/NomeFantasia) — sem query extra além da chave
            // (cache 30s, fail-open).
            const cfgNome = await nomeCadastroSvc.getConfig();
            const clientesComFlag = clientes.map(({ pausa, fiscal, ...c }) => ({
                ...c,
                pausadoAte: pausa?.pausadoAte || null,
                regimeFiscal: paraRegimeFiscal(fiscal), // null = nunca consultado (aditivo)
                // campos antigos (inadimplente, totalVencido) mantêm nome e tipo; os 3 últimos são aditivos
                inadimplente: situacaoMap.get(c.UUID)?.inadimplente || false,
                totalVencido: situacaoMap.get(c.UUID)?.totalVencido || 0,
                diasMaisAntiga: situacaoMap.get(c.UUID)?.diasMaisAntiga ?? null,
                aConfirmar: situacaoMap.get(c.UUID)?.aConfirmar || null,
                bloqueiaVenda: situacaoMap.get(c.UUID)?.bloqueiaVenda || false,
                fiscalApto: fiscalApto(c),
                // `ieNota` (12/2026, aditivo): { ok, motivo, status } — CNPJ sem IE e sem "isento" = ok:false.
                // Calculado do próprio registro (Documento + IE + indicador), sem query extra.
                ieNota: ieNotaCliente({ ...c, fiscal }),
                cadastroACorrigir: nomeCadastroSvc.cadastroACorrigir(c, cfgNome)
            }));

            res.json({
                data: clientesComFlag,
                meta: {
                    total,
                    page: Number(page),
                    limit: Number(limit),
                    totalPages: Math.ceil(total / limit)
                }
            });
        } catch (error) {
            console.error('Erro ao listar clientes:', error);
            res.status(500).json({ error: 'Erro interno ao listar clientes' });
        }
    },

    // Opções do filtro de CIDADE da tela Clientes: [{ cidade, total }] em ordem alfabética (pt-BR)
    // + quantos clientes estão sem cidade. As opções respeitam SÓ o escopo de visibilidade (mesma
    // função da listagem) e o status ativo/inativo (?ativo= com a mesma semântica da listagem:
    // ausente = só ativos, 'todos', 'true', 'false') — NUNCA os demais filtros (vendedor, dia, busca...),
    // senão escolher uma cidade faria as outras sumirem do menu.
    cidadesOpcoes: async (req, res) => {
        try {
            const { ativo } = req.query;
            const where = {};
            if (ativo === undefined) where.Ativo = true;
            else if (ativo !== 'todos') where.Ativo = ativo === 'true';
            aplicarEscopoClientes(where, req);

            const grupos = await prisma.cliente.groupBy({
                by: ['End_Cidade'],
                where,
                _count: { _all: true },
            });
            const brutos = grupos.map(g => ({ valor: g.End_Cidade, total: g._count._all }));
            // Nome exibido = o oficial do cadastro de cidades (ativo) quando existir; senão a grafia com mais clientes.
            const oficiais = new Map();
            try {
                const chaves = [...new Set(brutos.map(g => chaveCidade(g.valor)).filter(Boolean))];
                const rows = await prisma.cidade.findMany({ where: { chave: { in: chaves }, ativo: true }, select: { chave: true, nome: true } });
                rows.forEach(r => oficiais.set(r.chave, r.nome));
            } catch (e) {
                console.error('Falha ao ler cadastro oficial de cidades (usando a grafia mais usada):', e.message);
            }
            const { cidades, semCidade, totalClientes } = agruparCidades(brutos, oficiais);
            res.json({ data: cidades.map(({ cidade, total }) => ({ cidade, total })), semCidade, totalClientes, valorSemCidade: CIDADE_SEM_VALOR });
        } catch (error) {
            console.error('Erro ao listar cidades dos clientes:', error);
            res.status(500).json({ error: 'Erro interno ao listar cidades' });
        }
    },

    // Busca global leve para "encontrar cliente que pode estar em outra carteira".
    // Retorna apenas campos necessários pra exibição e regras de UI (bloqueio de atendimento).
    // NÃO aplica filtro por idVendedor: qualquer usuário autenticado pode pesquisar,
    // mas o front bloqueia atender/pedido quando o cliente não é dele.
    buscarGlobal: async (req, res) => {
        try {
            const { q = '', limit = 20 } = req.query;
            const termo = String(q).trim();
            if (termo.length < 2) return res.json({ data: [] });

            const clientes = await prisma.cliente.findMany({
                where: {
                    Ativo: true,
                    OR: [
                        { Nome: { contains: termo, mode: 'insensitive' } },
                        { NomeFantasia: { contains: termo, mode: 'insensitive' } },
                        { Documento: { contains: termo, mode: 'insensitive' } },
                        { Codigo: { contains: termo, mode: 'insensitive' } }
                    ]
                },
                take: Math.min(Number(limit) || 20, 50),
                orderBy: { Nome: 'asc' },
                select: {
                    UUID: true,
                    Codigo: true,
                    Nome: true,
                    NomeFantasia: true,
                    Documento: true,
                    Telefone: true,
                    Telefone_Celular: true,
                    Email: true,
                    End_Logradouro: true,
                    End_Numero: true,
                    End_Complemento: true,
                    End_Bairro: true,
                    End_Cidade: true,
                    End_Estado: true,
                    End_CEP: true,
                    Ponto_GPS: true,
                    Dia_de_venda: true,
                    Dia_de_entrega: true,
                    Formas_Atendimento: true,
                    Observacoes_Gerais: true,
                    Situacao_serasa: true,
                    idVendedor: true,
                    vendedor: { select: { id: true, nome: true } },
                    pausa: { select: { pausadoAte: true } }
                }
            });
            res.json({ data: clientes.map(({ pausa, ...c }) => ({ ...c, pausadoAte: pausa?.pausadoAte || null })) });
        } catch (error) {
            console.error('Erro na busca global de clientes:', error);
            res.status(500).json({ error: 'Erro ao buscar clientes' });
        }
    },

    // Retoma as visitas de um cliente pausado (mesma permissão de registrar atendimento: qualquer logado).
    retomarVisitas: async (req, res) => {
        try {
            const out = await require('../services/atendimentoService').retomarVisitas(req.params.uuid);
            res.json(out);
        } catch (error) {
            console.error('Erro ao retomar visitas:', error);
            res.status(500).json({ error: 'Erro ao retomar as visitas do cliente.' });
        }
    },

    // Buscar detalhe de um cliente
    detalhar: async (req, res) => {
        try {
            const { uuid } = req.params;

            const cliente = await prisma.cliente.findUnique({
                where: { UUID: uuid },
                include: {
                    arquivos: true,
                    fiscal: true,
                    whatsapp: true,
                    pausa: { select: { pausadoAte: true } },
                    whatsappStatus: {
                        select: {
                            selo: true, seloEm: true, seloMotivo: true,
                            verificacaoStatus: true, verificacaoEm: true,
                            dispensaMotivo: true, dispensaEm: true, dispensaPorNome: true
                        }
                    },
                    indicacao: {
                        select: { UUID: true, Nome: true, NomeFantasia: true }
                    }
                }
            });

            if (!cliente) {
                return res.status(404).json({ error: 'Cliente não encontrado' });
            }

            // Achata a IE (tabela separada) para o front continuar usando cliente.Inscricao_Estadual
            cliente.Inscricao_Estadual = cliente.fiscal?.inscricaoEstadual ?? null;
            // Achata os WhatsApps vinculados (tabela separada) — front usa cliente.Whatsapps
            cliente.Whatsapps = cliente.whatsapp?.numeros ?? [];
            cliente.pausadoAte = cliente.pausa?.pausadoAte || null;
            delete cliente.pausa;
            // Regime tributário (aditivo): null = nunca consultado
            cliente.regimeFiscal = require('../services/regimeTributarioService').paraRegimeFiscal(cliente.fiscal);

            // Até quando a dispensa do WhatsApp vale. É calculado (dispensaEm + N dias da
            // config), não é coluna — por isso entra aqui e não no select. Só ADIÇÃO de campo.
            if (cliente.whatsappStatus?.dispensaEm) {
                const whatsCliente = require('../services/whatsappClienteService');
                const { diasValidadeDispensa } = await whatsCliente.getConfig();
                const ate = new Date(new Date(cliente.whatsappStatus.dispensaEm).getTime()
                    + diasValidadeDispensa * 24 * 60 * 60 * 1000);
                cliente.whatsappStatus.dispensaValidaAte = ate.toISOString();
            } else if (cliente.whatsappStatus) {
                cliente.whatsappStatus.dispensaValidaAte = null;
            }

            // Pode receber nota fiscal? (só adição — ver comentário em `listar`)
            cliente.fiscalApto = require('../utils/cadastroFiscal').fiscalApto(cliente);
            // Inscrição estadual para a nota (12/2026, aditivo): { ok, motivo, status } — `fiscal` já está carregado acima.
            cliente.ieNota = require('../utils/cadastroFiscal').ieNota(cliente);
            // Cadastro a corrigir (11/2026, aditivo): null se ok
            cliente.cadastroACorrigir = nomeCadastroSvc.cadastroACorrigir(cliente, await nomeCadastroSvc.getConfig());

            // Este cadastro também é fornecedor? (tabela fornecedores, por documento)
            const docNorm = normalizarDoc(cliente.Documento);
            cliente.tambemFornecedor = docNorm
                ? !!(await prisma.fornecedor.findFirst({ where: { cnpjCpf: docNorm, ativo: true }, select: { id: true } }))
                : false;

            res.json(cliente);
        } catch (error) {
            console.error('Erro ao detalhar cliente:', error);
            res.status(500).json({ error: 'Erro interno ao buscar cliente' });
        }
    },

    // ── Histórico do endereço (texto + ponto): lista, geocode de uma versão, restaurar ──
    enderecoHistorico: async (req, res) => {
        try {
            res.json(await enderecoHistorico.listar(req.params.uuid, { limite: req.query.limite }));
        } catch (error) {
            if (error.status) return res.status(error.status).json({ error: error.message });
            console.error('Erro ao listar histórico do endereço:', error);
            res.status(500).json({ error: 'Erro ao carregar o histórico do endereço' });
        }
    },

    enderecoHistoricoGeocode: async (req, res) => {
        try {
            const lado = req.query.lado === 'depois' ? 'depois' : 'antes';
            res.json(await enderecoHistorico.geocodeVersao(req.params.uuid, req.params.eventoId, lado));
        } catch (error) {
            if (error.status) return res.status(error.status).json({ error: error.message, codigo: error.codigo || undefined });
            console.error('Erro no geocode da versão do endereço:', error);
            res.status(500).json({ error: 'Erro ao estimar a posição deste endereço' });
        }
    },

    enderecoHistoricoRestaurar: async (req, res) => {
        try {
            const perms = typeof req.user.permissoes === 'string'
                ? JSON.parse(req.user.permissoes)
                : (req.user.permissoes || {});
            const b = req.body || {};
            const autorRow = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
            const r = await enderecoHistorico.restaurar(req.params.uuid, req.params.eventoId, {
                lado: b.lado || 'antes',
                partes: b.partes || 'tudo',
                autor: { id: req.user.id, nome: autorRow?.nome || req.user.nome || null },
                perms,
                autorizacao: b.autorizacao || null,
                posicaoAutor: b.posicaoAutor || null
            });
            res.json(r);
        } catch (error) {
            if (error.status) {
                return res.status(error.status).json({
                    error: error.message,
                    codigo: error.codigo || undefined,
                    clienteConflito: error.clienteConflito || undefined,
                    cidade: error.cidade || undefined,
                    sugestoes: error.sugestoes || undefined,
                    cidadeInativa: error.cidadeInativa || undefined
                });
            }
            console.error('Erro ao restaurar endereço do histórico:', error);
            res.status(500).json({ error: 'Erro ao restaurar o endereço' });
        }
    },

    // Consulta dados públicos de um CNPJ (Receita) + IE (SEFAZ, via certificado A1)
    // para pré-preencher o cadastro. Não grava nada.
    consultarCnpj: async (req, res) => {
        try {
            const resultado = await consultaCnpjService.consultarCnpj(req.params.cnpj);
            res.json(resultado);
        } catch (error) {
            console.error('Erro na consulta de CNPJ:', error);
            res.status(500).json({ encontrado: false, erro: 'Erro interno na consulta do CNPJ' });
        }
    },

    // Criar cadastro novo (100% pelo app — nada vem do Conta Azul).
    // body.perfil: 'CLIENTE' (padrão) | 'FORNECEDOR' | 'AMBOS'.
    // FORNECEDOR grava na tabela fornecedores (Contas a Pagar / Notas de Entrada);
    // AMBOS grava nas duas.
    criar: async (req, res) => {
        try {
            const perms = typeof req.user.permissoes === 'string'
                ? JSON.parse(req.user.permissoes)
                : (req.user.permissoes || {});
            if (!(perms.admin || perms.clientes?.edit)) {
                return res.status(403).json({ error: 'Sem permissão para cadastrar clientes' });
            }

            const b = req.body || {};
            const perfil = ['CLIENTE', 'FORNECEDOR', 'AMBOS'].includes(b.perfil) ? b.perfil : 'CLIENTE';
            const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
            const docNorm = normalizarDoc(b.Documento);
            const nome = String(b.Nome || '').trim();
            const ufNorm = String(b.End_Estado || '').trim().toUpperCase();

            const erros = [];
            if (!nome) erros.push('Razão social / nome é obrigatório');
            if (!docNorm) erros.push('CNPJ/CPF é obrigatório');
            else if (!validarDoc(docNorm)) erros.push('CNPJ/CPF inválido (confira os dígitos)');
            // CPF exige nome e sobrenome; CNPJ exige razão social e fantasia (todos os perfis).
            // Só roda com documento válido — documento ruim já tem a própria mensagem acima.
            if (docNorm && validarDoc(docNorm)) {
                const vNome = nomeCadastro.validarNomeCadastro({ documento: docNorm, nome, nomeFantasia: b.NomeFantasia });
                if (!vNome.ok) erros.push(vNome.erro);
            }
            const emailNorm = String(b.Email || '').trim();
            if (emailNorm && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) erros.push('E-mail inválido');
            const celularNorm = soDigitos(b.Telefone_Celular);
            if (celularNorm && (celularNorm.length < 10 || celularNorm.length > 11)) {
                erros.push('Celular deve ter 10 ou 11 dígitos (com DDD)');
            }
            // WhatsApp do cliente é OBRIGATÓRIO no cadastro novo, sem escape — MAS só
            // depois que o dono LIGA o módulo (`whatsapp_cliente_config.ativo`). O módulo
            // nasce desligado e é ligado quando a equipe já tiver sido avisada; sem esta
            // consulta, o deploy passaria a exigir WhatsApp de todo cadastro novo no mesmo
            // minuto, com o dono achando que estava desligado.
            // Com o módulo DESLIGADO o comportamento é exatamente o de antes desta entrega.
            // (Cadastro que é só FORNECEDOR nunca pede — não recebe aviso de pedido.)
            const criaCliente = perfil === 'CLIENTE' || perfil === 'AMBOS';
            const criaFornecedor = perfil === 'FORNECEDOR' || perfil === 'AMBOS';
            const whatsCliente = require('../services/whatsappClienteService');
            const cfgWhats = await whatsCliente.getConfig();
            if (cfgWhats.ativo && criaCliente && !celularNorm) {
                erros.push('Informe o WhatsApp do cliente — é por ele que o cliente recebe a confirmação do pedido e o escritório consegue falar com ele');
            }
            const ieNorm = soDigitos(b.Inscricao_Estadual);
            const erroIe = validarIe(ieNorm, ufNorm);
            if (erroIe) erros.push(erroIe);
            const whatsappsNorm = normalizarWhatsapps(b.Whatsapps, erros);
            if (erros.length) return res.status(400).json({ error: erros.join('; ') });

            // CNPJ sem inscrição estadual NÃO entra no cadastro (regra do dono, 21/12/2026): ou tem IE ou é
            // "Contribuinte Isento". CPF não muda. Só vale para quem vira CLIENTE (fornecedor puro fica de fora).
            // Sem chave liga/desliga de propósito: é regra de cadastro, não de emissão.
            if (criaCliente) {
                const msgIe = validarIeCnpjNoCadastro(
                    { Documento: docNorm, Indicador_Inscricao_Estadual: b.Indicador_Inscricao_Estadual || (ieNorm ? 'CONTRIBUINTE' : null), Inscricao_Estadual: ieNorm },
                    null);
                if (msgIe) return res.status(400).json({ error: msgIe, campo: 'Inscricao_Estadual', codigo: 'CNPJ_SEM_IE' });
            }

            // Ponto GPS no cadastro novo: mesma validação do módulo de GPS
            // (duplicado/empresa bloqueiam; perto de outro cliente exige autorização)
            let pontoGpsNovo = null;
            if (criaCliente && b.Ponto_GPS) {
                const gpsClientesService = require('../services/gpsClientesService');
                const problema = await gpsClientesService.validarPonto(b.Ponto_GPS, null);
                if (problema && problema.codigo !== 'PROXIMO') {
                    return res.status(422).json({ error: problema.mensagem, codigo: problema.codigo });
                }
                if (problema?.codigo === 'PROXIMO') {
                    if (!b.gpsAutorizacao) {
                        return res.status(422).json({ error: problema.mensagem, codigo: 'PROXIMO', clienteConflito: problema.clienteConflito });
                    }
                    try {
                        await gpsClientesService.validarAutorizador(b.gpsAutorizacao, 'Pode_Autorizar_Ponto_Gps');
                    } catch (autErr) {
                        return res.status(autErr.status || 403).json({ error: autErr.message });
                    }
                }
                pontoGpsNovo = String(b.Ponto_GPS).trim();
            }
            const marcarBalcao = criaCliente && b.clienteBalcao === true && (perms.admin || perms.Pode_Liberar_Cliente_Balcao);

            // Duplicidade — nunca deixar dois cadastros com o mesmo documento
            if (criaCliente) {
                const jaExiste = await prisma.cliente.findUnique({ where: { Documento: docNorm } });
                if (jaExiste) {
                    return res.status(409).json({
                        error: `Já existe um cliente com este documento: ${jaExiste.Nome}`,
                        clienteExistente: { UUID: jaExiste.UUID, Nome: jaExiste.Nome }
                    });
                }
            }
            if (perfil === 'FORNECEDOR') {
                const fornExiste = await prisma.fornecedor.findFirst({ where: { cnpjCpf: docNorm, ativo: true } });
                if (fornExiste) {
                    return res.status(409).json({ error: `Já existe um fornecedor com este documento: ${fornExiste.razaoSocial}` });
                }
            }

            // O número informado tem WhatsApp mesmo? Pergunta ao bot da Ana — é uma
            // CONSULTA (GET), nunca um envio. Só recusa quando o bot responde
            // explicitamente que o número NÃO existe; se não deu para perguntar
            // (bot fora do ar, endpoint ainda não publicado, timeout), o cadastro
            // segue normalmente e o caso fica marcado como INDISPONIVEL.
            // A RECUSA também só vale com o módulo ligado — "desligado" tem que ser
            // exatamente o comportamento de antes desta entrega. O carimbo continua
            // sendo gravado nos dois casos: assim, quando o dono ligar o módulo, já
            // existe histórico de verificação em vez de tudo em branco.
            let verifResultado = null;
            if (criaCliente && celularNorm) {
                const whatsVerif = require('../services/whatsappVerificacaoService');
                verifResultado = await whatsVerif.verificarNumero(celularNorm);
                if (cfgWhats.ativo && verifResultado.disponivel && verifResultado.existe === false) {
                    return res.status(400).json({
                        error: 'Esse número não tem WhatsApp. Confira com o cliente.',
                        codigo: 'WHATSAPP_NAO_EXISTE'
                    });
                }
            }

            // CADASTRO OFICIAL DE CIDADES (09/2026): a cidade tem que existir na lista. Modo
            // estrito — cidade desconhecida devolve 400 CIDADE_NAO_CADASTRADA com sugestões e a
            // tela oferece "Cadastrar nova cidade…". Resolvido ANTES de qualquer gravação.
            let cidadeResolvida = null;
            try {
                cidadeResolvida = await cidadeService.resolver(b.End_Cidade, { modo: 'estrito' });
            } catch (cidErr) {
                if (!cidErr.codigo) throw cidErr;
                return res.status(cidErr.status || 400).json({
                    error: cidErr.message, codigo: cidErr.codigo, cidade: cidErr.cidade,
                    sugestoes: cidErr.sugestoes || [], cidadeInativa: cidErr.cidadeInativa || undefined,
                });
            }

            const dadosComuns = {
                Documento: docNorm,
                Nome: nome,
                NomeFantasia: String(b.NomeFantasia || '').trim() || null,
                InscricaoEstadual: ieNorm || null,
                Email: emailNorm || null,
                Telefone: soDigitos(b.Telefone) || null,
                Telefone_Celular: celularNorm || null,
                End_Cidade: cidadeResolvida,
                End_Estado: ufNorm || null
            };

            // Só fornecedor: grava na tabela fornecedores e pronto
            if (!criaCliente) {
                const fornecedor = await upsertFornecedorDoCadastro(dadosComuns);
                return res.status(201).json({ fornecedor });
            }

            // Próximo código sequencial (continua a numeração vinda do Conta Azul)
            const [{ max }] = await prisma.$queryRaw`
                SELECT COALESCE(MAX(NULLIF(regexp_replace("Codigo", '[^0-9]', '', 'g'), '')::bigint), 0) AS max
                FROM clientes`;
            const proximoCodigo = String(Number(max) + 1);

            const perfis = [{ perfil: 'CLIENTE' }];
            if (criaFornecedor) perfis.push({ perfil: 'FORNECEDOR' });

            const cliente = await prisma.cliente.create({
                data: {
                    UUID: crypto.randomUUID(),
                    Codigo: proximoCodigo,
                    Nome: nome,
                    NomeFantasia: dadosComuns.NomeFantasia,
                    Documento: docNorm,
                    Tipo_Pessoa: ehCnpj(docNorm) ? 'JURIDICA' : 'FISICA',
                    Email: emailNorm || null,
                    Telefone: dadosComuns.Telefone,
                    Telefone_Celular: celularNorm || null,
                    End_Logradouro: String(b.End_Logradouro || '').trim() || null,
                    End_Numero: String(b.End_Numero || '').trim() || null,
                    End_Complemento: String(b.End_Complemento || '').trim() || null,
                    End_Bairro: String(b.End_Bairro || '').trim() || null,
                    End_Cidade: dadosComuns.End_Cidade,
                    End_Estado: ufNorm || null,
                    End_CEP: soDigitos(b.End_CEP) || null,
                    End_Pais: 'Brasil',
                    Indicador_Inscricao_Estadual: b.Indicador_Inscricao_Estadual || (ieNorm ? 'CONTRIBUINTE' : null),
                    Ativo: true,
                    Perfis: JSON.stringify(perfis),
                    Perfil_Filtro: 'PADRAO',
                    Data_Criacao: new Date(),
                    idVendedor: b.idVendedor || req.user.id || null,
                    Observacoes_Gerais: String(b.Observacoes_Gerais || '').trim() || null,
                    Ponto_GPS: pontoGpsNovo
                }
            });

            await historico.registrarEvento({
                clienteId: cliente.UUID, entidade: 'cliente', acao: 'criado',
                ator: atorHistorico(req), tela: telaHistorico(req, 'POST /clientes (novo cadastro)'),
                resumo: `${cliente.NomeFantasia || cliente.Nome} (código ${cliente.Codigo})`,
            });

            // Auditoria do GPS / cliente balcão (best-effort — o cadastro já foi criado)
            let autorGpsNomeCriacao = null;
            let gpsLogCriacaoId = null;
            try {
                const autorGpsNome = (await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } }))?.nome || null;
                autorGpsNomeCriacao = autorGpsNome;
                if (pontoGpsNovo) {
                    const logGps = await prisma.clienteGpsLog.create({
                        data: {
                            clienteUuid: cliente.UUID, tipo: 'MUDANCA', status: 'APLICADO',
                            pontoAntigo: null, pontoNovo: pontoGpsNovo,
                            autorId: req.user.id, autorNome: autorGpsNome, origem: 'CADASTRO'
                        }
                    });
                    gpsLogCriacaoId = logGps.id;
                }
                if (marcarBalcao) {
                    const gpsClientesService = require('../services/gpsClientesService');
                    await gpsClientesService.setBalcao(cliente.UUID, true, { id: req.user.id, nome: autorGpsNome });
                    cliente.clienteBalcao = true;
                }
            } catch (gpsLogErr) { console.error('Cadastro criado; falhou log de GPS/balcão:', gpsLogErr.message); }

            // Trilha do endereço: evento CRIACAO (registrar nunca lança — cadastro já criado)
            await enderecoHistorico.registrar({
                clienteUuid: cliente.UUID, antes: null, depois: enderecoHistorico.snapshotDe(cliente),
                tipo: 'CRIACAO', origem: 'CADASTRO_NOVO',
                autor: { id: req.user.id, nome: autorGpsNomeCriacao }, gpsLogId: gpsLogCriacaoId
            });

            // Carimbo da consulta ao bot (best-effort — o cadastro já está criado)
            if (verifResultado) {
                const whatsCliente = require('../services/whatsappClienteService');
                await whatsCliente.registrarVerificacao(cliente.UUID, celularNorm, verifResultado);
            }

            // Espelho `temNumero` (o que o filtro de situação do WhatsApp da lista lê).
            // Fica AQUI, no ponto de gravação do cadastro, e não pendurado na
            // verificação: se um dia a consulta ao bot mudar de lugar ou for desligada,
            // o espelho continua saindo. Best-effort — o cadastro já está salvo, e a
            // varredura das 04:20 conserta se esta escrita falhar.
            if (celularNorm) {
                const whatsCliente = require('../services/whatsappClienteService');
                await whatsCliente.sincronizarTemNumero(cliente.UUID, celularNorm);
            }

            if (ieNorm) {
                await prisma.clienteFiscal.create({
                    data: { clienteUuid: cliente.UUID, inscricaoEstadual: ieNorm }
                });
            }

            if (whatsappsNorm && whatsappsNorm.length) {
                await prisma.clienteWhatsapp.create({
                    data: { clienteUuid: cliente.UUID, numeros: whatsappsNorm }
                });
            }
            cliente.Whatsapps = whatsappsNorm || [];
            await espelharContatos(cliente, req, whatsappsNorm);

            // "Os dois": espelha também na tabela de fornecedores (best-effort, não derruba a criação)
            if (criaFornecedor) {
                try { await upsertFornecedorDoCadastro(dadosComuns); }
                catch (fornErr) { console.error('Cliente criado, mas falhou o espelho em fornecedores:', fornErr); }
            }

            nomeCadastroSvc.limparCache(); // lista de "cadastro a corrigir" recalcula na próxima leitura
            cliente.Inscricao_Estadual = ieNorm || null;
            cliente.regimeFiscal = null;
            // Regime tributário: consulta DEPOIS de salvar, sem bloquear a resposta (erro nunca derruba o cadastro)
            if (ehCnpj(docNorm)) require('../services/regimeTributarioService').agendarConsulta(cliente.UUID);
            res.status(201).json(cliente);
        } catch (error) {
            console.error('Erro ao criar cliente:', error);
            res.status(500).json({ error: 'Erro ao criar cliente' });
        }
    },

    // Edição do cadastro (100% pelo app — nada é enviado ao Conta Azul)
    atualizar: async (req, res) => {
        try {
            const { uuid } = req.params;
            const {
                Dia_de_entrega,
                Dia_de_venda,
                Ponto_GPS,
                Observacoes_Gerais,
                idVendedor,
                Formas_Atendimento,
                Condicao_de_pagamento,
                condicoes_pagamento_permitidas,
                // Indicação
                indicacaoId,
                // Inteligência Comercial
                categoriaClienteId,
                cicloCompraPersonalizadoDias,
                insightAtivo,
                observacaoComercialFixa,
                // WhatsApp
                recebeAvisoPedido,
                // Cadastro (contato/fiscal)
                Email,
                Telefone_Celular,
                Whatsapps,
                Inscricao_Estadual,
                Indicador_Inscricao_Estadual,
                // Cadastro (identificação/endereço)
                Nome,
                NomeFantasia,
                Documento,
                Telefone,
                Ativo,
                End_Logradouro,
                End_Numero,
                End_Complemento,
                End_Bairro,
                End_Cidade,
                End_Estado,
                End_CEP,
                // Perfil fornecedor (tabela fornecedores)
                tambemFornecedor
            } = req.body;

            // Verificar permissão para editar GPS
            const perms = typeof req.user.permissoes === 'string'
                ? JSON.parse(req.user.permissoes)
                : (req.user.permissoes || {});
            const podeEditarGPS = perms.admin || perms.Pode_Editar_GPS || perms.clientes?.edit || perms.Pode_Executar_Entregas;
            // Gate para editar o cadastro em si (identificação, contato, fiscal, endereço)
            const podeEditarCadastro = perms.admin || perms.clientes?.edit || perms.Pode_Editar_GPS;

            const atual = await prisma.cliente.findUnique({
                where: { UUID: uuid },
                select: {
                    Documento: true, End_Estado: true, Telefone_Celular: true, fiscal: { select: { inscricaoEstadual: true } },
                    // foto "antes" da trilha do endereço (clientes_endereco_log)
                    End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true, End_Cidade: true, End_CEP: true, Ponto_GPS: true,
                    // usados só pela auditoria (diff de/para) gravada após o update
                    Dia_de_entrega: true, Dia_de_venda: true, idVendedor: true, categoriaClienteId: true, Nome: true, NomeFantasia: true, Ativo: true,
                    // usados só pelo histórico de alterações (diff campo a campo)
                    Tipo_Pessoa: true, Email: true, Telefone: true, Indicador_Inscricao_Estadual: true,
                    Formas_Atendimento: true, Condicao_de_pagamento: true, condicoes_pagamento_permitidas: true, indicacaoId: true,
                    cicloCompraPersonalizadoDias: true, insightAtivo: true, observacaoComercialFixa: true, recebeAvisoPedido: true,
                    Observacoes_Gerais: true, Perfis: true, whatsapp: { select: { numeros: true } }
                }
            });
            if (!atual) return res.status(404).json({ error: 'Cliente não encontrado' });

            // ---- Validação + normalização ----
            const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
            const erros = [];
            let emailNorm, celularNorm, ieNorm, telefoneNorm, docNorm, nomeNorm;

            if (Email !== undefined) {
                emailNorm = String(Email ?? '').trim();
                if (emailNorm && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) erros.push('E-mail inválido');
            }
            if (Telefone_Celular !== undefined) {
                celularNorm = soDigitos(Telefone_Celular);
                if (celularNorm && (celularNorm.length < 10 || celularNorm.length > 11)) {
                    erros.push('Celular deve ter 10 ou 11 dígitos (com DDD)');
                }
            }
            if (Telefone !== undefined) telefoneNorm = soDigitos(Telefone);
            if (Nome !== undefined) {
                nomeNorm = String(Nome ?? '').trim();
                if (!nomeNorm) erros.push('Razão social / nome não pode ficar vazio');
            }
            if (Documento !== undefined) {
                docNorm = normalizarDoc(Documento);
                if (!docNorm) erros.push('CNPJ/CPF não pode ficar vazio');
                else if (!validarDoc(docNorm)) erros.push('CNPJ/CPF inválido (confira os dígitos)');
                else if (nomeCadastro.documentoMudou(atual.Documento, docNorm)) {
                    const outro = await prisma.cliente.findUnique({ where: { Documento: docNorm } });
                    if (outro && outro.UUID !== uuid) erros.push(`Documento já usado pelo cliente ${outro.Nome}`);
                }
            }
            // Regra de nome (CPF = nome+sobrenome; CNPJ = razão+fantasia). Só confere quando o
            // payload REALMENTE muda nome/fantasia/documento em relação ao que está salvo —
            // várias telas mandam o formulário inteiro a cada Salvar, e editar outro campo de um
            // cadastro antigo "ruim" não pode ser bloqueado. Reativar CPF de nome único também recusa.
            if (podeEditarCadastro) {
                const nomeFinal = nomeNorm !== undefined ? nomeNorm : atual.Nome;
                const fantasiaFinal = NomeFantasia !== undefined ? String(NomeFantasia || '').trim() : atual.NomeFantasia;
                const docFinal = docNorm !== undefined ? docNorm : atual.Documento;
                const mudouNome = nomeNorm !== undefined && nomeNorm !== String(atual.Nome || '').trim();
                const mudouFantasia = NomeFantasia !== undefined && String(NomeFantasia || '').trim() !== String(atual.NomeFantasia || '').trim();
                const mudouDoc = docNorm !== undefined && nomeCadastro.documentoMudou(atual.Documento, docNorm); // normaliza o salvo (cadastro antigo pode ter pontuação)
                const reativando = Ativo !== undefined && !!Ativo && atual.Ativo === false;
                if (docFinal && validarDoc(docFinal)) {
                    const gatilho = ehCpf(docFinal)
                        ? (mudouNome || mudouDoc || reativando)
                        : (mudouNome || mudouFantasia || mudouDoc);
                    if (gatilho) {
                        const vNome = nomeCadastro.validarNomeCadastro({ documento: docFinal, nome: nomeFinal, nomeFantasia: fantasiaFinal });
                        if (!vNome.ok) erros.push(vNome.erro);
                    }
                }
            }
            const ufFinal = End_Estado !== undefined ? String(End_Estado || '').trim().toUpperCase() : atual.End_Estado;
            if (Inscricao_Estadual !== undefined) {
                ieNorm = soDigitos(Inscricao_Estadual);
                const erroIe = validarIe(ieNorm, ufFinal);
                if (erroIe) erros.push(erroIe);
            }
            const whatsappsNorm = normalizarWhatsapps(Whatsapps, erros);
            if (erros.length) return res.status(400).json({ error: erros.join('; ') });

            // CNPJ sem inscrição estadual (regra do dono, 21/12/2026): só confere quando o PATCH REALMENTE muda
            // documento, IE ou indicador — a ficha manda o formulário inteiro a cada Salvar, e cadastro legado sem
            // IE tem de continuar salvando observação/vendedor/etc. Só vale com permissão de editar o cadastro
            // (é ela que grava esses campos).
            if (podeEditarCadastro && (docNorm !== undefined || ieNorm !== undefined || Indicador_Inscricao_Estadual !== undefined)) {
                const msgIe = validarIeCnpjNoCadastro(
                    {
                        Documento: docNorm !== undefined ? docNorm : atual.Documento,
                        Indicador_Inscricao_Estadual: Indicador_Inscricao_Estadual !== undefined ? (Indicador_Inscricao_Estadual || null) : atual.Indicador_Inscricao_Estadual,
                        Inscricao_Estadual: ieNorm !== undefined ? ieNorm : (atual.fiscal?.inscricaoEstadual ?? ''),
                    },
                    { Documento: atual.Documento, Indicador_Inscricao_Estadual: atual.Indicador_Inscricao_Estadual, Inscricao_Estadual: atual.fiscal?.inscricaoEstadual ?? '' });
                if (msgIe) return res.status(400).json({ error: msgIe, campo: 'Inscricao_Estadual', codigo: 'CNPJ_SEM_IE' });
            }

            // WhatsApp NÃO é obrigatório aqui de propósito: várias telas fazem PATCH de um
            // campo só (dia de entrega, vendedor, observação) e passariam a quebrar. O que
            // é feito na edição é CONFERIR o número quando ele MUDA — mesma consulta (GET)
            // do cadastro novo, com a mesma degradação quando o bot não responde.
            //
            // Gate PRÓPRIO do WhatsApp, estreito de propósito. Ele existe por UM motivo só:
            // o bloqueio do ENVIAR manda o vendedor informar o número que FALTA na hora (o
            // modal faz PATCH /clientes/:uuid com Telefone_Celular). Sem isso, um usuário com
            // a aba Pedidos mas sem `clientes.edit` recebia 200 sem nada ser gravado, o modal
            // dizia "salvo" e o pedido voltava a ser bloqueado — laço sem saída.
            //
            // O que este gate NÃO pode virar (e por isso as três condições abaixo):
            //  - é `perms.pedidos?.edit === true`, NÃO `!!perms.pedidos`: `permissoes.pedidos` é
            //    um OBJETO (`{ view, edit, clientes }`), então `!!` seria true até para quem só
            //    LÊ a aba — e quem não CRIA pedido nunca esbarra no bloqueio do ENVIAR, logo não
            //    tem por que ganhar escrita neste campo. Mesma régua do `podeDispensar` da rota.
            //  - mesmo quem envia pedido só PREENCHE número faltando; nunca sobrescreve nem apaga
            //    um que já está lá — é o campo por onde saem boleto, PIX e a régua de cobrança.
            //  - o 403 só vale quando o número está REALMENTE mudando. Telas como o Detalhe do
            //    Cliente mandam o formulário inteiro a cada Salvar; barrar pela mera presença do
            //    campo quebraria quem só mexeu na observação ou no vendedor.
            const whatsCliente = require('../services/whatsappClienteService');
            const numeroAtualOk = whatsCliente.numeroValido(atual.Telefone_Celular);
            const mudouNumero = celularNorm !== undefined && celularNorm !== (atual.Telefone_Celular || '');
            const podeGravarWhatsapp = podeEditarCadastro || (perms.pedidos?.edit === true && !numeroAtualOk);
            if (mudouNumero && !podeGravarWhatsapp) {
                return res.status(403).json({
                    error: numeroAtualOk
                        ? 'Este cliente já tem WhatsApp cadastrado. Só quem pode editar clientes altera esse número.'
                        : 'Sem permissão para alterar o WhatsApp deste cliente.'
                });
            }

            // Conferência do número trocado. Igual ao cadastro novo: a RECUSA só vale com
            // o módulo ligado; o carimbo é gravado de qualquer jeito.
            let verifResultado = null;
            if (podeGravarWhatsapp && celularNorm && mudouNumero) {
                const cfgWhats = await whatsCliente.getConfig();
                const whatsVerif = require('../services/whatsappVerificacaoService');
                verifResultado = await whatsVerif.verificarNumero(celularNorm);
                if (cfgWhats.ativo && verifResultado.disponivel && verifResultado.existe === false) {
                    return res.status(400).json({
                        error: 'Esse número não tem WhatsApp. Confira com o cliente.',
                        codigo: 'WHATSAPP_NAO_EXISTE'
                    });
                }
            }

            // Gravado à parte do resto do cadastro por causa do gate próprio acima
            const cadastroWhatsapp = (podeGravarWhatsapp && celularNorm !== undefined)
                ? { Telefone_Celular: celularNorm || null }
                : {};

            // CADASTRO OFICIAL DE CIDADES (09/2026): só valida quando o campo VEIO no PATCH
            // (`undefined` = não mexeu — a ficha só manda End_Cidade quando o usuário alterou).
            let cidadeResolvida;
            if (podeEditarCadastro && End_Cidade !== undefined) {
                try {
                    cidadeResolvida = await cidadeService.resolver(End_Cidade, { modo: 'estrito' });
                } catch (cidErr) {
                    if (!cidErr.codigo) throw cidErr;
                    return res.status(cidErr.status || 400).json({
                        error: cidErr.message, codigo: cidErr.codigo, cidade: cidErr.cidade,
                        sugestoes: cidErr.sugestoes || [], cidadeInativa: cidErr.cidadeInativa || undefined,
                    });
                }
            }

            const cadastro = podeEditarCadastro ? {
                Email: emailNorm !== undefined ? (emailNorm || null) : undefined,
                Indicador_Inscricao_Estadual: Indicador_Inscricao_Estadual !== undefined ? (Indicador_Inscricao_Estadual || null) : undefined,
                Nome: nomeNorm,
                NomeFantasia: NomeFantasia !== undefined ? (String(NomeFantasia || '').trim() || null) : undefined,
                Documento: docNorm,
                Tipo_Pessoa: docNorm !== undefined ? (ehCnpj(docNorm) ? 'JURIDICA' : 'FISICA') : undefined,
                Telefone: telefoneNorm !== undefined ? (telefoneNorm || null) : undefined,
                Ativo: Ativo !== undefined ? !!Ativo : undefined,
                End_Logradouro: End_Logradouro !== undefined ? (String(End_Logradouro || '').trim() || null) : undefined,
                End_Numero: End_Numero !== undefined ? (String(End_Numero || '').trim() || null) : undefined,
                End_Complemento: End_Complemento !== undefined ? (String(End_Complemento || '').trim() || null) : undefined,
                End_Bairro: End_Bairro !== undefined ? (String(End_Bairro || '').trim() || null) : undefined,
                End_Cidade: End_Cidade !== undefined ? cidadeResolvida : undefined,
                End_Estado: End_Estado !== undefined ? (ufFinal || null) : undefined,
                End_CEP: End_CEP !== undefined ? (soDigitos(End_CEP) || null) : undefined
            } : {};

            // Ponto GPS nunca é gravado direto: passa pela validação (duplicado/empresa/
            // próximo) e auditoria do módulo de GPS. Mudança grande de ponto confirmado
            // vira pendência para a logística — os demais campos salvam normalmente.
            let gpsResultado = null;
            let pontoLimpoLogId = null;   // log do "limpar ponto" (vira gpsLogId da trilha)
            let pontoFoiAlterado = false; // ponto já gravado → trilha tem que sair mesmo se o update seguinte falhar
            if (podeEditarGPS && Ponto_GPS !== undefined) {
                const atualGpsCli = await prisma.cliente.findUnique({ where: { UUID: uuid }, select: { Ponto_GPS: true } });
                const mudou = String(Ponto_GPS || '').trim() !== String(atualGpsCli?.Ponto_GPS || '').trim();
                if (mudou && Ponto_GPS) {
                    const gpsClientesService = require('../services/gpsClientesService');
                    const autorGps = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                    try {
                        gpsResultado = await gpsClientesService.registrarMudanca({
                            clienteUuid: uuid,
                            pontoNovo: Ponto_GPS,
                            autor: { id: req.user.id, nome: autorGps?.nome || null },
                            origem: req.body.gpsOrigem || 'CADASTRO',
                            posicaoAutor: req.body.gpsPosicaoAutor || null,
                            autorizacao: req.body.gpsAutorizacao || null,
                            trilha: false // a linha da trilha sai UMA vez só, no fim do PATCH (texto + ponto)
                        });
                        pontoFoiAlterado = !!gpsResultado?.aplicado;
                    } catch (gpsErr) {
                        return res.status(gpsErr.status || 422).json({
                            error: gpsErr.message,
                            codigo: gpsErr.codigo || undefined,
                            clienteConflito: gpsErr.clienteConflito || undefined
                        });
                    }
                } else if (mudou && !Ponto_GPS) {
                    // Limpar o ponto: permitido, mas fica no histórico
                    await prisma.cliente.update({ where: { UUID: uuid }, data: { Ponto_GPS: null } });
                    pontoFoiAlterado = true;
                    await historico.registrar({
                        clienteId: uuid, ator: atorHistorico(req), tela: telaHistorico(req, 'PATCH /clientes/:uuid'),
                        mudancas: [{ campo: 'Ponto_GPS', de: historico.normalizarValor(atualGpsCli?.Ponto_GPS), para: null }],
                    });
                    try {
                        const autorGps = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                        const logLimpa = await prisma.clienteGpsLog.create({
                            data: {
                                clienteUuid: uuid, tipo: 'MUDANCA', status: 'APLICADO',
                                pontoAntigo: atualGpsCli?.Ponto_GPS || null, pontoNovo: null,
                                autorId: req.user.id, autorNome: autorGps?.nome || null, origem: 'CADASTRO'
                            }
                        });
                        pontoLimpoLogId = logLimpa.id;
                    } catch (logErr) { console.error('Log de limpeza de GPS (já aplicada):', logErr.message); }
                }
            }

            // Trilha do endereço: UMA linha por salvar (texto + ponto juntos). Fora de qualquer
            // transação e best-effort (registrar nunca lança). Origem só entra se for conhecida.
            const ORIGENS_TRILHA = ['CADASTRO', 'ROTA', 'MOTORISTA', 'SAUDE', 'PEDIDO'];
            const origemTrilha = [req.body.gpsOrigem, req.body.origem].find(o => ORIGENS_TRILHA.includes(o)) || 'CADASTRO';
            const gravarTrilhaEndereco = async (depoisSnap) => {
                try {
                    if (!depoisSnap) return;
                    const h = enderecoHistorico;
                    const autorTrilha = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                    await h.registrar({
                        clienteUuid: uuid, antes: h.snapshotDe(atual), depois: depoisSnap,
                        tipo: 'ALTERACAO', origem: origemTrilha,
                        autor: { id: req.user.id, nome: autorTrilha?.nome || req.user.nome || null },
                        posicaoAutor: req.body.gpsPosicaoAutor || null,
                        gpsLogId: gpsResultado?.logId || pontoLimpoLogId || null,
                        autorizadoPorNome: gpsResultado?.autorizadoPorNome || null
                    });
                } catch (trilhaErr) {
                    console.error('[Clientes] trilha do endereço falhou (cliente já salvo):', trilhaErr.message);
                }
            };

            let cliente;
            try {
                cliente = await prisma.cliente.update({
                where: { UUID: uuid },
                data: {
                    Dia_de_entrega,
                    Dia_de_venda,
                    Observacoes_Gerais,
                    idVendedor: idVendedor === "" ? null : idVendedor,
                    Formas_Atendimento,
                    Condicao_de_pagamento: Condicao_de_pagamento === "" ? null : Condicao_de_pagamento,
                    condicoes_pagamento_permitidas,
                    // Indicação
                    indicacaoId: indicacaoId === "" ? null : indicacaoId,
                    // Inteligência Comercial
                    categoriaClienteId: categoriaClienteId === "" ? null : categoriaClienteId,
                    // PATCH parcial: campo AUSENTE no body = não mexe (undefined). Antes, um
                    // PATCH com um campo só (ex.: { Telefone_Celular }) apagava o ciclo
                    // personalizado, religava o insight e apagava a observação fixa.
                    cicloCompraPersonalizadoDias: cicloCompraPersonalizadoDias === undefined ? undefined
                        : (cicloCompraPersonalizadoDias === '' || cicloCompraPersonalizadoDias === null ? null : parseInt(cicloCompraPersonalizadoDias)),
                    insightAtivo: insightAtivo === undefined ? undefined : !!insightAtivo,
                    observacaoComercialFixa: observacaoComercialFixa === undefined ? undefined : (observacaoComercialFixa || null),
                    recebeAvisoPedido: recebeAvisoPedido !== undefined ? recebeAvisoPedido : undefined,
                    ...cadastro,
                    ...cadastroWhatsapp
                }
                });
            } catch (updErr) {
                // O ponto pode já ter sido gravado antes deste update: não deixar movimento sem trilha
                if (pontoFoiAlterado) await gravarTrilhaEndereco(await enderecoHistorico.foto(uuid).catch(() => null));
                throw updErr;
            }
            await gravarTrilhaEndereco(enderecoHistorico.snapshotDe(cliente));
            nomeCadastroSvc.limparCache(); // lista de "cadastro a corrigir" recalcula na próxima leitura

            // Histórico de alterações (campo a campo, só o que mudou). Best-effort: nunca
            // lança. O Ponto_GPS fica de fora — quem grava é o serviço de GPS.
            const atorHist = atorHistorico(req);
            const telaHist = telaHistorico(req, 'PATCH /clientes/:uuid');
            await historico.registrarDiff({
                clienteId: uuid, ator: atorHist, tela: telaHist, antes: atual, depois: cliente,
                campos: historico.CAMPOS_CLIENTE.filter(c => c !== 'Perfis'),
            });

            // Auditoria (audit_logs) das mudanças que reorganizam a carteira: dia de
            // entrega/venda, vendedor, categoria e celular. Fora de transação, best-effort:
            // nunca altera a resposta nem desfaz o update já feito.
            try {
                const mudancas = {};
                for (const campo of CAMPOS_AUDITADOS_CLIENTE) {
                    if (req.body[campo] === undefined) continue;          // não veio no PATCH
                    const de = normAuditoria(atual[campo]);
                    const para = normAuditoria(cliente[campo]);
                    if (de !== para) mudancas[campo] = { de, para };
                }
                if (Object.keys(mudancas).length) {
                    const autor = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                    await prisma.auditLog.create({
                        data: {
                            acao: 'CLIENTE_ALTERADO',
                            entidade: 'Cliente',
                            entidadeId: uuid,
                            usuarioId: req.user.id,
                            usuarioNome: autor?.nome || req.user.nome || 'desconhecido',
                            detalhes: JSON.stringify({
                                origem: req.body.origem ? String(req.body.origem).slice(0, 60) : null,
                                cliente: atual.NomeFantasia || atual.Nome || null,
                                mudancas
                            })
                        }
                    });
                }
            } catch (audErr) {
                console.error('[Clientes] auditoria da alteração falhou (cliente já salvo):', audErr.message);
            }

            // Carimbo da consulta ao bot quando o número mudou (best-effort — já salvou)
            if (verifResultado) {
                const whatsCliente = require('../services/whatsappClienteService');
                await whatsCliente.registrarVerificacao(uuid, celularNorm, verifResultado);
            }

            // Espelho `temNumero` sempre que o campo do WhatsApp foi REALMENTE gravado
            // (`cadastroWhatsapp` acima). Inclui o caso de LIMPAR o número: aí a marca
            // precisa cair para false, senão o cliente continuaria aparecendo no filtro
            // como "tem número". Best-effort — a varredura das 04:20 é a rede de segurança.
            if (podeGravarWhatsapp && celularNorm !== undefined) {
                await whatsCliente.sincronizarTemNumero(uuid, celularNorm || null);
            }

            // WhatsApps vinculados em tabela separada (cliente_whatsapps), fora da tabela clientes
            if (podeEditarCadastro && whatsappsNorm) {
                await prisma.clienteWhatsapp.upsert({
                    where: { clienteUuid: uuid },
                    create: { clienteUuid: uuid, numeros: whatsappsNorm },
                    update: { numeros: whatsappsNorm }
                });
                await historico.registrarDiff({
                    clienteId: uuid, ator: atorHist, tela: telaHist,
                    antes: { Whatsapps: atual.whatsapp?.numeros || [] }, depois: { Whatsapps: whatsappsNorm },
                });
                cliente.Whatsapps = whatsappsNorm;
            }

            // Número da IE em tabela separada (cliente_fiscal), fora da tabela clientes
            if (podeEditarCadastro && ieNorm !== undefined) {
                await prisma.clienteFiscal.upsert({
                    where: { clienteUuid: uuid },
                    create: { clienteUuid: uuid, inscricaoEstadual: ieNorm || null },
                    update: { inscricaoEstadual: ieNorm || null }
                });
                await historico.registrarDiff({
                    clienteId: uuid, ator: atorHist, tela: telaHist,
                    antes: { Inscricao_Estadual: atual.fiscal?.inscricaoEstadual ?? null }, depois: { Inscricao_Estadual: ieNorm || null },
                });
            }

            // Reflete a IE achatada na resposta
            cliente.Inscricao_Estadual = (podeEditarCadastro && ieNorm !== undefined)
                ? (ieNorm || null)
                : (atual.fiscal?.inscricaoEstadual ?? null);

            // Perfil fornecedor: liga/desliga o espelho na tabela fornecedores (best-effort)
            if (podeEditarCadastro && tambemFornecedor !== undefined) {
                const docFinal = normalizarDoc(cliente.Documento);
                try {
                    if (tambemFornecedor && docFinal) {
                        await upsertFornecedorDoCadastro({
                            Documento: docFinal,
                            Nome: cliente.Nome,
                            NomeFantasia: cliente.NomeFantasia,
                            InscricaoEstadual: cliente.Inscricao_Estadual,
                            Email: cliente.Email,
                            Telefone: cliente.Telefone,
                            Telefone_Celular: cliente.Telefone_Celular,
                            End_Cidade: cliente.End_Cidade,
                            End_Estado: cliente.End_Estado
                        });
                    } else if (!tambemFornecedor && docFinal) {
                        await prisma.fornecedor.updateMany({ where: { cnpjCpf: docFinal }, data: { ativo: false } });
                    }
                    // Mantém o campo Perfis coerente com o toggle
                    let perfis = [];
                    try { perfis = JSON.parse(cliente.Perfis || '[]'); } catch { perfis = []; }
                    if (!Array.isArray(perfis)) perfis = [];
                    const semFornecedor = perfis.filter(p => (p?.perfil || p) !== 'FORNECEDOR');
                    const novosPerfis = tambemFornecedor ? [...semFornecedor, { perfil: 'FORNECEDOR' }] : semFornecedor;
                    await prisma.cliente.update({ where: { UUID: uuid }, data: { Perfis: JSON.stringify(novosPerfis) } });
                    await historico.registrarDiff({
                        clienteId: uuid, ator: atorHist, tela: telaHist,
                        antes: { Perfis: atual.Perfis }, depois: { Perfis: JSON.stringify(novosPerfis) },
                    });
                    cliente.Perfis = JSON.stringify(novosPerfis);
                } catch (fornErr) {
                    console.error('Falha ao atualizar espelho de fornecedor (cliente já salvo):', fornErr);
                }
                cliente.tambemFornecedor = !!tambemFornecedor;
            }

            // GPS que virou pendência: informar (o cadastro salvou, mas o ponto espera aprovação)
            if (gpsResultado?.pendente) {
                cliente.gpsPendente = true;
            } else if (gpsResultado?.aplicado) {
                cliente.Ponto_GPS = await prisma.cliente.findUnique({ where: { UUID: uuid }, select: { Ponto_GPS: true } }).then(c => c?.Ponto_GPS || null);
            }

            if (telefoneNorm !== undefined || celularNorm !== undefined || whatsappsNorm) {
                await espelharContatos(cliente, req, whatsappsNorm);
            }

            // CNPJ mudou: o regime antigo não vale mais — zera e reconsulta sem bloquear a resposta
            if (podeEditarCadastro && docNorm !== undefined && normalizarDoc(docNorm) !== normalizarDoc(atual.Documento)) {
                const regimeSvc = require('../services/regimeTributarioService');
                try {
                    await regimeSvc.zerarRegime(uuid);
                    if (ehCnpj(docNorm)) regimeSvc.agendarConsulta(uuid);
                } catch (regErr) {
                    console.error('[Regime] falha ao zerar regime após troca de CNPJ (cadastro já salvo):', regErr.message);
                }
                cliente.regimeFiscal = null;
            }

            res.json(cliente);
        } catch (error) {
            console.error('Erro ao atualizar cliente:', error);
            res.status(500).json({ error: 'Erro ao atualizar dados do cliente' });
        }
    },

    // Atualiza o regime tributário (Simples/MEI/Normal) de UM cliente PJ consultando a Receita.
    // 200 { ok:true, regimeFiscal } | 200 { ok:false, erro } (API externa fora) | 400 PF/CNPJ inválido | 403 sem permissão.
    // Permissão = a mesma de editar cadastro (admin ou clientes.edit).
    atualizarRegime: async (req, res) => {
        try {
            const perms = req.user?.permissoes || {};
            if (!(perms.admin || perms.clientes?.edit)) {
                return res.status(403).json({ error: 'Sem permissão para atualizar o regime tributário do cliente.' });
            }
            const { uuid } = req.params;
            const cli = await prisma.cliente.findUnique({ where: { UUID: uuid }, select: { Documento: true } });
            if (!cli) return res.status(404).json({ error: 'Cliente não encontrado' });

            const svc = require('../services/regimeTributarioService');
            if (!svc.cnpjNumerico(cli.Documento)) {
                return res.status(400).json({ error: 'Só é possível consultar o regime de cliente com CNPJ numérico válido (pessoa física ou CNPJ alfanumérico não são consultados).' });
            }
            const r = await svc.atualizarCliente(uuid);
            if (r.ok) return res.json({ ok: true, regimeFiscal: r.regimeFiscal });
            res.json({ ok: false, erro: r.erro || 'Não foi possível consultar a Receita agora. Tente novamente mais tarde.' });
        } catch (error) {
            console.error('Erro ao atualizar regime tributário:', error);
            res.status(500).json({ error: 'Erro ao atualizar regime tributário' });
        }
    },

    // Sync de clientes com o Conta Azul — DESATIVADO em 07/2026: o cadastro agora é 100% do app.
    // A rota continua existindo para versões antigas do frontend não quebrarem.
    sincronizar: async (req, res) => {
        res.json({
            success: false,
            desativado: true,
            message: 'Sincronização de clientes foi desativada — o cadastro é feito e mantido pelo próprio app.'
        });
    },

    // Tipo sugerido (NORMAL/ESPECIAL) para o Novo Pedido, pelo histórico dos últimos 3 pedidos.
    // permiteEspecial = o cliente tem pelo menos uma condição (padrão ou extras) ativa com permiteEspecial.
    sugestaoTipoPedido: async (req, res) => {
        try {
            const { uuid } = req.params;
            const cliente = await prisma.cliente.findUnique({
                where: { UUID: uuid },
                select: { Condicao_de_pagamento: true, condicoes_pagamento_permitidas: true },
            });
            if (!cliente) return res.status(404).json({ error: 'Cliente não encontrado.' });
            const ids = (cliente.condicoes_pagamento_permitidas || []).filter(Boolean);
            if (ids.length === 0 && cliente.Condicao_de_pagamento) ids.push(cliente.Condicao_de_pagamento);
            const condicoes = ids.length
                ? await prisma.tabelaPreco.findMany({
                    where: { ativo: true, permiteEspecial: true, OR: [{ id: { in: ids } }, { idCondicao: { in: ids } }] },
                    select: { id: true },
                })
                : [];
            const r = await require('../services/sugestaoTipoPedidoService')
                .sugerirTipoPedido(uuid, { permiteEspecial: condicoes.length > 0 });
            res.json({ sugestaoTipo: r.sugestaoTipo, historicoTipos: { especiais: r.especiais, total: r.total, motivo: r.motivo }, ...r });
        } catch (error) {
            console.error('Erro ao sugerir tipo de pedido:', error);
            res.status(500).json({ error: 'Erro ao sugerir tipo de pedido.' });
        }
    },

    // Retornar status de inadimplência + contas a receber em aberto de um cliente
    obterInadimplencia: async (req, res) => {
        try {
            const { uuid } = req.params;

            const contas = await prisma.contaReceber.findMany({
                where: {
                    clienteId: uuid,
                    status: { in: ['ABERTO', 'PARCIAL'] },
                    // ⚠️ NÃO usar `NOT:`: NOT (situacao_ca = 'CANCELADO') com o campo NULL
                    // dá NULL em SQL e a linha é descartada — pedido faturado no app tem
                    // situacaoCA null e sumia da ficha de inadimplência. OR explícito.
                    OR: [
                        { pedidoId: null },
                        {
                            pedido: {
                                cancelado: false,
                                statusEnvio: { not: 'EXCLUIDO' },
                                OR: [{ situacaoCA: null }, { situacaoCA: { not: 'CANCELADO' } }]
                            }
                        }
                    ]
                },
                include: {
                    pedido: {
                        select: {
                            numero: true, especial: true, dataVenda: true,
                            nomeCondicaoPagamento: true, statusEntrega: true,
                            itensDevolvidos: { select: { valorBaseItem: true, quantidade: true } },
                            devolucoes: { where: { status: 'ATIVA' }, select: { valorTotal: true, escopo: true } }
                        }
                    },
                    parcelas: {
                        orderBy: { numeroParcela: 'asc' },
                        include: { baixadoPor: { select: { nome: true } } }
                    }
                },
                orderBy: { createdAt: 'desc' }
            });

            // FONTE ÚNICA (services/inadimplenciaService): a mesma conta do selo da lista de clientes,
            // da trava de venda e do painel de cobrança. Cada conta volta classificada.
            const inadService = require('../services/inadimplenciaService');
            const det = await inadService.detalheCliente(uuid, { fresh: true });
            const classPorConta = new Map(det.classificadas.map(({ conta, r }) => [conta.id, r]));

            const contasFormatadas = contas.map(c => {
                const r = classPorConta.get(c.id) || null;
                const situacaoConta = r ? inadService.rotuloSituacaoConta(r) : 'EM_DIA';
                // só parcela que a fonte única considera em atraso (conta DEVE) recebe diasAtraso
                const vencidasPorId = new Map(((r && r.destino === 'DEVE') ? r.vencidas : []).map(v => [v.parcelaId, v]));
                const valorDevolvido = (c.pedido?.itensDevolvidos || [])
                    .reduce((s, i) => s + Number(i.valorBaseItem) * Number(i.quantidade), 0);
                const devolucaoAtiva = c.pedido?.devolucoes?.[0] || null;

                const parcelas = c.parcelas.map(p => {
                    const diasAtraso = vencidasPorId.get(p.id)?.diasAtraso || 0;
                    return {
                        id: p.id,
                        numeroParcela: p.numeroParcela,
                        valor: Number(p.valor),
                        dataVencimento: p.dataVencimento,
                        dataPagamento: p.dataPagamento,
                        valorPago: p.valorPago ? Number(p.valorPago) : null,
                        formaPagamento: p.formaPagamento,
                        status: p.status,
                        diasAtraso,
                        baixadoPorNome: p.baixadoPor?.nome || null
                    };
                });

                return {
                    id: c.id,
                    status: c.status,
                    origem: c.origem,
                    valorTotal: Number(c.valorTotal),
                    valorDevolvido: valorDevolvido > 0 ? Math.round(valorDevolvido * 100) / 100 : 0,
                    devolucaoEscopo: devolucaoAtiva?.escopo || null,
                    pedidoNumero: c.pedido?.numero || null,
                    pedidoEspecial: c.pedido?.especial || false,
                    dataVenda: c.pedido?.dataVenda || null,
                    condicaoPagamento: c.pedido?.nomeCondicaoPagamento || null,
                    statusEntrega: c.pedido?.statusEntrega || null,
                    // aditivos (Inadimplência visível): EM_ATRASO | A_CONFIRMAR | EM_ESPERA | FORA | EM_DIA
                    situacao: situacaoConta,
                    foraMotivo: r?.motivo || null,
                    parcelasTotal: parcelas.length,
                    parcelasPagas: parcelas.filter(p => p.status === 'PAGO').length,
                    proximoVencimento: parcelas
                        .filter(p => p.status === 'PENDENTE' || p.status === 'VENCIDO')
                        .sort((a, b) => new Date(a.dataVencimento) - new Date(b.dataVencimento))[0]?.dataVencimento || null,
                    parcelas
                };
            });

            res.json({
                inadimplente: det.inadimplente,
                totalVencido: det.totalVencido,
                parcelasVencidas: det.parcelasVencidas,
                // aditivos
                diasMaisAntiga: det.diasMaisAntiga,
                aConfirmar: det.aConfirmar,
                bloqueiaVenda: det.bloqueiaVenda,
                contas: contasFormatadas
            });
        } catch (error) {
            console.error('Erro ao verificar inadimplência:', error);
            res.status(500).json({ error: 'Erro ao verificar inadimplência' });
        }
    },

    // Atualizar clientes em lote
    atualizarLote: async (req, res) => {
        try {
            const { ids, dados } = req.body;

            if (!ids || !Array.isArray(ids) || ids.length === 0) {
                return res.status(400).json({ error: 'Lista de IDs inválida.' });
            }

            if (!dados || Object.keys(dados).length === 0) {
                return res.status(400).json({ error: 'Nenhum dado para atualização fornecido.' });
            }

            // Filtrar apenas campos permitidos para edição em lote
            const dadosAtualizacao = {};
            if (dados.idVendedor !== undefined) dadosAtualizacao.idVendedor = dados.idVendedor;
            if (dados.Dia_de_entrega !== undefined) dadosAtualizacao.Dia_de_entrega = dados.Dia_de_entrega;
            if (dados.Dia_de_venda !== undefined) dadosAtualizacao.Dia_de_venda = dados.Dia_de_venda;
            if (dados.Formas_Atendimento !== undefined) dadosAtualizacao.Formas_Atendimento = dados.Formas_Atendimento;

            // Desativar/reativar e perfil fornecedor em lote — mesma permissão do toggle da ficha.
            if (dados.Ativo !== undefined || dados.tambemFornecedor !== undefined) {
                const perms = typeof req.user.permissoes === 'string'
                    ? JSON.parse(req.user.permissoes)
                    : (req.user.permissoes || {});
                if (!(perms.admin || perms.clientes?.edit || perms.Pode_Editar_GPS)) {
                    return res.status(403).json({ error: 'Sem permissão para alterar o perfil (cliente/fornecedor) em lote.' });
                }
                if (dados.Ativo !== undefined) dadosAtualizacao.Ativo = !!dados.Ativo;
            }

            if (Object.keys(dadosAtualizacao).length === 0 && dados.tambemFornecedor === undefined) {
                return res.status(400).json({ error: 'Nenhum campo válido para atualização (Vendedor, Entrega, Venda, Atendimento, Cliente/Fornecedor).' });
            }

            // Reativar em lote NÃO burla a regra de nome (11/2026): CPF de nome único não reativa (igual ao
            // PATCH individual). Esses cadastros são PULADOS do lote inteiro e voltam em `pulados`.
            // Só olha quem está INATIVO agora (quem já está ativo não muda de estado).
            const pulados = [];
            let idsAlvo = ids;
            if (dados.Ativo !== undefined && !!dados.Ativo) {
                const inativos = await prisma.cliente.findMany({
                    where: { UUID: { in: ids }, Ativo: false },
                    select: { UUID: true, Nome: true, NomeFantasia: true, Documento: true }
                });
                for (const c of inativos) {
                    const sit = nomeCadastroSvc.situacaoDe(c);
                    if (sit && sit.tipo === 'CPF_NOME_UNICO') {
                        pulados.push({ UUID: c.UUID, Nome: c.Nome, motivo: `${sit.mensagem}. Corrija o nome no cadastro e reative de novo.` });
                    }
                }
                if (pulados.length > 0) {
                    const fora = new Set(pulados.map(p => p.UUID));
                    idsAlvo = ids.filter(id => !fora.has(id));
                }
                if (idsAlvo.length === 0) {
                    return res.json({
                        message: 'Nenhum cadastro foi reativado: todos os selecionados são CPF com nome incompleto (corrija o nome e reative de novo).',
                        count: 0,
                        semDocumento: 0,
                        pulados
                    });
                }
            }

            // Auditoria (audit_logs) — mesma trilha do PATCH individual (CAMPOS_AUDITADOS_CLIENTE).
            // O updateMany é único (mesmo "para" pra todo mundo); o "de" varia por cliente, então
            // lê o valor ANTES de cada um aqui (1 query) para montar o {de, para} por linha depois.
            const camposParaAuditar = Object.keys(dadosAtualizacao).filter(c => CAMPOS_AUDITADOS_CLIENTE.includes(c));
            // (o select também traz os demais campos do lote — o histórico de alterações precisa do "antes" de todos)
            const clientesAntesLote = Object.keys(dadosAtualizacao).length > 0
                ? await prisma.cliente.findMany({
                    where: { UUID: { in: idsAlvo } },
                    select: {
                        UUID: true, NomeFantasia: true, Nome: true,
                        ...Object.fromEntries(Object.keys(dadosAtualizacao).map(c => [c, true]))
                    }
                })
                : [];

            const resultado = Object.keys(dadosAtualizacao).length > 0
                ? await prisma.cliente.updateMany({
                    where: { UUID: { in: idsAlvo } },
                    data: dadosAtualizacao
                })
                : { count: idsAlvo.length };

            // Fora da operação principal, best-effort: nunca desfaz nem falha a atualização em
            // lote já aplicada. Sem isso, rotaHistoricaService não enxerga a mudança e o caixa
            // retroativo volta a cobrar cliente que só entrou/saiu da rota por aqui.
            if (clientesAntesLote.length > 0) {
                try {
                    const autorLote = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                    const registrosAuditoria = [];
                    for (const c of clientesAntesLote) {
                        const mudancas = {};
                        for (const campo of camposParaAuditar) {
                            const de = normAuditoria(c[campo]);
                            const para = normAuditoria(dadosAtualizacao[campo]);
                            if (de !== para) mudancas[campo] = { de, para };
                        }
                        if (Object.keys(mudancas).length) {
                            registrosAuditoria.push({
                                acao: 'CLIENTE_ALTERADO',
                                entidade: 'Cliente',
                                entidadeId: c.UUID,
                                usuarioId: req.user.id,
                                usuarioNome: autorLote?.nome || req.user.nome || 'desconhecido',
                                detalhes: JSON.stringify({
                                    origem: 'edicao-lote',
                                    cliente: c.NomeFantasia || c.Nome || null,
                                    mudancas
                                })
                            });
                        }
                    }
                    if (registrosAuditoria.length > 0) {
                        await prisma.auditLog.createMany({ data: registrosAuditoria });
                    }
                } catch (audErrLote) {
                    console.error('[Clientes] auditoria da edição em lote falhou (clientes já salvos):', audErrLote.message);
                }
            }

            // Histórico de alterações do lote (uma linha por campo que mudou em cada cliente)
            const atorLoteHist = atorHistorico(req);
            for (const c of clientesAntesLote) {
                await historico.registrarDiff({
                    clienteId: c.UUID, ator: atorLoteHist, tela: 'PUT /clientes/lote (edição em lote)',
                    antes: c, depois: dadosAtualizacao, campos: Object.keys(dadosAtualizacao),
                });
            }

            // Espelho de fornecedor em lote (best-effort por cliente; precisa de documento)
            let semDocumento = 0;
            if (dados.tambemFornecedor !== undefined) {
                const ligar = !!dados.tambemFornecedor;
                const clientesSel = await prisma.cliente.findMany({
                    where: { UUID: { in: idsAlvo } },
                    select: {
                        UUID: true, Documento: true, Nome: true, NomeFantasia: true, Email: true,
                        Telefone: true, Telefone_Celular: true, End_Cidade: true, End_Estado: true,
                        Perfis: true, fiscal: { select: { inscricaoEstadual: true } }
                    }
                });
                for (const c of clientesSel) {
                    const doc = normalizarDoc(c.Documento);
                    if (!doc) { semDocumento++; continue; }
                    try {
                        if (ligar) {
                            await upsertFornecedorDoCadastro({
                                Documento: doc,
                                Nome: c.Nome,
                                NomeFantasia: c.NomeFantasia,
                                InscricaoEstadual: c.fiscal?.inscricaoEstadual || null,
                                Email: c.Email,
                                Telefone: c.Telefone,
                                Telefone_Celular: c.Telefone_Celular,
                                End_Cidade: c.End_Cidade,
                                End_Estado: c.End_Estado
                            });
                        } else {
                            await prisma.fornecedor.updateMany({ where: { cnpjCpf: doc }, data: { ativo: false } });
                        }
                        // Mantém o campo Perfis coerente com o toggle (mesma regra da ficha)
                        let perfis = [];
                        try { perfis = JSON.parse(c.Perfis || '[]'); } catch { perfis = []; }
                        if (!Array.isArray(perfis)) perfis = [];
                        const semFornecedor = perfis.filter(p => String(p?.perfil || p).toUpperCase() !== 'FORNECEDOR');
                        const novosPerfis = ligar ? [...semFornecedor, { perfil: 'FORNECEDOR' }] : semFornecedor;
                        await prisma.cliente.update({ where: { UUID: c.UUID }, data: { Perfis: JSON.stringify(novosPerfis) } });
                        await historico.registrarDiff({
                            clienteId: c.UUID, ator: atorLoteHist, tela: 'PUT /clientes/lote (edição em lote)',
                            antes: { Perfis: c.Perfis }, depois: { Perfis: JSON.stringify(novosPerfis) },
                        });
                    } catch (fornErr) {
                        console.error(`Falha no espelho de fornecedor (lote) para ${c.UUID}:`, fornErr.message);
                    }
                }
            }

            nomeCadastroSvc.limparCache();
            res.json({
                message: semDocumento > 0
                    ? `Atualização concluída. ${semDocumento} cadastro(s) sem CNPJ/CPF não puderam virar fornecedor.`
                    : 'Atualização em lote concluída com sucesso.',
                count: resultado.count,
                semDocumento,
                pulados // aditivo (11/2026): cadastros CPF de nome único que NÃO foram reativados
            });

        } catch (error) {
            console.error('Erro ao atualizar clientes em lote:', error);
            res.status(500).json({ error: 'Erro interno ao atualizar clientes em lote' });
        }
    }
};

module.exports = clienteController;
