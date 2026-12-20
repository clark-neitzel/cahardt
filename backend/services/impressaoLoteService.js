// =====================================================================
// Impressão em lote de pedidos (aprovada pelo dono 07/2026):
//   - pedido normal FATURADO → DANFE (XML autorizado do CA) em 1 ou 2 vias,
//     seguida do(s) boleto(s) Asaas (na ordem, p/ grampear)
//   - pedido ESPECIAL (ZZ#) e BONIFICAÇÃO (BN#) → recibo de conferência (sem marca)
//   - AMOSTRA (AM#) → recibo de conferência sem valores
// Tudo num ÚNICO PDF, na ordem dos itens selecionados.
// =====================================================================
const { PDFDocument } = require('pdf-lib');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const contaAzulService = require('./contaAzulService');
const asaasRitmo = require('./asaasRitmo');
const { gerarReciboEspecial, gerarReciboAmostra } = require('./reciboEspecialPdf');

const A_PRAZO = (pedido) => (pedido.tipoPagamento === 'BOLETO_BANCARIO')
    || /boleto/i.test(pedido.nomeCondicaoPagamento || '');

// Pasta de cache dos PDFs (boletos do CA e DANFEs). Fica em uploads/, mas o
// acesso público a ela é BLOQUEADO no index.js (são documentos de cliente).
// Boleto e DANFE não mudam depois de emitidos → cache permanente, reimpressão instantânea.
const DIR_CACHE = path.join(__dirname, '../uploads/cache-fiscal');
const CACHE_CHECAGEM_MIN = 30; // conferência do CA vale 30 min (depois reconsulta)

function lerCache(nome) {
    try {
        const arq = path.join(DIR_CACHE, nome);
        if (fs.existsSync(arq)) return fs.readFileSync(arq);
    } catch (_) { /* cache é melhor esforço */ }
    return null;
}
// Grava em arquivo temporário e renomeia: quem lê nunca pega um PDF pela metade
// (robô e impressão em lote usam a mesma pasta; o container pode cair no meio).
function gravarCache(nome, buffer) {
    const destino = path.join(DIR_CACHE, nome);
    const temporario = `${destino}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
        fs.mkdirSync(DIR_CACHE, { recursive: true });
        fs.writeFileSync(temporario, buffer);
        fs.renameSync(temporario, destino);
    } catch (e) {
        try { fs.unlinkSync(temporario); } catch (_) { /* pode nem ter sido criado */ }
        console.warn('[Impressão] Não consegui gravar no cache:', e.message);
    }
}

// PDF do boleto do CA — do cache se já baixamos antes
async function pdfBoletoCA(idSolicitacao) {
    const nome = `boleto-ca-${idSolicitacao}.pdf`;
    const doCache = lerCache(nome);
    if (doCache) return doCache;
    const pdf = await contaAzulService.baixarBoletoPdfCA(idSolicitacao);
    gravarCache(nome, pdf);
    return pdf;
}

// PDF do boleto do ASAAS (link público www.asaas.com/b/pdf/...).
// O Asaas devolve 403 para requisição "de robô" vinda de IP de servidor. Regras (12/2026,
// pedido do dono): UMA requisição por tentativa, com cabeçalho de navegador, sempre pela
// fila (1 por vez, 3s de pausa). No 403 para tudo: os downloads ficam pausados por 10 min.
// Cache em disco (reimpressão não bate de novo no Asaas); a chave inclui vencimento+valor,
// que mudam o PDF.
const HEADERS_DOWNLOAD_ASAAS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.8',
    'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
    'Referer': 'https://www.asaas.com/',
};
const PAUSA_403_MS = 10 * 60 * 1000;

function nomeCacheBoletoAsaas(cob) {
    const dia = cob.vencimento ? new Date(cob.vencimento).toISOString().slice(0, 10) : 'sv';
    return `boleto-asaas-${String(cob.asaasPaymentId || cob.id).replace(/[^\w-]/g, '')}-${dia}-${String(cob.valor).replace(/[^\d.]/g, '')}.pdf`;
}

// PDF já baixado (Buffer) ou null
function boletoEmCache(cob) {
    return lerCache(nomeCacheBoletoAsaas(cob));
}

// A requisição em si — usada também pela rota de diagnóstico (testa exatamente o mesmo pedido)
function requisitarPdfBoleto(url, extra = {}) {
    return axios.get(url, {
        responseType: 'arraybuffer', timeout: 12000, maxRedirects: 5,
        headers: HEADERS_DOWNLOAD_ASAAS, ...extra
    });
}

function erroPausado() {
    const e = new Error('Download do Asaas em pausa (o Asaas bloqueou há pouco).');
    e.code = 'ASAAS_PAUSADO';
    return e;
}

async function pdfBoletoAsaas(cob, { prazoAte } = {}) {
    const doCache = boletoEmCache(cob);
    if (doCache) return doCache;
    if (asaasRitmo.download.pausadaAte()) throw erroPausado();

    return asaasRitmo.download.rodar(async ({ semChamada }) => {
        // Enquanto esperava a vez, outro pode ter baixado — ou levado 403
        const agora = boletoEmCache(cob);
        if (agora) { semChamada(); return agora; }
        if (asaasRitmo.download.pausadaAte()) { semChamada(); throw erroPausado(); }

        try {
            const resp = await requisitarPdfBoleto(cob.boletoUrl);
            const buf = Buffer.from(resp.data);
            if (buf.slice(0, 5).toString() !== '%PDF-') throw new Error('o Asaas não devolveu um PDF');
            gravarCache(nomeCacheBoletoAsaas(cob), buf);
            return buf;
        } catch (e) {
            const st = e.response?.status;
            if (st === 403) asaasRitmo.download.pausar(PAUSA_403_MS);
            console.error(`[Impressão] Asaas recusou o download do boleto ${cob.asaasPaymentId} (${st || e.code || e.message})`);
            throw e;
        }
    }, { prazoAte });
}

// Os avisos do lote viajam num header HTTP (X-Lote-Erros), e o proxy recusa a resposta se o
// cabeçalho passar de poucos KB. Junta os avisos iguais e limita o tamanho total.
const MAX_HEADER_ERROS = 2500;
function compactarErros(erros) {
    const porMensagem = new Map();
    for (const e of erros) {
        const msg = String(e.erro || 'erro').slice(0, 140);
        if (!porMensagem.has(msg)) porMensagem.set(msg, new Set());
        porMensagem.get(msg).add(String(e.numero));
    }
    const grupos = [...porMensagem.entries()].map(([erro, nums]) => {
        const lista = [...nums];
        const resto = lista.length - 8;
        return { numero: lista.slice(0, 8).join(', ') + (resto > 0 ? ` e mais ${resto}` : ''), erro };
    });
    const tamanho = (l) => encodeURIComponent(JSON.stringify(l)).length;
    if (tamanho(grupos) <= MAX_HEADER_ERROS) return grupos;
    let cortados = 0;
    const aviso = () => ({ numero: 'Atenção', erro: `há mais ${cortados} aviso(s) — confira o PDF` });
    do { grupos.pop(); cortados++; } while (grupos.length && tamanho([...grupos, aviso()]) > MAX_HEADER_ERROS);
    return [...grupos, aviso()];
}

// Notas do app que saíram no layout ANTIGO do DANFE (gerador próprio) viram aviso na impressão (X-Lote-Erros).
// Duas causas, dois avisos: Focus indisponível (reimprimir depois resolve) × Focus sem o PDF daquela nota (não resolve).
// Cada texto fica abaixo do corte de 140 caracteres do compactarErros.
function avisosLayoutAntigo(ctx) {
    const semPdf = new Set(ctx?.layoutAntigoSemPdf || []);
    const foraDoAr = (ctx?.layoutAntigo || []).filter(r => !semPdf.has(r));
    const semPdfLista = (ctx?.layoutAntigo || []).filter(r => semPdf.has(r));
    return [
        ...foraDoAr.map(r => ({ numero: r, erro: `${foraDoAr.length} nota(s) saíram no layout antigo do DANFE (PDF da Focus indisponível) — reimprima depois` })),
        ...semPdfLista.map(r => ({ numero: r, erro: `${semPdfLista.length} nota(s) saíram no layout antigo do DANFE (a Focus não tem o PDF novo dessas notas)` })),
    ];
}

// Tempo máximo (desde o início do lote) para ainda baixar boleto: o proxy corta em 300s.
const ORCAMENTO_LOTE_MS = 180 * 1000;
const DANFE_ORCAMENTO_LOTE_MS = 90 * 1000; // parte do orçamento que a DANFE oficial da Focus pode gastar
const MSG_AINDA_BAIXANDO = 'boleto ainda baixando — imprima de novo em alguns minutos';
const MSG_BLOQUEADO = 'boleto Asaas não baixou (Asaas bloqueou o servidor) — imprima pelo botão do pedido';

// PDF da DANFE — do cache se já geramos antes (a NF-e não muda)
// XML da nota do app para o gerador próprio. Guardado no servidor → lê na hora. Senão ele vem da Focus (consulta + download,
// até 30 s cada): com a Focus fora do ar (já detectada neste lote) falha NA HORA em vez de gastar o tempo do lote nota a nota,
// e a espera de uma nota é limitada pelo que resta do orçamento. A nota fica como aviso; o resto do lote segue.
async function xmlDaNotaApp(xmlNfeService, nota, chaveLimpa, ctx) {
    const local = chaveLimpa ? xmlNfeService.lerXmlLocal(chaveLimpa) : null;
    if (local) return local;
    if (ctx?.focusFora) throw new Error('Focus indisponível e o XML desta nota não está guardado no servidor — imprima de novo mais tarde');
    const resta = ctx?.prazoAte ? Math.max(1000, ctx.prazoAte - Date.now()) : 12000;
    const limite = Math.min(12000, resta);
    let timer;
    const estouro = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('a Focus demorou demais para devolver o XML da nota'), { code: 'FOCUS_PRAZO' })), limite); });
    try {
        return await Promise.race([xmlNfeService.obterXmlNotaApp(nota.notaAppId), estouro]);
    } catch (e) {
        if (ctx && require('./danfePdfService').ehFalhaGeralFocus(e)) ctx.focusFora = true;
        throw e;
    } finally { clearTimeout(timer); }
}

// `ctx` (opcional) é o estado de UM lote: { prazoAte, focusFora, layoutAntigo: [rótulos], layoutAntigoSemPdf: [rótulos] }.
//  - focusFora: depois da 1ª falha geral da Focus (rede/timeout/5xx) as demais notas do lote nem tentam a rede;
//  - prazoAte: orçamento de tempo do lote (o proxy corta em 300 s) — esgotado, também não tenta a rede;
//  - layoutAntigo: notas do app que saíram pelo gerador próprio (sem o layout da NT 2026.010) — vira aviso;
//  - layoutAntigoSemPdf: subconjunto de layoutAntigo em que a Focus RESPONDEU mas não tem o PDF da nota (404/sem caminho/arquivo
//    inválido) — reimprimir não resolve, então o aviso é diferente do de "Focus indisponível".
async function pdfDanfe(pedido, ctx = null, rotulo = '') {
    const pedidoController = require('../controllers/pedidoController');
    const nota = await pedidoController._localizarNotaFiscal(pedido);
    const chaveLimpa = String(nota.chave_acesso || '').replace(/\D/g, '');
    const nome = `danfe-${chaveLimpa}.pdf`;
    // Nota emitida pelo APP (qualquer regime — NT 2026.010 vale para todas): DANFE oficial da Focus (cache próprio
    // `danfe-focus-<chave>.pdf`, com precedência sobre o antigo `danfe-<chave>.pdf`). Nunca lança; sem PDF (Focus fora do
    // ar, sem o arquivo) segue para o gerador próprio, SEM ler nem gravar `danfe-<chave>.pdf` (o layout velho não pode
    // continuar sendo servido nem ficar preso no cache). Nota do CA (era anterior): caminho de sempre.
    let semPdfOficial = false;
    let layoutAntigoDestaNota = false;
    let focusSemPdf = false;
    if (nota.origem === 'APP') {
        const oficial = await require('./danfePdfService').danfeOficialFocus({
            chave: chaveLimpa, notaAppId: nota.notaAppId,
            semRede: !!ctx?.focusFora, prazoAte: ctx?.prazoAte || 0,
        });
        if (oficial.pdf) return oficial.pdf;
        semPdfOficial = oficial.aplica;
        if (oficial.falhaGeral && ctx) ctx.focusFora = true;
        layoutAntigoDestaNota = !!oficial.aplica;
        focusSemPdf = !!oficial.semPdf;
    }
    const doCache = semPdfOficial ? null : lerCache(nome);
    if (doCache) return doCache;

    // Nota emitida pelo APP (Focus) não existe no CA — o XML vem da central xmlNfeService
    // (app → Focus; antiga → arquivo local do backup → API do CA como último recurso).
    const xmlNfeService = require('./xmlNfeService');
    const xml = nota.origem === 'APP'
        ? await xmlDaNotaApp(xmlNfeService, nota, chaveLimpa, ctx)
        : await xmlNfeService.obterXmlNotaCA(chaveLimpa);
    const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
    const pathLogo = path.join(__dirname, '../assets/logo-danfe.png');
    const doc = await gerarPDF(xml, fs.existsSync(pathLogo) ? { pathLogo } : {});
    const buf = await docParaBuffer(doc);
    // Sentinela: DANFE em mais de 1 folha é exceção (dados adicionais muito longos).
    // Se aparecer em série no log, alguma mudança estourou o layout de novo.
    const paginas = contarPaginasPdf(buf);
    if (paginas > 1) {
        console.warn(`[DANFE] NF ${nota.numero_nota || '?'} (chave ${nota.chave_acesso}) gerada com ${paginas} folhas — conferir dados adicionais/layout.`);
    }
    if (!semPdfOficial) gravarCache(nome, buf);
    // só conta como "layout antigo" a nota que de fato saiu (a que falhou por falta de XML já vira aviso próprio)
    if (layoutAntigoDestaNota && ctx) {
        const r = rotulo || `NF ${nota.numero_nota || '?'}`;
        ctx.layoutAntigo.push(r);
        if (focusSemPdf) (ctx.layoutAntigoSemPdf = ctx.layoutAntigoSemPdf || []).push(r);
    }
    return buf;
}

// Conta as páginas de um PDF (objetos /Type /Page)
function contarPaginasPdf(buf) {
    try {
        return (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    } catch (_) { return 0; }
}

// pdfkit doc → Buffer
function docParaBuffer(doc) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
}

async function carregarPedidos(pedidoIds) {
    const pedidos = await prisma.pedido.findMany({
        where: { id: { in: pedidoIds } },
        include: {
            cliente: {
                select: {
                    UUID: true, Nome: true, NomeFantasia: true, Documento: true,
                    // Quadro do cliente no recibo de conferência (especial/bonificação)
                    Telefone: true, Telefone_Celular: true, Telefone_Comercial: true,
                    End_Logradouro: true, End_Numero: true, End_Complemento: true,
                    End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true
                }
            },
            vendedor: { select: { nome: true } },
            itens: { include: { produto: { select: { nome: true } } } },
            // Número da NF-e no recibo da bonificação COM NOTA (09/2026).
            // `status`/`numero` bastam: o recibo só mostra a nota já AUTORIZADA.
            notasFiscaisApp: { select: { status: true, numero: true, tipo: true } }
        }
    });
    const mapa = new Map(pedidos.map(p => [p.id, p]));
    return pedidoIds.map(id => mapa.get(id)).filter(Boolean);
}

// Boletos ASAAS por pedido, em ordem de parcela.
// `apenasNaoPagos`: regra do dono — boleto quitado não entra na impressão.
async function boletosAsaasPorPedido(pedidoIds, apenasNaoPagos = false) {
    const cobrancas = await prisma.cobrancaAsaas.findMany({
        where: {
            pedidoId: { in: pedidoIds },
            tipo: 'BOLETO',
            // EXPIRADO = boleto VENCIDO, que continua ativo e pagável no Asaas —
            // não é "sem boleto" (senão a impressão em lote emitiria uma 2ª via duplicada)
            status: apenasNaoPagos ? { in: ['PENDENTE', 'EXPIRADO'] } : { in: ['PENDENTE', 'EXPIRADO', 'RECEBIDO'] }
        },
        include: { parcela: { select: { numeroParcela: true, dataVencimento: true } } },
        orderBy: { createdAt: 'asc' }
    });
    // Parcela mudou de vencimento depois da emissão (ex.: adiada no CA)? Realinha o
    // boleto no Asaas ANTES de imprimir — senão o PDF sai com a data velha.
    const diaSP = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    for (let i = 0; i < cobrancas.length; i++) {
        const c = cobrancas[i];
        if (c.status !== 'PENDENTE' || !c.parcela?.dataVencimento || !c.vencimento) continue;
        if (diaSP(c.vencimento) === diaSP(c.parcela.dataVencimento)) continue;
        try {
            const asaasService = require('./asaasService');
            const nova = await asaasService.sincronizarVencimentoBoleto(c.id);
            cobrancas[i] = { ...c, ...nova, parcela: c.parcela };
        } catch (_) { /* melhor esforço: imprime como está */ }
    }
    const porPedido = new Map();
    for (const c of cobrancas) {
        if (!porPedido.has(c.pedidoId)) porPedido.set(c.pedidoId, []);
        porPedido.get(c.pedidoId).push(c);
    }
    for (const lista of porPedido.values()) {
        lista.sort((a, b) => (a.parcela?.numeroParcela || 0) - (b.parcela?.numeroParcela || 0));
    }
    return porPedido;
}

/**
 * Boletos do CONTA AZUL de um pedido (consulta ao vivo) + atualiza o cache
 * `caBoletoStatus` do pedido (alimenta o check da pílula CA na lista).
 * Nunca lança. Devolve { boletos, erro }: em caso de falha na API do CA,
 * `erro` vem preenchido — quem chama NÃO deve concluir "não tem boleto".
 */
async function boletosCaDoPedido(pedido, { forcar = false } = {}) {
    if (!pedido?.idVendaContaAzul || pedido.especial || pedido.bonificacao) {
        return { boletos: [], erro: null, doCache: false };
    }

    // Conferência recente já serve (evita reconsultar o CA a cada impressão)
    if (!forcar && pedido.caBoletoVerificado && Array.isArray(pedido.caBoletos)) {
        const idadeMin = (Date.now() - new Date(pedido.caBoletoVerificado).getTime()) / 60000;
        if (idadeMin < CACHE_CHECAGEM_MIN) {
            return { boletos: pedido.caBoletos, erro: null, doCache: true };
        }
    }

    try {
        const dataVendaStr = new Date(pedido.dataVenda).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const boletos = await contaAzulService.buscarBoletosDaVenda(
            pedido.cliente.UUID, pedido.idVendaContaAzul, dataVendaStr
        );
        const status = boletos.length === 0
            ? 'SEM'
            : (boletos.every(b => b.pago) ? 'PAGO' : 'PENDENTE');
        await prisma.pedido.update({
            where: { id: pedido.id },
            data: { caBoletoStatus: status, caBoletoVerificado: new Date(), caBoletos: boletos }
        }).catch(() => { /* cache é melhor esforço */ });
        return { boletos, erro: null, doCache: false };
    } catch (e) {
        console.warn(`[Impressão lote] Falha ao consultar boletos do CA (pedido #${pedido.numero}):`, e.message);
        // Se temos uma conferência anterior, usamos ela em vez de dizer "sem boleto"
        if (Array.isArray(pedido.caBoletos) && pedido.caBoletos.length > 0) {
            return { boletos: pedido.caBoletos, erro: null, doCache: true };
        }
        return { boletos: [], erro: e.message, doCache: false };
    }
}

// Classifica UM pedido (com os boletos Asaas e do CA já em mãos).
// boleto: OK (tem boleto não pago em algum sistema) | PAGO (só quitado) |
//         SEM_BOLETO (conferido nos dois, não tem) | DESCONHECIDO (CA fora do ar) |
//         NAO_SE_APLICA (especial/bonificação/à vista)
function classificar(p, asaasDoPedido, caDoPedido, caErro, doCache = false) {
    const aPrazo = A_PRAZO(p);
    const asaasNaoPagos = asaasDoPedido.filter(c => ['PENDENTE', 'EXPIRADO'].includes(c.status));
    const caNaoPagos = caDoPedido.filter(b => !b.pago);
    const temAlgum = asaasDoPedido.length > 0 || caDoPedido.length > 0;

    let boleto = 'NAO_SE_APLICA';
    if (!p.especial && !p.bonificacao && aPrazo) {
        if (asaasNaoPagos.length > 0 || caNaoPagos.length > 0) boleto = 'OK';
        else if (temAlgum) boleto = 'PAGO'; // existe, mas quitado → não imprime
        else if (caErro) boleto = 'DESCONHECIDO'; // não deu p/ consultar o CA
        else boleto = 'SEM_BOLETO';
    }

    return {
        id: p.id,
        numero: p.numero,
        cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
        especial: p.especial,
        bonificacao: p.bonificacao,
        aPrazo,
        temNF: !!p.nfeChave || p.situacaoCA === 'FATURADO',
        boleto,
        boletosCA: caNaoPagos.length,
        boletosAsaas: asaasNaoPagos.length,
        caPago: caDoPedido.length > 0 && caNaoPagos.length === 0,
        asaasPago: asaasDoPedido.length > 0 && asaasNaoPagos.length === 0,
        caErro: caErro || null,
        doCache, // conferência veio do cache (não bateu no CA agora)
        valorTotal: (p.itens || []).reduce((s, i) => s + Number(i.valor) * Number(i.quantidade), 0) + Number(p.valorFrete || 0)
    };
}

const impressaoLoteService = {
    /**
     * Checagem prévia (alimenta a janela de opções no app). Aqui é o momento em que
     * o app CONSULTA O CA (regra do dono: "ao imprimir fazer a importação") — descobre
     * se há boleto no CA, grava o check no pedido e diz o que vai ser impresso.
     * boleto: OK (tem no CA e/ou Asaas, não pago) | PAGO | SEM_BOLETO | NAO_SE_APLICA
     */
    checar: async (pedidoIds) => {
        const pedidos = await carregarPedidos(pedidoIds);
        const asaas = await boletosAsaasPorPedido(pedidoIds);
        const saida = [];
        // Sequencial de propósito: não martelar a API do CA com várias consultas de uma vez
        for (const p of pedidos) {
            const { boletos, erro } = await boletosCaDoPedido(p);
            saida.push(classificar(p, asaas.get(p.id) || [], boletos, erro));
        }
        return saida;
    },

    /**
     * Checagem de UM pedido — o app chama em sequência, um por vez, mostrando o
     * progresso na tela (pedido do dono: consultar o CA de um em um, não em lote).
     */
    checarPedido: async (pedidoId, { forcar = false } = {}) => {
        const [pedido] = await carregarPedidos([pedidoId]);
        if (!pedido) throw new Error('Pedido não encontrado.');
        const asaas = await boletosAsaasPorPedido([pedidoId]);
        const { boletos, erro, doCache } = await boletosCaDoPedido(pedido, { forcar });
        return classificar(pedido, asaas.get(pedidoId) || [], boletos, erro, doCache);
    },

    /**
     * Gera o PDF do lote. Retorna { pdf: Buffer, erros: [{numero, erro}] }.
     * Pedido com problema (ex.: NF não encontrada) é PULADO e reportado.
     */
    gerar: async ({ pedidoIds = [], amostraIds = [], duasVias = true, incluirBoletos = true }) => {
        const prazoAte = Date.now() + impressaoLoteService.ORCAMENTO_LOTE_MS;
        const pedidos = await carregarPedidos(pedidoIds);
        // Só boletos NÃO pagos entram na impressão (regra do dono)
        const boletos = incluirBoletos ? await boletosAsaasPorPedido(pedidoIds, true) : new Map();
        const saida = await PDFDocument.create();
        const erros = [];
        let asaasBloqueado = false; // 403 do Asaas: não insiste nos demais boletos do lote
        // Estado da DANFE oficial da Focus neste lote (ver `pdfDanfe`): a Focus fora do ar nunca pode travar nem derrubar o lote
        // A DANFE só gasta rede até `DANFE_ORCAMENTO_LOTE_MS` do início (o resto do orçamento fica para os boletos); passado
        // isso, as notas sem cache vão direto ao gerador próprio (milissegundos) e o lote termina dentro do corte do proxy.
        const ctxDanfe = { prazoAte: Math.min(prazoAte, Date.now() + impressaoLoteService.DANFE_ORCAMENTO_LOTE_MS), focusFora: false, layoutAntigo: [], layoutAntigoSemPdf: [] };

        const anexar = async (bytes, vezes = 1) => {
            const origem = await PDFDocument.load(bytes);
            const indices = origem.getPageIndices();
            for (let v = 0; v < vezes; v++) {
                const paginas = await saida.copyPages(origem, indices);
                paginas.forEach(pg => saida.addPage(pg));
            }
        };

        for (const pedido of pedidos) {
            const rotulo = `${pedido.especial ? 'ZZ#' : '#'}${pedido.numero ?? '?'}`;
            try {
                // Especial e bonificação não têm NF — saem como recibo de conferência
                // (mesmo layout aprovado, sem a marca Hardt; bonificação com prefixo BN#)
                if (pedido.especial || pedido.bonificacao) {
                    const recibo = await gerarReciboEspecial(pedido);
                    await anexar(recibo, duasVias ? 2 : 1);
                    continue;
                }

                // DANFE (do cache em disco quando já gerada antes)
                const danfeBuf = await pdfDanfe(pedido, ctxDanfe, rotulo);
                await anexar(danfeBuf, duasVias ? 2 : 1);

                // Boleto(s) na sequência — CA primeiro, depois Asaas; sempre em ordem de parcela.
                // Quitados ficam de fora (regra do dono).
                if (incluirBoletos) {
                    // ── Boletos do Conta Azul (PDF público da fatura) ──
                    const { boletos: boletosCA, erro: caErro } = await boletosCaDoPedido(pedido);
                    if (caErro) {
                        erros.push({ numero: rotulo, erro: `não consegui consultar os boletos (${caErro})` });
                    }
                    for (const b of boletosCA.filter(x => !x.pago)) {
                        try {
                            const pdfCA = await pdfBoletoCA(b.id); // cache em disco
                            await anexar(pdfCA, 1);
                        } catch (e) {
                            erros.push({ numero: rotulo, erro: `boleto não baixou (${e.message})` });
                        }
                    }
                    // ── Boletos do Asaas ──
                    for (const cob of (boletos.get(pedido.id) || [])) {
                        if (!cob.boletoUrl) continue;
                        try {
                            // Cache ANTES de qualquer bloqueio: boleto já baixado entra sempre
                            let pdfBoleto = boletoEmCache(cob);
                            if (!pdfBoleto) {
                                if (asaasBloqueado) { erros.push({ numero: rotulo, erro: MSG_BLOQUEADO }); continue; }
                                if (Date.now() >= prazoAte) { erros.push({ numero: rotulo, erro: MSG_AINDA_BAIXANDO }); continue; }
                                pdfBoleto = await pdfBoletoAsaas(cob, { prazoAte });
                            }
                            await anexar(pdfBoleto, 1);
                        } catch (e) {
                            if (e.response?.status === 403 || e.code === 'ASAAS_PAUSADO') {
                                asaasBloqueado = true;
                                erros.push({ numero: rotulo, erro: MSG_BLOQUEADO });
                            } else if (e.code === 'SEM_TEMPO') {
                                erros.push({ numero: rotulo, erro: MSG_AINDA_BAIXANDO });
                            } else {
                                erros.push({ numero: rotulo, erro: `boleto Asaas não baixou (${e.message}) — imprima pelo botão do pedido` });
                            }
                        }
                    }
                }
            } catch (e) {
                erros.push({ numero: rotulo, erro: e.message });
            }
        }

        // ── Amostras (AM#): recibo de conferência sem valores ──
        if (amostraIds.length) {
            const amostras = await prisma.amostra.findMany({
                where: { id: { in: amostraIds } },
                include: {
                    cliente: {
                        select: {
                            Nome: true, NomeFantasia: true, Documento: true,
                            // Quadro do cliente no recibo de conferência da amostra
                            Telefone: true, Telefone_Celular: true, Telefone_Comercial: true,
                            End_Logradouro: true, End_Numero: true, End_Complemento: true,
                            End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true
                        }
                    },
                    lead: { select: { nomeEstabelecimento: true } },
                    solicitadoPor: { select: { nome: true } },
                    itens: { include: { produto: { select: { nome: true } } } }
                }
            });
            const mapaAm = new Map(amostras.map(a => [a.id, a]));
            for (const id of amostraIds) {
                const amostra = mapaAm.get(id);
                if (!amostra) continue;
                try {
                    const recibo = await gerarReciboAmostra(amostra);
                    await anexar(recibo, duasVias ? 2 : 1);
                } catch (e) {
                    erros.push({ numero: `AM#${amostra.numero}`, erro: e.message });
                }
            }
        }

        erros.push(...avisosLayoutAntigo(ctxDanfe));
        const avisos = compactarErros(erros);
        if (saida.getPageCount() === 0) {
            const err = new Error(`Nada para imprimir: ${avisos.map(e => `${e.numero}: ${e.erro}`).join(' | ') || 'nenhum pedido válido'}`);
            err.statusCode = 400;
            throw err;
        }

        const pdf = Buffer.from(await saida.save());
        return { pdf, erros: avisos, paginas: saida.getPageCount() };
    }
};

// Usados pelo boleto automático (boletoAutoService), pela rota de diagnóstico e pelos testes
Object.assign(impressaoLoteService, {
    A_PRAZO,
    pdfBoletoAsaas,
    boletoEmCache,
    nomeCacheBoletoAsaas,
    requisitarPdfBoleto,
    compactarErros,
    avisosLayoutAntigo,
    pdfDanfe,
    DIR_CACHE,
    ORCAMENTO_LOTE_MS,
    DANFE_ORCAMENTO_LOTE_MS
});

module.exports = impressaoLoteService;
