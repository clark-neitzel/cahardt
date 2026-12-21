// Guarda e serve os XMLs das NF-e — tanto as antigas do Conta Azul (backup local antes
// do CA cortar o acesso de vez) quanto as novas emitidas pelo app via Focus NFe.
// Arquivos em backend/uploads/xml-nfe (VOLUME persistido — regra do projeto: ../uploads).
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const { numeroPedidoDoInfCpl } = require('../utils/infoComplementarNfe');

const DIR = path.join(__dirname, '../uploads/xml-nfe');

function caminhoLocal(chave) {
    return path.join(DIR, `${String(chave).replace(/\D/g, '')}.xml`);
}

// Grava em arquivo temporário e renomeia: quem lê nunca pega um XML pela metade (mesmo padrão do cache do DANFE).
function salvarLocal(chave, xml) {
    const destino = caminhoLocal(chave);
    const temporario = `${destino}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(temporario, xml, 'utf8');
        fs.renameSync(temporario, destino);
    } catch (e) {
        try { fs.unlinkSync(temporario); } catch (_) { /* pode nem ter sido criado */ }
        console.error('[XmlNfe] Falha ao salvar XML local:', e.message);
    }
}

// XML inteiro = termina no fechamento do elemento raiz. Arquivo cortado (disco cheio, processo morto no meio da gravação)
// NÃO pode valer como "guardado" para sempre. Aceita os fechamentos de documento fiscal que esta pasta pode ter:
// nota autorizada (nfeProc), NFe sem protocolo, evento (procEventoNFe) e CT-e (cteProc/CTe).
const FECHAMENTO_XML_COMPLETO = /<\/(nfeProc|NFe|procEventoNFe|cteProc|CTe)>\s*$/;
function xmlCompleto(xml) {
    return typeof xml === 'string' && FECHAMENTO_XML_COMPLETO.test(xml);
}

/**
 * XML já gravado no volume local (backend/uploads/xml-nfe), SEM rede.
 * Devolve a string do XML ou `null` se o arquivo não existir/não puder ser lido.
 * Usado pela emissão da NF-e de devolução para descobrir o nItem de cada item na
 * nota de origem sem depender da API do Conta Azul (rede/token) dentro do clique
 * que registra a devolução no Caixa.
 */
function lerXmlLocal(chave) {
    try {
        const arq = caminhoLocal(chave);
        if (!fs.existsSync(arq)) return null;
        const xml = fs.readFileSync(arq, 'utf8');
        if (xmlCompleto(xml)) return xml;
        if (xml && xml.trim()) console.warn(`[XmlNfe] XML local incompleto (${path.basename(arq)}) — tratado como inexistente; será baixado de novo.`);
        return null;
    } catch (e) {
        console.error('[XmlNfe] Falha ao ler XML local:', e.message);
        return null;
    }
}

/** XML de nota antiga do CA: arquivo local primeiro; senão busca no CA e guarda. */
async function obterXmlNotaCA(chave) {
    const arq = caminhoLocal(chave);
    if (fs.existsSync(arq)) return fs.readFileSync(arq, 'utf8');
    const contaAzulService = require('./contaAzulService');
    const xml = await contaAzulService.buscarXmlNotaFiscal(chave);
    salvarLocal(chave, xml);
    return xml;
}

/** XML de nota emitida pelo app: arquivo local primeiro; senão baixa da Focus e guarda. */
async function obterXmlNotaApp(notaAppId) {
    const nota = await prisma.notaFiscalApp.findUnique({ where: { id: notaAppId } });
    if (!nota) throw new Error('Nota do app não encontrada.');
    if (nota.chave) {
        const local = lerXmlLocal(nota.chave); // arquivo cortado conta como inexistente → baixa de novo e sobrescreve
        if (local) return local;
    }
    const focusNfe = require('./focusNfeService');
    let caminho = nota.caminhoXml;
    if (!caminho) {
        const { data } = await focusNfe.consultar(nota.ref);
        caminho = data?.caminho_xml_nota_fiscal;
        if (!caminho) throw new Error('XML ainda não disponível na Focus.');
    }
    const xml = (await focusNfe.baixarArquivo(caminho)).toString('utf8');
    if (nota.chave) salvarLocal(nota.chave, xml);
    return xml;
}

/**
 * Guarda no volume o XML de uma nota do app JÁ AUTORIZADA, sem ninguém precisar abri-la (chamado por
 * `focusNfeEmissaoService.guardarArquivosFiscais`). Idempotente: se o arquivo já existe, não baixa de novo.
 * Existe para a impressão em lote funcionar com a Focus fora do ar (o gerador próprio precisa do XML).
 * LANÇA em caso de falha — o chamador (best-effort) captura. Devolve 'ja-existia' | 'guardado'.
 */
async function guardarXmlNotaApp(nota, { timeoutMs = 20000 } = {}) {
    const chave = String(nota?.chave || '').replace(/\D/g, '');
    if (chave.length !== 44) throw new Error('nota sem chave de 44 dígitos');
    if (lerXmlLocal(chave)) return 'ja-existia';
    const focusNfe = require('./focusNfeService');
    let caminho = nota.caminhoXml;
    if (!caminho) {
        const { httpStatus, data } = await focusNfe.consultar(nota.ref);
        if (httpStatus >= 400) throw new Error(`consulta à Focus: HTTP ${httpStatus}`);
        caminho = data?.caminho_xml_nota_fiscal;
        if (!caminho) throw new Error('XML ainda não disponível na Focus');
    }
    const xml = (await focusNfe.baixarArquivo(caminho, { timeoutMs })).toString('utf8');
    if (!/<(nfeProc|NFe)[\s>]/.test(xml)) throw new Error('o arquivo baixado não é um XML de NF-e');
    if (!xmlCompleto(xml)) throw new Error('o XML baixado veio incompleto (cortado)');
    salvarLocal(chave, xml);
    return lerXmlLocal(chave) ? 'guardado' : (() => { throw new Error('não consegui gravar o XML no disco'); })();
}

// ── Vincular XML ao pedido: o infCpl das notas do app/CA diz "Pedido #N" (notas antigas: "Referente ao pedido #N") ──
// Preenche pedido.nfeChave/nfeNumero dos pedidos que o app não sabia que já tinham nota
// (o CA só era consultado quando alguém imprimia a DANFE). Evita emissão em dobro.
async function vincularXmlAoPedido(chave, xml) {
    try {
        if (!xml.includes('<CNPJ>08766459000102</CNPJ>')) return false; // não é nota nossa
        const numeroPedido = numeroPedidoDoInfCpl(xml); // aceita '#', LF e barra+n antes de "Pedido" (utils/infoComplementarNfe.js)
        const mNum = xml.match(/<nNF>(\d+)<\/nNF>/);
        const mTpNF = xml.match(/<tpNF>(\d)<\/tpNF>/);
        if (numeroPedido === null || !mNum) return false;
        if (mTpNF && mTpNF[1] === '0') return false; // nota de ENTRADA (devolução) não é a nota da venda
        const atualizados = await prisma.pedido.updateMany({
            where: { numero: numeroPedido, nfeChave: null },
            data: { nfeChave: String(chave).replace(/\D/g, ''), nfeNumero: parseInt(mNum[1], 10), nfeConsultadoEm: new Date() },
        });
        return atualizados.count > 0;
    } catch (e) {
        console.error('[XmlNfe] Falha ao vincular XML ao pedido:', e.message);
        return false;
    }
}

/** Passa por todos os XMLs já baixados vinculando aos pedidos sem chave. */
async function vincularXmlsBaixados() {
    let arquivos = [];
    try { arquivos = fs.readdirSync(DIR).filter(n => n.endsWith('.xml')); } catch { return { arquivos: 0, vinculados: 0 }; }
    let vinculados = 0;
    for (const arq of arquivos) {
        const chave = arq.replace('.xml', '');
        const xml = fs.readFileSync(path.join(DIR, arq), 'utf8');
        if (await vincularXmlAoPedido(chave, xml)) vinculados++;
    }
    return { arquivos: arquivos.length, vinculados };
}

// ── Backup em massa dos XMLs do CA (roda em segundo plano; sequencial e educado) ──
const backup = { rodando: false, baixados: 0, jaExistiam: 0, erros: 0, periodoAtual: null, terminou: null };

async function backupXmlsCA(meses = 24) {
    if (backup.rodando) return backup;
    Object.assign(backup, { rodando: true, baixados: 0, jaExistiam: 0, erros: 0, periodoAtual: null, terminou: null });
    const contaAzulService = require('./contaAzulService');
    const fmt = (d) => d.toISOString().split('T')[0];
    (async () => {
        try {
            // janelas de 7 dias (limite da API do CA), de hoje para trás
            let fim = new Date(Date.now() + 24 * 3600 * 1000);
            const limite = new Date(Date.now() - meses * 30 * 24 * 3600 * 1000);
            while (fim > limite) {
                const ini = new Date(fim.getTime() - 6 * 24 * 3600 * 1000);
                backup.periodoAtual = `${fmt(ini)} a ${fmt(fim)}`;
                try {
                    // TODAS as páginas — a listagem simples devolve só 10 e deixava XML para trás
                    const itens = await contaAzulService.listarNotasFiscaisTodas({ dataInicial: fmt(ini), dataFinal: fmt(fim) });
                    for (const n of itens || []) {
                        const chave = n.chave_acesso;
                        if (!chave) continue;
                        if (fs.existsSync(caminhoLocal(chave))) { backup.jaExistiam++; continue; }
                        try {
                            const xml = await contaAzulService.buscarXmlNotaFiscal(chave);
                            salvarLocal(chave, xml);
                            await vincularXmlAoPedido(chave, xml); // marca o pedido como "já tem nota do CA"
                            backup.baixados++;
                            await new Promise(r => setTimeout(r, 400)); // não martelar a API do CA
                        } catch (e) {
                            backup.erros++;
                            console.error(`[XmlNfe] Backup: falha na chave ${chave}:`, e.message);
                        }
                    }
                } catch (e) {
                    backup.erros++;
                    console.error(`[XmlNfe] Backup: falha no período ${backup.periodoAtual}:`, e.message);
                }
                // Janela seguinte COMEÇA no dia inicial desta (sobreposição de 1 dia):
                // o CA trata data_final como 00:00 — nota emitida no dia da fronteira
                // depois da meia-noite caía no vão entre janelas (caso NF 84487, 06/07 14:42).
                // O existsSync torna a sobreposição gratuita.
                fim = ini;
            }
        } finally {
            backup.rodando = false;
            backup.terminou = new Date().toISOString();
        }
    })();
    return backup;
}

function backupStatus() {
    let arquivos = 0;
    try { arquivos = fs.readdirSync(DIR).length; } catch { /* pasta ainda não existe */ }
    return { ...backup, arquivosNoDisco: arquivos };
}

module.exports = { obterXmlNotaCA, obterXmlNotaApp, guardarXmlNotaApp, lerXmlLocal, salvarLocal, xmlCompleto, backupXmlsCA, backupStatus, vincularXmlAoPedido, vincularXmlsBaixados };
