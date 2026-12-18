/**
 * CANHOTO DA NOTA FISCAL — o cérebro do módulo.
 *
 * O canhoto assinado é a prova de entrega: sem ele não há protesto nem defesa numa
 * discussão com o cliente. Toda NF-e de venda autorizada nasce aqui esperando o papel
 * voltar; o escritório bipa o código de barras da DANFE e a nota anda:
 *
 *   AGUARDANDO (na rua)  →  RECEBIDO (bipado no caixa)  →  ARQUIVADO (na pasta do mês)
 *   DESCONHECIDO (mutirão: já foi emitida antes de o módulo existir)
 *   SEM_ASSINATURA (o papel voltou em branco — está no arquivo, mas não serve de prova)
 *   SEM_CANHOTO (liberado com motivo fechado + senha — Pedaço 2)
 *
 * REGRAS QUE NÃO PODEM SER QUEBRADAS
 * 1. A identidade é a `chave` de 44 dígitos, `@unique` no banco. O bipe repetido é
 *    idempotente por construção do banco, não por `if` no código.
 * 2. Nada aqui pode derrubar a emissão de NF-e: o gancho em `focusNfeEmissaoService`
 *    é best-effort, fora de qualquer transação, e todo erro é engolido com log.
 * 3. Escopo: pedido `especial`, `bonificacao`, `cancelado`, `statusEnvio: 'EXCLUIDO'`
 *    (ou situação CANCELADO/EXCLUIDO da era Conta Azul) e nota de HOMOLOGAÇÃO
 *    NUNCA geram canhoto.
 * 4. Bipe que não acha nada devolve `{ ok:false, motivo }` — nunca exceção, nunca 500.
 *    O mutirão é feito por gente com um maço de papel na mão; erro vermelho a cada
 *    folha desconhecida faria a equipe desistir.
 */

const prisma = require('../config/database');
const { limpar, dvValido, numeroDaChave, serieDaChave, competenciaDaChave, interpretarBipe } = require('../utils/chaveNfe');
const canhotoConfig = require('../config/canhotoConfig');

// ── Constantes de domínio ────────────────────────────────────────────────────
const STATUS = {
    AGUARDANDO: 'AGUARDANDO',       // ⏳ na rua com o motorista
    DESCONHECIDO: 'DESCONHECIDO',   // ? nota anterior ao módulo (entra pelo mutirão/backfill)
    RECEBIDO: 'RECEBIDO',           // ✓ bipado no escritório
    ARQUIVADO: 'ARQUIVADO',         // 🗄 guardado na pasta do mês (estado final)
    SEM_ASSINATURA: 'SEM_ASSINATURA', // ✎ papel no arquivo, canhoto em branco
    SEM_CANHOTO: 'SEM_CANHOTO',     // ✕ liberado com justificativa + senha (Pedaço 2)
};

/** Estados em que o papel já está no escritório (não pendem mais no caixa). */
const RESOLVIDOS = [STATUS.RECEBIDO, STATUS.ARQUIVADO, STATUS.SEM_ASSINATURA, STATUS.SEM_CANHOTO];

/** Estados em que ninguém mexeu ainda (nada a desfazer). */
const PENDENTES = [STATUS.AGUARDANDO, STATUS.DESCONHECIDO];

/** Estados em que a folha já está guardada na pasta do mês. */
const NO_ARQUIVO = [STATUS.ARQUIVADO, STATUS.SEM_ASSINATURA];

/**
 * "Bipar esta nota NESTE contexto mudaria alguma coisa?" — o `jaNoAlvo` do bipe, numa
 * função só.
 *
 * Mora aqui, e não dentro do `bipar`, porque DUAS coisas dependem dele e precisam
 * concordar sempre: o próprio bipe (que decide se dá o passo) e o texto que explica à
 * pessoa se vale a pena bipar de novo. Enquanto isto era uma cópia literal da lista
 * `[ARQUIVADO, SEM_ASSINATURA]`, o segundo ramo (o do Caixa) ficava de fora — e bastaria
 * alguém ligar o bipe do Caixa para uma nota RECEBIDA receber "bipe a folha outra vez"
 * numa tela em que bipar não faz nada. Em silêncio, que é o pior jeito de errar.
 *
 * `mutirao` = bipando a pasta do mês (alvo ARQUIVADO) — o único bipe que existe na tela.
 * `false` = bipe do Caixa na volta do motorista (alvo RECEBIDO): o backend sabe fazer,
 * nenhuma tela chama hoje, e o card do Caixa foi DISPENSADO pelo dono (08/2026).
 */
function bipeJaNoAlvo(status, mutirao) {
    const alvo = mutirao ? STATUS.ARQUIVADO : STATUS.RECEBIDO;
    return status === alvo
        || (mutirao && NO_ARQUIVO.includes(status))
        // No Caixa, qualquer papel que já está no escritório é "já recebido" — menos o
        // liberado sem canhoto, que pode reaparecer e voltar para a fila do bem.
        || (!mutirao && RESOLVIDOS.includes(status) && status !== STATUS.SEM_CANHOTO);
}

/**
 * Para onde o Desfazer PODE devolver uma nota.
 * `SEM_CANHOTO` está fora de propósito: é o estado da liberação com motivo fechado +
 * senha, que NADA no sistema cria hoje (e o card do Caixa que o criaria foi dispensado
 * pelo dono) — voltar para ele deixaria a nota num estado que ninguém sabe produzir.
 */
const DESTINOS_DESFAZER = [STATUS.AGUARDANDO, STATUS.DESCONHECIDO, STATUS.RECEBIDO, STATUS.ARQUIVADO, STATUS.SEM_ASSINATURA];

/** Rótulo humano do status (espelha a aba, sem os emojis). */
const ROTULOS = {
    [STATUS.AGUARDANDO]: 'Na rua',
    [STATUS.DESCONHECIDO]: 'Estado desconhecido',
    [STATUS.RECEBIDO]: 'Recebido',
    [STATUS.ARQUIVADO]: 'Arquivado',
    [STATUS.SEM_ASSINATURA]: 'Sem assinatura',
    [STATUS.SEM_CANHOTO]: 'Sem canhoto',
};
const rotuloDe = (s) => ROTULOS[s] || String(s || '—');

/** Motivos FECHADOS da liberação sem canhoto (espelhados no front — Pedaço 2). */
const MOTIVOS_LIBERACAO = ['CLIENTE_FICOU_COM_VIA', 'SEM_QUEM_ASSINASSE', 'EXTRAVIADO_DANIFICADO', 'VOLTA_AMANHA'];

const ORIGENS_BIPE = ['LEITOR', 'CAMERA', 'NUMERO', 'MUTIRAO'];

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// ── Helpers de data / pasta ──────────────────────────────────────────────────
// A competência (e portanto a pasta física) é sempre calculada no fuso de Brasília:
// nota emitida às 21h de 31/07 não pode cair na pasta de agosto por causa do UTC.
const isoBrasilia = (data) => new Date(data).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const competenciaDe = (data) => isoBrasilia(data).slice(0, 7);
const pastaDe = (competencia) => {
    const [ano, mes] = String(competencia).split('-');
    const nome = MESES[Number(mes) - 1];
    return nome ? `Notas Emitidas ${nome} ${ano}` : `Notas Emitidas ${competencia}`;
};
/** '2026-08' → 'agosto/2026' (para caber no meio de uma frase). */
const mesPorExtenso = (competencia) => {
    const [ano, mes] = String(competencia || '').split('-');
    const nome = MESES[Number(mes) - 1];
    return nome ? `${nome.toLowerCase()}/${ano}` : String(competencia || '');
};
const inicioDoDia = (d) => new Date(`${d}T00:00:00-03:00`);
const fimDoDia = (d) => new Date(`${d}T23:59:59.999-03:00`);
const diasDesde = (data) => (data ? Math.floor((Date.now() - new Date(data).getTime()) / 86400000) : null);

/** Pedido que pode ter canhoto? (escopo do módulo — ver regra 3 do cabeçalho) */
function pedidoElegivel(p) {
    if (!p) return false;
    if (p.especial || p.cancelado) return false;
    // Bonificação COM NOTA (09/2026) entra no controle de canhotos como qualquer venda
    // (decisão do dono: a mercadoria foi entregue, o papel assinado volta e é bipado).
    // A BN# "sem nota" continua fora — não existe DANFE para assinar.
    // `nfBonificacao` precisa vir carregado: os chamadores usam `include: INCLUDE_PEDIDO`,
    // que traz todos os escalares do Pedido. Se alguém trocar por um `select` sem o campo,
    // ele chega `undefined` e a bonificação passa a ser tratada como "SEM nota" — ou seja,
    // some do controle de canhotos. Falha para o lado seguro (nunca cobra papel que não
    // existe), mas esconde o canhoto da BN# que deveria voltar: não trocar por `select`.
    if (p.bonificacao && !p.nfBonificacao) return false;
    if (p.statusEnvio === 'EXCLUIDO') return false;
    if (p.situacaoCA && ['CANCELADO', 'EXCLUIDO'].includes(p.situacaoCA)) return false;
    return true;
}

/** Total do pedido a partir dos itens (Pedido não guarda valor total). */
function totalDoPedido(pedido) {
    if (!Array.isArray(pedido?.itens)) return null;
    const t = pedido.itens.reduce((s, i) => s + Math.round(Number(i.quantidade) * Number(i.valor) * 100) / 100, 0);
    return Math.round(t * 100) / 100;
}

const INCLUDE_PEDIDO = {
    cliente: { select: { Nome: true } },
    itens: { select: { quantidade: true, valor: true } },
    embarque: { select: { id: true, dataSaida: true, responsavelId: true, responsavel: { select: { nome: true } } } },
};

/**
 * Monta a linha do canhoto a partir do pedido + dados da nota. Não toca no banco.
 *
 * A COMPETÊNCIA (e portanto a PASTA FÍSICA) sai do AAMM da PRÓPRIA CHAVE, não da data
 * que temos em mãos. É de graça (a chave já está aqui) e é a única fonte certa:
 *   - `Pedido.dataVenda` é a data de ENTREGA — nota emitida em 31/07 para entregar
 *     01/08 iria para a pasta de Agosto, mas o papel está na pasta de Julho;
 *   - `NotaFiscalApp.criadoEm` é o da 1ª tentativa — nota rejeitada em 31/07 e
 *     reemitida em 01/08 reaproveita a mesma linha e iria para Julho.
 * `emitidaEm` continua sendo a data usada nos filtros de período; só a pasta muda de fonte.
 */
function montarDados({ chave, numero, serie, origem, tipo, pedido, notaAppId, emitidaEm }) {
    const competencia = competenciaDaChave(chave) || competenciaDe(emitidaEm);
    const ehDevolucao = (tipo || 'VENDA') === 'DEVOLUCAO';
    return {
        chave,
        numero: numero ?? numeroDaChave(chave),
        serie: serie ?? serieDaChave(chave),
        origem,
        tipo: tipo || 'VENDA',
        pedidoId: pedido.id,
        notaAppId: notaAppId || null,
        clienteNome: pedido.cliente?.Nome || null,
        // Devolução: o total do PEDIDO não é o valor da nota de devolução — mostrar
        // aquele número na lista enganaria quem confere. Melhor não mostrar valor.
        valorTotal: ehDevolucao ? null : totalDoPedido(pedido),
        emitidaEm: new Date(emitidaEm),
        competencia,
        pastaFisica: pastaDe(competencia),
        embarqueId: pedido.embarque?.id || null,
        motoristaId: pedido.embarque?.responsavelId || null,
        motoristaNome: pedido.embarque?.responsavel?.nome || null,
        saiuEm: pedido.embarque?.dataSaida || null,
    };
}

/**
 * Grava (ou completa) a linha do canhoto.
 * O `update` NUNCA mexe no `status` — quem manda no status é o bipe/liberação.
 * Ele só preenche o que pode ter chegado depois (número, embarque, vínculo com a nota).
 */
async function gravar(dados, statusInicial) {
    const { chave, ...resto } = dados;
    const update = {
        numero: resto.numero,
        serie: resto.serie,
        // só preenche o vínculo — nunca apaga um já existente
        ...(resto.notaAppId ? { notaAppId: resto.notaAppId } : {}),
        clienteNome: resto.clienteNome,
        valorTotal: resto.valorTotal,
        competencia: resto.competencia,
        pastaFisica: resto.pastaFisica,
        embarqueId: resto.embarqueId,
        motoristaId: resto.motoristaId,
        motoristaNome: resto.motoristaNome,
        saiuEm: resto.saiuEm,
    };
    try {
        return await prisma.canhotoNota.upsert({
            where: { chave },
            create: { chave, ...resto, status: statusInicial },
            update,
        });
    } catch (e) {
        // P2002 = duas pessoas bipando a MESMA chave nova no mesmo instante (mutirão a
        // quatro mãos). O `upsert` do Prisma não é atômico: os dois veem "não existe" e
        // os dois tentam criar. Quem perde a corrida relê e segue — jamais erro vermelho
        // na tela de quem está com o maço de papel na mão.
        if (e?.code === 'P2002') {
            const existente = await prisma.canhotoNota.findUnique({ where: { chave } });
            if (existente) return prisma.canhotoNota.update({ where: { chave }, data: update });
        }
        throw e;
    }
}

/**
 * PONTO ÚNICO do "de onde a nota veio" — todo passo dado por PESSOA (bipe, arquivar,
 * "veio sem assinatura") mistura isto no `data` do update.
 *
 * Faz duas coisas, sempre juntas:
 *   1. grava `statusAnterior` = o estado que a nota tinha antes deste passo — é para
 *      ali que o Desfazer devolve;
 *   2. apaga o carimbo do Desfazer — é isso que libera UM novo Desfazer depois de
 *      cada passo (o Desfazer é de um nível só, não é histórico).
 *
 * Nada automático (gancho da emissão, backfill, auto-cura) passa por aqui: o Desfazer
 * existe para corrigir o erro de quem está com o papel na mão, não para reverter o
 * que o sistema montou sozinho.
 */
const passoDePessoa = (statusAtual) => ({
    statusAnterior: statusAtual,
    desfeitoEm: null,
    desfeitoPorId: null,
    desfeitoPorNome: null,
});

// ── Registro ─────────────────────────────────────────────────────────────────

/**
 * "Na rua" (AGUARDANDO) só existe para nota de VENDA.
 *
 * A DANFE da nota de DEVOLUÇÃO é impressa no escritório, no momento em que a devolução
 * é registrada — ela nunca sai com motorista para alguém assinar (é nota de ENTRADA, e
 * o próprio schema diz: "devolução só arquiva, nunca pede assinatura"). Nascendo
 * AGUARDANDO ela entrava na tarja vermelha de "não volta há 3 dias" e no chip vermelho
 * de dias da lista — poluindo justamente o alerta que precisa ser levado a sério.
 *
 * Vira DESCONHECIDO, que é a verdade: ninguém sabe se aquele papel foi para a pasta.
 * Ela continua contando em `devolucaoAReimprimir` (que inclui DESCONHECIDO), continua
 * aparecendo na lista com o botão "Reimprimir DANFE", e some do alerta de "na rua".
 */
const semNaRua = (tipo, status) => (
    tipo === 'DEVOLUCAO' && status === STATUS.AGUARDANDO ? STATUS.DESCONHECIDO : status
);

/**
 * O mês corrente (competência de Brasília), lembrado por 1 minuto.
 *
 * `competenciaDe` usa `Intl` para acertar o fuso; sem esta memória ele rodaria uma vez
 * POR LINHA da lista (até 2000 por carga da aba) para dar sempre a mesma resposta.
 * Nome propositalmente diferente de qualquer variável local — ver o cuidado abaixo.
 */
let _competenciaCorrente = { valor: null, em: 0 };
function competenciaCorrente() {
    if (!_competenciaCorrente.valor || Date.now() - _competenciaCorrente.em > 60000) {
        _competenciaCorrente = { valor: competenciaDe(new Date()), em: Date.now() };
    }
    return _competenciaCorrente.valor;
}

/**
 * "Esta nota está mesmo na rua?" — critério ÚNICO de nascer AGUARDANDO: é do mês
 * corrente E saiu num embarque.
 *
 * Vive aqui, num lugar só, porque duas partes distantes dependem dele: o `backfill`
 * (que decide como a linha NASCE) e o `estadoDeNascimento` (que decide para onde o
 * Desfazer devolve uma linha antiga, sem estado anterior gravado). Se cada um tivesse
 * a sua cópia, mudar o critério faria o Desfazer divergir do nascimento **em silêncio**.
 */
const nasceNaRua = (linha) => linha.competencia === competenciaCorrente() && !!linha.saiuEm;

/**
 * Registra o canhoto de uma NF-e emitida pelo APP (Focus).
 * Chamado pelo gancho best-effort de `focusNfeEmissaoService` e pelo backfill.
 * Devolve `null` (sem lançar) quando a nota está fora do escopo.
 */
async function registrarDeNotaApp(nota, { statusInicial = STATUS.AGUARDANDO } = {}) {
    if (!nota || nota.status !== 'AUTORIZADO') return null;
    if (nota.ambiente !== 'producao') return null; // homologação nunca gera canhoto
    if (!nota.pedidoId) return null; // sem pedido (devolução a fornecedor) não há canhoto a controlar
    const chave = limpar(nota.chave);
    if (chave.length !== 44) return null;

    const pedido = await prisma.pedido.findUnique({ where: { id: nota.pedidoId }, include: INCLUDE_PEDIDO });
    if (!pedidoElegivel(pedido)) return null;

    const dados = montarDados({
        chave,
        numero: nota.numero ?? undefined,
        serie: nota.serie ?? undefined,
        origem: 'APP',
        tipo: nota.tipo || 'VENDA',
        pedido,
        notaAppId: nota.id,
        emitidaEm: nota.criadoEm || new Date(),
    });
    return gravar(dados, semNaRua(dados.tipo, statusInicial));
}

/**
 * Registra o canhoto de uma nota ANTIGA do Conta Azul (mora em `Pedido.nfeChave`,
 * não existe em `NotaFiscalApp`). Metade do arquivo do mês é desta origem.
 * `emitidaEm` = `pedido.dataVenda` — é a melhor data que temos (o CA não guardou a
 * hora da emissão aqui) e é o que define a pasta física do mês.
 */
async function registrarDeNotaCA(pedido, { statusInicial = STATUS.DESCONHECIDO } = {}) {
    if (!pedidoElegivel(pedido)) return null;
    const chave = limpar(pedido.nfeChave);
    if (chave.length !== 44) return null;

    // Se veio sem os relacionamentos (chamada solta), recarrega com o que a linha precisa.
    const completo = Array.isArray(pedido.itens) && 'cliente' in pedido
        ? pedido
        : await prisma.pedido.findUnique({ where: { id: pedido.id }, include: INCLUDE_PEDIDO });
    if (!pedidoElegivel(completo)) return null;

    const dados = montarDados({
        chave,
        numero: pedido.nfeNumero ?? undefined,
        origem: 'CA',
        tipo: 'VENDA',
        pedido: completo,
        emitidaEm: completo.dataVenda,
    });
    return gravar(dados, statusInicial);
}

// ── Bipe ─────────────────────────────────────────────────────────────────────

/** Auto-cura: a chave existe no sistema mas ainda não virou canhoto? Cria e devolve. */
async function curarPorChave(chave, statusInicial) {
    const nota = await prisma.notaFiscalApp.findFirst({ where: { chave, status: 'AUTORIZADO', ambiente: 'producao' } });
    if (nota) return registrarDeNotaApp(nota, { statusInicial });
    const pedido = await prisma.pedido.findFirst({ where: { nfeChave: chave }, include: INCLUDE_PEDIDO });
    if (pedido) return registrarDeNotaCA(pedido, { statusInicial });
    return null;
}

/** Auto-cura pelo número da nota (código de barras rasgado, digitado na mão). */
async function curarPorNumero(numero, statusInicial) {
    const criados = [];
    const notas = await prisma.notaFiscalApp.findMany({
        where: { numero, status: 'AUTORIZADO', ambiente: 'producao', chave: { not: null } },
        take: 20,
    });
    for (const n of notas) {
        const c = await registrarDeNotaApp(n, { statusInicial });
        if (c) criados.push(c);
    }
    const pedidos = await prisma.pedido.findMany({
        where: { nfeNumero: numero, nfeChave: { not: null } },
        include: INCLUDE_PEDIDO,
        take: 20,
    });
    for (const p of pedidos) {
        const c = await registrarDeNotaCA(p, { statusInicial });
        if (c) criados.push(c);
    }
    return criados;
}

/**
 * O BIPE. Idempotente por construção: repetir a mesma leitura devolve
 * `{ ok:true, jaEstava:true }` — nunca erro, nunca linha duplicada.
 *
 * `contexto`:
 *   'MUTIRAO' — bipando a pasta física do mês → o papel está guardado → ARQUIVADO.
 *   'CAIXA'   — bipando o maço que o motorista trouxe → RECEBIDO (arquiva depois).
 *
 * Nunca lança no caminho normal: devolve `{ ok:false, motivo }`.
 */
async function bipar({ texto, usuario, contexto = 'MUTIRAO', origem, de, ate, caixaDiarioId } = {}) {
    const lido = interpretarBipe(texto);
    if (lido.tipo === 'invalido') {
        return {
            ok: false,
            motivo: lido.motivo === 'DV' ? 'DV_INVALIDO' : 'INVALIDO',
            mensagem: lido.motivo === 'DV'
                ? 'Código inválido (dígito verificador não confere) — passe o leitor de novo.'
                : 'Não reconheci esse código. Bipe o código de barras ou digite o número da nota.',
        };
    }

    // `diasAlerta` da config (não o default do `publico`), senão o campo `atrasado` da
    // resposta do bipe contradiz o da lista quando o dono muda a configuração.
    const { diasAlerta } = await canhotoConfig.get();
    const mutirao = String(contexto).toUpperCase() === 'MUTIRAO';
    const alvo = mutirao ? STATUS.ARQUIVADO : STATUS.RECEBIDO;
    const statusInicial = mutirao ? STATUS.DESCONHECIDO : STATUS.AGUARDANDO;
    let origemBipe = String(origem || '').toUpperCase();
    if (!ORIGENS_BIPE.includes(origemBipe)) origemBipe = mutirao ? 'MUTIRAO' : 'LEITOR';

    // 1) Localizar o canhoto (com auto-cura de nota que existe mas não foi registrada)
    let canhoto = null;
    if (lido.tipo === 'chave') {
        canhoto = await prisma.canhotoNota.findUnique({ where: { chave: lido.chave } });
        if (!canhoto) canhoto = await curarPorChave(lido.chave, statusInicial);
        if (!canhoto) {
            return { ok: false, motivo: 'NAO_ENCONTRADA', chave: lido.chave, numero: lido.numero, mensagem: `Nota ${lido.numero || ''} não encontrada no sistema.`.replace('  ', ' ') };
        }
    } else {
        const janela = de && ate ? { emitidaEm: { gte: inicioDoDia(de), lte: fimDoDia(ate) } } : {};
        let achados = await prisma.canhotoNota.findMany({ where: { numero: lido.numero, ...janela }, take: 20 });
        if (!achados.length) {
            await curarPorNumero(lido.numero, statusInicial);
            achados = await prisma.canhotoNota.findMany({ where: { numero: lido.numero, ...janela }, take: 20 });
        }
        if (!achados.length) {
            // A nota pode existir, só que em OUTRO mês. Dizer "não encontrada no
            // sistema" ali seria mentira: quem está com a folha na mão concluiria que o
            // sistema perdeu a nota. Pior ainda porque a MESMA folha bipada pela chave
            // funciona (a chave ignora a janela) — o mesmo papel se comportaria de dois
            // jeitos. Então: se a busca com janela falhou, reconsulta SEM janela.
            //
            // Custo: só roda quando a primeira falhou (caso raro) e é lookup pelo índice
            // `canhotos_nota(numero)` — nunca varredura.
            const foraDaJanela = Object.keys(janela).length
                ? await prisma.canhotoNota.findMany({
                    where: { numero: lido.numero },
                    select: { chave: true, numero: true, serie: true, clienteNome: true, emitidaEm: true, status: true, competencia: true, pastaFisica: true },
                    orderBy: { emitidaEm: 'desc' },
                    take: 20,
                })
                : [];
            if (foraDaJanela.length) {
                const meses = [...new Set(foraDaJanela.map(c => c.competencia).filter(Boolean))];
                const onde = meses.length === 1
                    ? `é de ${mesPorExtenso(meses[0])}`
                    : `é de outro período (${meses.map(mesPorExtenso).join(', ')})`;
                return {
                    ok: false,
                    motivo: 'FORA_DO_PERIODO',
                    numero: lido.numero,
                    competencias: meses,
                    mensagem: `A nota ${lido.numero} ${onde}. Troque o período para bipá-la.`,
                    opcoes: foraDaJanela.map(c => ({
                        chave: c.chave, numero: c.numero, serie: c.serie, clienteNome: c.clienteNome,
                        emitidaEm: c.emitidaEm, status: c.status, competencia: c.competencia, pastaFisica: c.pastaFisica,
                    })),
                };
            }
            // Aqui a mensagem é verdadeira: a nota não existe mesmo.
            return { ok: false, motivo: 'NAO_ENCONTRADA', numero: lido.numero, mensagem: `Nota ${lido.numero} não encontrada no sistema.` };
        }
        if (achados.length > 1) {
            // Desempate: quem ainda está pendente é o que a pessoa tem na mão.
            const pendentes = achados.filter(c => !RESOLVIDOS.includes(c.status));
            if (pendentes.length === 1) achados = pendentes;
        }
        if (achados.length > 1) {
            return {
                ok: false,
                motivo: 'AMBIGUO',
                numero: lido.numero,
                mensagem: `Há ${achados.length} notas com o número ${lido.numero}. Bipe o código de barras para não errar.`,
                opcoes: achados.map(c => ({ chave: c.chave, numero: c.numero, serie: c.serie, clienteNome: c.clienteNome, emitidaEm: c.emitidaEm, status: c.status })),
            };
        }
        canhoto = achados[0];
    }

    // 2) Já resolvido? Devolve sucesso "já estava" — comportamento NORMAL do mutirão.
    const jaNoAlvo = bipeJaNoAlvo(canhoto.status, mutirao);
    if (jaNoAlvo) {
        // ⚠️ O bipe segue idêntico (nada muda no banco) — o que muda é o QUE SE DIZ.
        //
        // Quem já gastou o Desfazer desta nota e bipa a folha de novo está tentando
        // TIRÁ-LA do arquivo: é o caminho natural de quem desfez o "veio sem assinatura"
        // e viu a nota parar em ARQUIVADO. Responder o "pode seguir para a próxima folha"
        // de sempre manda a pessoa em frente justamente quando ela quer o contrário — e
        // este é o ÚNICO ponto por onde ela passa, porque a linha nesse estado já não
        // mostra o botão Desfazer. Aqui ela ouve a verdade, com a mesma frase da recusa.
        const desfazerGasto = !!canhoto.desfeitoEm;
        return {
            ok: true,
            jaEstava: true,
            statusAnterior: canhoto.status,
            canhoto: publico(canhoto, diasAlerta),
            ...(desfazerGasto ? { desfazerGasto: true, aviso: RECUSA.JA_DESFEITO(canhoto, mutirao) } : {}),
        };
    }

    // 3) Aplicar. Uma nota liberada "sem canhoto" cujo papel apareceu volta para a fila do bem.
    const reapareceu = canhoto.status === STATUS.SEM_CANHOTO;
    const agora = new Date();
    const data = { status: alvo, ...passoDePessoa(canhoto.status) };
    if (!canhoto.recebidoEm) {
        data.recebidoEm = agora;
        data.recebidoPorId = usuario?.id || null;
        data.recebidoPorNome = usuario?.nome || null;
        data.recebidoOrigem = origemBipe;
        if (caixaDiarioId) data.caixaDiarioId = caixaDiarioId;
    }
    if (alvo === STATUS.ARQUIVADO && !canhoto.arquivadoEm) {
        data.arquivadoEm = agora;
        data.arquivadoPorId = usuario?.id || null;
        data.arquivadoPorNome = usuario?.nome || null;
    }

    const atualizado = await prisma.canhotoNota.update({ where: { id: canhoto.id }, data });
    return {
        ok: true,
        jaEstava: false,
        statusAnterior: canhoto.status,
        canhoto: publico(atualizado, diasAlerta),
        ...(reapareceu ? { aviso: 'Esta nota estava liberada SEM canhoto — o papel apareceu e ela voltou a contar como recebida.' } : {}),
    };
}

// ── Arquivar / sem assinatura ────────────────────────────────────────────────

/**
 * Passa para ARQUIVADO tudo que já foi RECEBIDO (o maço foi para a pasta do mês).
 * Só arquiva o que está RECEBIDO — nunca inventa canhoto que não voltou.
 */
async function arquivar({ chaves, usuario } = {}) {
    const lista = (Array.isArray(chaves) ? chaves : [chaves]).map(limpar).filter(c => c.length === 44);
    if (!lista.length) return { arquivadas: 0, ignoradas: 0, naoEncontradas: 0 };

    const achados = await prisma.canhotoNota.findMany({ where: { chave: { in: lista } }, select: { id: true, chave: true, status: true } });
    const alvos = achados.filter(c => c.status === STATUS.RECEBIDO).map(c => c.id);
    let arquivadas = 0;
    if (alvos.length) {
        const r = await prisma.canhotoNota.updateMany({
            // `status: RECEBIDO` também no WHERE (não só no filtro em memória acima):
            // entre a leitura e a gravação alguém pode DESFAZER o bipe desta nota. Sem
            // isto ela viraria ARQUIVADO carimbando `statusAnterior: 'RECEBIDO'` mentiroso
            // e sem nenhum registro de recebimento. Com isto ela simplesmente não entra no
            // lote — e a premissa do carimbo abaixo passa a ser verdade, não suposição.
            where: { id: { in: alvos }, status: STATUS.RECEBIDO },
            data: {
                status: STATUS.ARQUIVADO,
                arquivadoEm: new Date(),
                arquivadoPorId: usuario?.id || null,
                arquivadoPorNome: usuario?.nome || null,
                // TODAS as linhas atingidas estavam em RECEBIDO (garantido pelo WHERE) —
                // por isso dá para carimbar o estado anterior num `updateMany` só.
                ...passoDePessoa(STATUS.RECEBIDO),
            },
        });
        arquivadas = r.count;
    }
    return {
        arquivadas,
        // Contada a partir do que REALMENTE foi arquivado: a nota que escapou na corrida
        // acima não foi arquivada, então ela é uma ignorada — não um número sumido.
        ignoradas: achados.length - arquivadas,
        naoEncontradas: lista.length - achados.length,
    };
}

/**
 * "Veio sem assinatura": o papel está no arquivo, mas o canhoto está em branco.
 * Conta como arquivada (o documento está aqui) e NÃO serve de prova de entrega.
 *
 * ⚠️ O QUE ISSO FAZ, EXATAMENTE: grava o status `SEM_ASSINATURA`. Só isso.
 * A nota passa a mostrar o selo "Sem assinatura" e entra no contador/chip de mesmo
 * nome, que filtra a lista da aba. **Não existe** relatório, fila ou "lista de recolher
 * assinatura na próxima visita" — a redação antiga deste comentário prometia isso e a
 * promessa vazou para o aviso da tela, mandando a equipe procurar algo inexistente.
 * Se um dia essa lista for criada, ela é trabalho novo; até lá, não prometa aqui.
 */
async function marcarSemAssinatura({ chave, usuario, observacao } = {}) {
    const c = limpar(chave);
    if (c.length !== 44) return { ok: false, motivo: 'INVALIDO', mensagem: 'Chave inválida.' };
    const atual = await prisma.canhotoNota.findUnique({ where: { chave: c } });
    if (!atual) return { ok: false, motivo: 'NAO_ENCONTRADA', mensagem: 'Nota não encontrada no controle de canhotos.' };
    if (atual.status === STATUS.SEM_ASSINATURA) return { ok: true, jaEstava: true, canhoto: publico(atual) };

    const agora = new Date();
    const data = {
        status: STATUS.SEM_ASSINATURA,
        observacao: observacao || atual.observacao || null,
        ...passoDePessoa(atual.status),
    };
    if (!atual.recebidoEm) {
        data.recebidoEm = agora;
        data.recebidoPorId = usuario?.id || null;
        data.recebidoPorNome = usuario?.nome || null;
        data.recebidoOrigem = 'LEITOR';
    }
    if (!atual.arquivadoEm) {
        data.arquivadoEm = agora;
        data.arquivadoPorId = usuario?.id || null;
        data.arquivadoPorNome = usuario?.nome || null;
    }
    const atualizado = await prisma.canhotoNota.update({ where: { id: atual.id }, data });
    return { ok: true, jaEstava: false, statusAnterior: atual.status, canhoto: publico(atualizado) };
}

// ── Desfazer (um nível) ──────────────────────────────────────────────────────

/**
 * O estado em que a nota NASCERIA hoje — rede de segurança do Desfazer para as linhas
 * gravadas ANTES deste recurso existir (as 274 de agosto), que não têm `statusAnterior`.
 *
 * É de propósito a mesma regra do BACKFILL — que é quem trouxe essas linhas para cá —,
 * não uma regra nova (o gancho da emissão é outra coisa: lá a nota nasce sempre
 * AGUARDANDO, porque acabou de ser emitida). O critério compartilhado é `nasceNaRua`:
 *   - devolução nunca fica "na rua" (`semNaRua`) → DESCONHECIDO;
 *   - venda do mês corrente que saiu num embarque → AGUARDANDO (está mesmo na rua);
 *   - o resto (mês passado, nota antiga do Conta Azul, sem embarque) → DESCONHECIDO,
 *     que é a verdade: ninguém sabe onde o papel está.
 *
 * Por que NÃO mandar toda venda para AGUARDANDO: a nota de julho desbipada voltaria a
 * contar como "na rua há 40 dias" e entraria na tarja vermelha do alerta — justamente
 * o aviso que precisa continuar confiável. DESCONHECIDO é onde o mutirão a colocou.
 */
function estadoDeNascimento(c) {
    return semNaRua(c.tipo, nasceNaRua(c) ? STATUS.AGUARDANDO : STATUS.DESCONHECIDO);
}

/**
 * Dá para desfazer esta nota? Para onde ela volta?
 * Função PURA (só olha a linha) — a lista usa isto para saber se mostra o botão, e a
 * rota usa a mesma resposta para aplicar. Um lugar só, sem duas verdades.
 */
function alvoDoDesfazer(c) {
    if (!c) return { pode: false, motivo: 'NAO_ENCONTRADA' };
    // Liberação "sem canhoto" (motivo fechado + senha): o Desfazer do bipe não mexe nisso.
    // ⚓ SE um dia algo passar a criar SEM_CANHOTO, decidir aqui o que fazer com os
    // carimbos da liberação (`motivoLiberacao`, `liberadoPor*`, `liberadoEm`,
    // `voltaAmanha`). Hoje nada os preenche, então não há órfão possível — e o card do
    // Caixa que os preencheria foi dispensado pelo dono, não está a caminho.
    if (c.status === STATUS.SEM_CANHOTO) return { pode: false, motivo: 'NAO_SUPORTADO' };

    // ⚠️ ORDEM IMPORTA: o carimbo vem ANTES de "está pendente".
    // O destino mais comum do Desfazer é justamente DESCONHECIDO/AGUARDANDO — se a
    // checagem de pendente viesse primeiro, o segundo Desfazer diria o genérico ("ela
    // ainda está como Estado desconhecido") e a pessoa nunca saberia que foi ELA MESMA
    // quem já desfez. É o carimbo que trava o segundo desfazer seguido: enquanto
    // ninguém der um passo novo nesta nota, não há mais nada para voltar.
    if (c.desfeitoEm) return { pode: false, motivo: 'NADA_A_DESFAZER', detalhe: 'JA_DESFEITO' };
    if (PENDENTES.includes(c.status)) return { pode: false, motivo: 'NADA_A_DESFAZER', detalhe: 'NAO_BIPADA' };

    const gravado = c.statusAnterior;
    // Sem estado anterior (linha antiga), estado que não existe mais, ou apontando para
    // o próprio status → cai no estado de nascimento em vez de recusar: quem bipou
    // errado precisa de saída, e "voltou para o começo" é sempre melhor que "não dá".
    const inferido = !gravado || !DESTINOS_DESFAZER.includes(gravado) || gravado === c.status;
    return { pode: true, para: inferido ? estadoDeNascimento(c) : gravado, inferido };
}

/**
 * Campos que precisam ser APAGADOS ao voltar para `destino`.
 * Sem isto a linha fica se contradizendo — "não bipada" e, logo abaixo,
 * "recebido por Fulano às 14h32".
 */
function camposDoEstadoDesfeito(destino) {
    const fora = {};
    const jaRecebeu = destino === STATUS.RECEBIDO || NO_ARQUIVO.includes(destino);
    const jaArquivou = NO_ARQUIVO.includes(destino);
    if (!jaRecebeu) Object.assign(fora, {
        recebidoEm: null, recebidoPorId: null, recebidoPorNome: null, recebidoOrigem: null,
        caixaDiarioId: null, // o bipe deixou de existir — o vínculo com o caixa do dia também
    });
    if (!jaArquivou) Object.assign(fora, { arquivadoEm: null, arquivadoPorId: null, arquivadoPorNome: null });
    return fora;
}

/**
 * Bipar de novo mudaria alguma coisa nesta nota, NESTE contexto?
 *
 * Sem cópia da regra: pergunta ao `bipeJaNoAlvo`, o mesmo que o bipe usa para decidir.
 * O contexto é parâmetro porque a resposta muda com a tela — uma nota RECEBIDA ainda
 * anda no mutirão (vira ARQUIVADO), mas não anda no bipe do Caixa (já está recebida).
 * Existe só para a mensagem não mentir.
 */
const bipeAindaMexe = (c, mutirao = true) => !bipeJaNoAlvo(c.status, mutirao);

const RECUSA = {
    NAO_SUPORTADO: () => 'Esta nota foi liberada sem canhoto — isso se resolve pelo Caixa, não pelo Desfazer.',
    NAO_BIPADA: (c) => `Não há o que desfazer nesta nota: ela ainda está como "${rotuloDe(c.status)}".`,
    /**
     * Duas saídas, porque "bipe a folha de novo" só é verdade em uma delas — e mandar
     * alguém fazer o que não funciona é pior do que não dizer nada.
     * `mutirao` decide qual: é a tela em que a pessoa está (padrão, a aba Canhotos).
     */
    JA_DESFEITO: (c, mutirao = true) => {
        const base = `Não há o que desfazer nesta nota: o Desfazer já foi usado aqui e ela voltou para "${rotuloDe(c.status)}". Ele volta um passo só`;
        if (bipeAindaMexe(c, mutirao)) return `${base} — se precisar corrigir de novo, bipe a folha outra vez.`;
        const onde = NO_ARQUIVO.includes(c.status) ? 'já consta no arquivo do mês' : 'já foi conferida aqui';
        return `${base}, e bipar de novo não muda nada: para o sistema esta nota ${onde}. Se ela não deveria estar assim, avise quem cuida do arquivo — pela tela não há como voltar mais.`;
    },
};

/**
 * DESFAZER — devolve a nota ao estado imediatamente anterior. UM nível, não histórico.
 *
 * Serve tanto para o bipe errado quanto para o "veio sem assinatura" na linha errada:
 * é sempre "volta um passo". Nunca alterna estados — depois de desfazer, desfazer de
 * novo recusa em português, porque a volta só é liberada por um passo NOVO de gente.
 *
 * ⚓ LIMITE CONHECIDO, E ACEITO. Um nível tem um beco: desfazer o "veio sem assinatura"
 * devolve a nota para ARQUIVADO e gasta o Desfazer dela. Como bipar de novo no mutirão
 * não mexe em quem já está arquivado (`jaNoAlvo`, que protege o bipe repetido), quem
 * quiser tirar essa nota do arquivo depois disso não tem caminho pela tela — e não há
 * nada planejado que dê esse caminho. É preferível ao Desfazer de dois níveis: reabrir a
 * volta a partir de um bipe que não muda nada faria o bipe repetido do mutirão rearmar o
 * Desfazer de notas corretamente arquivadas, e aí a lista viraria loteria. Se um dia
 * "tirar do arquivo" for mesmo necessário, é ação PRÓPRIA (com motivo e registro), não
 * afrouxar esta trava. Enquanto isso, o que a pessoa recebe é a verdade, tanto na recusa
 * quanto no bipe repetido daquela nota (ver `RECUSA.JA_DESFEITO`).
 *
 * Nunca lança no caminho normal: devolve `{ ok:false, motivo, mensagem }`.
 */
async function desfazer({ chave, usuario, contexto = 'MUTIRAO' } = {}) {
    const c = limpar(chave);
    if (c.length !== 44) return { ok: false, motivo: 'INVALIDO', mensagem: 'Chave inválida.' };

    // O `contexto` não muda NADA do que é gravado — ele só diz de qual tela a pessoa
    // está falando, para a recusa não sugerir "bipe a folha de novo" onde bipar não
    // mexe. Ausente = a aba Canhotos (mutirão), a única tela que existe hoje.
    const mutirao = String(contexto || 'MUTIRAO').toUpperCase() !== 'CAIXA';

    const { diasAlerta } = await canhotoConfig.get();
    const atual = await prisma.canhotoNota.findUnique({ where: { chave: c } });
    if (!atual) return { ok: false, motivo: 'NAO_ENCONTRADA', chave: c, mensagem: 'Nota não encontrada no controle de canhotos.' };

    const alvo = alvoDoDesfazer(atual);
    if (!alvo.pode) {
        const texto = RECUSA[alvo.detalhe || alvo.motivo] || RECUSA.NAO_BIPADA;
        return {
            ok: false,
            motivo: alvo.motivo,
            detalhe: alvo.detalhe || null,
            chave: c,
            status: atual.status,
            mensagem: texto(atual, mutirao),
            canhoto: publico(atual, diasAlerta),
        };
    }

    const data = {
        status: alvo.para,
        // zera o destino: o próximo Desfazer só existe depois de um passo novo
        statusAnterior: null,
        desfeitoEm: new Date(),
        desfeitoPorId: usuario?.id || null,
        desfeitoPorNome: usuario?.nome || null,
        ...camposDoEstadoDesfeito(alvo.para),
    };

    // Update condicionado ao estado que acabamos de ler: se outra pessoa bipou/desfez a
    // mesma nota no meio, `count` volta 0 e ninguém sobrescreve o trabalho do outro.
    // Faz o papel de transação sem precisar de uma (é uma linha só).
    const r = await prisma.canhotoNota.updateMany({
        where: { id: atual.id, status: atual.status, desfeitoEm: null },
        data,
    });
    if (!r.count) {
        const relido = await prisma.canhotoNota.findUnique({ where: { id: atual.id } });
        return {
            ok: false,
            motivo: 'CONFLITO',
            chave: c,
            status: relido?.status || null,
            mensagem: 'Outra pessoa mexeu nesta nota agora há pouco. Confira a lista atualizada antes de desfazer.',
            canhoto: relido ? publico(relido, diasAlerta) : null,
        };
    }

    const atualizado = await prisma.canhotoNota.findUnique({ where: { id: atual.id } });
    const nf = atualizado?.numero ? `NF ${atualizado.numero}` : 'A nota';
    return {
        ok: true,
        chave: c,
        statusAnterior: atual.status,   // o que foi desfeito
        status: alvo.para,              // para onde voltou
        rotulo: rotuloDe(alvo.para),
        inferido: alvo.inferido,
        mensagem: `${nf} voltou para "${rotuloDe(alvo.para)}".`
            + (alvo.inferido ? ' (Esta nota foi bipada antes de o Desfazer existir, então voltou para o estado de origem.)' : ''),
        canhoto: publico(atualizado, diasAlerta),
    };
}

// ── Backfill / auto-cura ─────────────────────────────────────────────────────

/**
 * Traz para o controle todas as NF-e do período que ainda não têm canhoto.
 *
 * É o "Colocar o mês em dia" da aba Canhotos (e a auto-cura silenciosa quando a
 * aba carrega um período curto). IDEMPOTENTE: rodar de novo devolve `criados: 0`.
 *
 * Barato de propósito: duas consultas leves para levantar as chaves candidatas,
 * uma consulta para saber quais já existem, e só então busca os pedidos das que
 * faltam. Com o mês já em dia, nenhum pedido é carregado.
 *
 * ⚠️ Mesmo com `pedidos.data_venda` e `pedidos.nfe_chave` indexados (declarados no
 * `schema.prisma` — sem isso o `db push` do deploy derruba o índice e volta o seq scan),
 * isto NÃO é de graça: são consultas de faixa sobre a maior tabela do sistema, num banco
 * compartilhado. Por isso a auto-cura da aba é memoizada (ver `autocuraRecente`): não
 * pelo custo de UMA passada, e sim para não repetir a mesma varredura a cada filtro,
 * cada tecla da busca e cada volta à tela.
 *
 * `inferirNaRua`: quando a nota é do mês corrente e o pedido tem embarque com data de
 * saída, ela nasce AGUARDANDO ("na rua") em vez de DESCONHECIDO — senão uma nota cujo
 * gancho falhou no meio de um deploy ficaria invisível para o alerta de 3 dias,
 * justamente a nota que mais precisa ser cobrada.
 */
async function backfill({ de, ate, statusInicial = STATUS.DESCONHECIDO, inferirNaRua = false, limite = 5000 } = {}) {
    if (!de || !ate) throw new Error('Informe o período (de/ate).');
    const ini = inicioDoDia(de);
    const fim = fimDoDia(ate);

    // 1) Candidatas — notas do app (Focus) e notas antigas do Conta Azul
    const notasApp = await prisma.notaFiscalApp.findMany({
        // `pedidoId: { not: null }`: devolução a fornecedor não tem pedido nem canhoto — e um null
        // em `id: { in }` (consulta dos pedidos, abaixo) derruba o mutirão e a auto-cura do mês.
        where: { status: 'AUTORIZADO', ambiente: 'producao', chave: { not: null }, pedidoId: { not: null }, criadoEm: { gte: ini, lte: fim } },
        select: { id: true, chave: true, numero: true, serie: true, tipo: true, pedidoId: true, criadoEm: true },
        take: limite,
    });
    const pedidosCA = await prisma.pedido.findMany({
        where: {
            nfeChave: { not: null },
            dataVenda: { gte: ini, lte: fim },
            especial: false,
            bonificacao: false, // nota antiga do CA nunca foi de bonificação — segue fora
            cancelado: false,
            statusEnvio: { not: 'EXCLUIDO' },
            // situacaoCA é nullable e `notIn` do Prisma EXCLUI linhas null — OR explícito.
            OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }],
        },
        select: { id: true, nfeChave: true, nfeNumero: true, dataVenda: true },
        take: limite,
    });

    // Bateu no teto? O período tem mais notas do que cabe numa passada — quem chamou
    // PRECISA saber, senão o mês fica pela metade em silêncio (e "criados: 0" na 2ª
    // rodada pareceria "está tudo em dia").
    const truncado = notasApp.length === limite || pedidosCA.length === limite;

    const candidatos = [];
    for (const n of notasApp) {
        const chave = limpar(n.chave);
        if (chave.length === 44) candidatos.push({ chave, origem: 'APP', nota: n, pedidoId: n.pedidoId });
    }
    for (const p of pedidosCA) {
        const chave = limpar(p.nfeChave);
        if (chave.length === 44) candidatos.push({ chave, origem: 'CA', pedido: p, pedidoId: p.id });
    }
    if (!candidatos.length) return { criados: 0, jaExistiam: 0, ignorados: 0, candidatos: 0, truncado };

    // 2) Quais chaves já estão controladas (consulta por chave — sem depender de data)
    const jaTem = new Set();
    const chaves = [...new Set(candidatos.map(c => c.chave))];
    for (let i = 0; i < chaves.length; i += 500) {
        const bloco = await prisma.canhotoNota.findMany({
            where: { chave: { in: chaves.slice(i, i + 500) } },
            select: { chave: true },
        });
        bloco.forEach(c => jaTem.add(c.chave));
    }
    const faltando = candidatos.filter(c => !jaTem.has(c.chave));
    const jaExistiam = candidatos.length - faltando.length;
    if (!faltando.length) return { criados: 0, jaExistiam, ignorados: 0, candidatos: candidatos.length, truncado };

    // 3) Só agora os pedidos das que faltam (com o mês em dia, isto nem roda)
    const pedidos = new Map();
    const ids = [...new Set(faltando.map(c => c.pedidoId))];
    for (let i = 0; i < ids.length; i += 200) {
        const bloco = await prisma.pedido.findMany({ where: { id: { in: ids.slice(i, i + 200) } }, include: INCLUDE_PEDIDO });
        bloco.forEach(p => pedidos.set(p.id, p));
    }

    const linhas = [];
    let ignorados = 0;
    const vistos = new Set();
    for (const c of faltando) {
        const pedido = pedidos.get(c.pedidoId);
        if (!pedidoElegivel(pedido) || vistos.has(c.chave)) { ignorados++; continue; }
        vistos.add(c.chave);
        if (c.origem === 'APP') {
            linhas.push(montarDados({
                chave: c.chave,
                numero: c.nota.numero ?? undefined,
                serie: c.nota.serie ?? undefined,
                origem: 'APP',
                tipo: c.nota.tipo || 'VENDA',
                pedido,
                notaAppId: c.nota.id,
                emitidaEm: c.nota.criadoEm,
            }));
        } else {
            linhas.push(montarDados({
                chave: c.chave,
                numero: c.pedido.nfeNumero ?? undefined,
                origem: 'CA',
                tipo: 'VENDA',
                pedido,
                emitidaEm: c.pedido.dataVenda,
            }));
        }
    }
    if (!linhas.length) return { criados: 0, jaExistiam, ignorados, candidatos: candidatos.length, truncado };

    // Nota do MÊS CORRENTE que já saiu num embarque está de verdade na rua: nasce
    // AGUARDANDO para entrar no alerta de 3 dias. DESCONHECIDO é só para o passado,
    // onde ninguém sabe onde o papel está.
    //
    // O `semNaRua` no fim NÃO é redundante: a linha da nota de DEVOLUÇÃO herda o
    // `saiuEm` do embarque do pedido ORIGINAL (a entrega da venda, não da devolução),
    // então sem ele toda devolução do mês corrente cairia em AGUARDANDO por aqui.
    // `nasceNaRua` é o critério compartilhado com o `estadoDeNascimento` do Desfazer —
    // um lugar só, para os dois nunca divergirem em silêncio.
    const statusDaLinha = (l) => semNaRua(
        l.tipo,
        inferirNaRua && nasceNaRua(l) ? STATUS.AGUARDANDO : statusInicial,
    );

    // `skipDuplicates` fecha a corrida com o gancho da emissão: se a nota virou canhoto
    // entre a consulta e a gravação, a linha é simplesmente pulada (sem erro).
    const r = await prisma.canhotoNota.createMany({
        data: linhas.map(l => ({ ...l, status: statusDaLinha(l) })),
        skipDuplicates: true,
    });
    return { criados: r.count, jaExistiam: jaExistiam + (linhas.length - r.count), ignorados, candidatos: candidatos.length, truncado };
}

// ── Listagem do período (a aba Canhotos) ─────────────────────────────────────

/** Linha enxuta devolvida à tela (snapshots — zero join no caminho quente). */
function publico(c, diasAlerta = 3) {
    const base = c.saiuEm || c.emitidaEm;
    const dias = [STATUS.AGUARDANDO, STATUS.DESCONHECIDO].includes(c.status) ? diasDesde(base) : null;
    // Desfazer: a MESMA função que a rota usa para aplicar decide se o botão aparece —
    // assim a tela nunca oferece um Desfazer que o backend vai recusar.
    const und = alvoDoDesfazer(c);
    return {
        id: c.id,
        chave: c.chave,
        numero: c.numero,
        serie: c.serie,
        origem: c.origem,
        tipo: c.tipo,
        status: c.status,
        pedidoId: c.pedidoId,
        // id da NotaFiscalApp — é o que `GET /api/notas-fiscais/:id/danfe` espera (a rota
        // não aceita pedidoId). É por ele que a aba reimprime a DANFE da nota de devolução
        // cujo papel não está no arquivo. Vem `null` nas notas antigas do Conta Azul
        // (origem 'CA'), que não têm linha em NotaFiscalApp — ali o botão não se aplica.
        notaAppId: c.notaAppId,
        clienteNome: c.clienteNome,
        valorTotal: c.valorTotal == null ? null : Number(c.valorTotal),
        emitidaEm: c.emitidaEm,
        competencia: c.competencia,
        pastaFisica: c.pastaFisica,
        motoristaNome: c.motoristaNome,
        saiuEm: c.saiuEm,
        diasNaRua: dias,
        atrasado: dias != null && dias >= diasAlerta,
        recebidoPorNome: c.recebidoPorNome,
        recebidoEm: c.recebidoEm,
        recebidoOrigem: c.recebidoOrigem,
        arquivadoEm: c.arquivadoEm,
        motivoLiberacao: c.motivoLiberacao,
        liberadoPorNome: c.liberadoPorNome,
        voltaAmanha: c.voltaAmanha,
        observacao: c.observacao,
        // Desfazer (um nível)
        podeDesfazer: !!und.pode,
        desfazerPara: und.pode ? und.para : null,
        desfazerParaRotulo: und.pode ? rotuloDe(und.para) : null,
        desfeitoPorNome: c.desfeitoPorNome,
        desfeitoEm: c.desfeitoEm,
    };
}

const LIMITE_LISTA = 2000; // um mês real tem ~600 notas — o backstop existe só para não estourar memória
const DIAS_AUTOCURA = 62;  // auto-cura silenciosa só em período curto (2 meses)

/**
 * Memória de curto prazo da auto-cura, por período.
 *
 * ⚠️ POR QUE ISSO EXISTE: a auto-cura chama `backfill`, que consulta `pedidos` — a maior
 * tabela do sistema, num banco compartilhado. Sem esta trava ela rodava a CADA carga da
 * aba: trocar de filtro, digitar na busca, voltar para a tela... cada um desses repetia
 * a mesma varredura, para achar exatamente o mesmo nada.
 *
 * O índice em `pedidos.data_venda` (declarado no `schema.prisma`) tornou cada passada
 * muito mais barata, mas NÃO tornou esta memória dispensável: o que ela evita é o
 * trabalho REPETIDO — e é ele que aparece no horário de pico, quando a mesma pessoa fica
 * filtrando a tela durante o mutirão. Um período é varrido uma vez a cada TTL_AUTOCURA,
 * não importa quantas vezes a tela recarregar. Mesmo padrão de cache do `canhotoConfig.js`.
 */
const TTL_AUTOCURA = 5 * 60 * 1000; // 5 min
const _autocuraEm = new Map(); // 'de..ate' → timestamp da última varredura

function autocuraRecente(chaveJanela) {
    const ultimo = _autocuraEm.get(chaveJanela);
    return !!ultimo && Date.now() - ultimo < TTL_AUTOCURA;
}

function marcarAutocura(chaveJanela) {
    // Poda simples: a tabela nunca passa de algumas dezenas de janelas por processo.
    if (_autocuraEm.size > 200) _autocuraEm.clear();
    _autocuraEm.set(chaveJanela, Date.now());
}

/** Esquece a memória (usado depois do backfill manual e nos testes). */
function limparMemoriaAutocura() { _autocuraEm.clear(); }

/**
 * Lista o período com contadores, alerta de notas na rua há muitos dias e a pasta
 * física do mês. Não usa a fila de NF-e (que sincroniza eventos e traz 2000 pedidos):
 * lê só `canhotos_nota`, que já carrega cliente/valor/número em snapshot.
 */
async function listarPeriodo({ de, ate, status, busca, autocura = true } = {}) {
    if (!de || !ate) throw new Error('Informe o período (de/ate).');
    const cfg = await canhotoConfig.get();
    const ini = inicioDoDia(de);
    const fim = fimDoDia(ate);

    // Auto-cura: nota emitida com o gancho falhando (deploy, banco lento) entra aqui.
    // Só em período curto, no máximo 1x por TTL, e sempre best-effort — a tela nunca
    // quebra nem fica lenta por causa disso.
    let curados = 0;
    const janela = `${de}..${ate}`;
    const curou = autocura && (fim - ini) / 86400000 <= DIAS_AUTOCURA && !autocuraRecente(janela);
    if (curou) {
        marcarAutocura(janela); // marca ANTES: falhou, não insiste a cada tecla da busca
        try {
            const r = await backfill({ de, ate, statusInicial: STATUS.DESCONHECIDO, inferirNaRua: true });
            curados = r.criados;
        } catch (e) {
            console.error('[Canhoto] auto-cura do período falhou (seguindo sem ela):', e.message);
        }
    }

    const whereBase = { emitidaEm: { gte: ini, lte: fim } };

    const grupos = await prisma.canhotoNota.groupBy({ by: ['status'], where: whereBase, _count: { _all: true } });
    const conta = (s) => grupos.find(g => g.status === s)?._count?._all || 0;
    const contadores = {
        total: grupos.reduce((s, g) => s + g._count._all, 0),
        aguardando: conta(STATUS.AGUARDANDO),
        desconhecido: conta(STATUS.DESCONHECIDO),
        recebido: conta(STATUS.RECEBIDO),
        arquivado: conta(STATUS.ARQUIVADO),
        semAssinatura: conta(STATUS.SEM_ASSINATURA),
        semCanhoto: conta(STATUS.SEM_CANHOTO),
    };
    contadores.pendentes = contadores.aguardando + contadores.desconhecido;
    contadores.noArquivo = contadores.arquivado + contadores.semAssinatura;

    // Devolução cujo papel ainda não está no arquivo → "reimprimir a DANFE e guardar junto"
    contadores.devolucaoAReimprimir = await prisma.canhotoNota.count({
        where: { ...whereBase, tipo: 'DEVOLUCAO', status: { in: [STATUS.AGUARDANDO, STATUS.DESCONHECIDO, STATUS.RECEBIDO] } },
    });

    // Alerta: na rua há >= diasAlerta dias. Só AGUARDANDO — DESCONHECIDO é o passado
    // do mutirão e inundaria a lista no primeiro dia.
    //
    // O filtro de tipo é cinto e suspensório: o `semNaRua` já impede que devolução nasça
    // AGUARDANDO, mas linha antiga gravada antes desta correção (ou vinda de um caminho
    // futuro) não pode voltar a poluir a tarja vermelha. O alerta é sobre canhoto
    // ASSINADO que não voltou — devolução não pede assinatura de ninguém.
    //
    // ⚠️ `not: 'DEVOLUCAO'` e NÃO `tipo: 'VENDA'` (corrigido 09/2026): a NF-e de
    // BONIFICAÇÃO nasce com `tipo: 'BONIFICACAO'` e o canhoto dela é cobrado igual ao
    // da venda — a mercadoria foi entregue e o papel assinado tem que voltar. Com
    // `tipo: 'VENDA'` o canhoto da BN# aparecia na lista e nos contadores, mas NUNCA
    // entrava na tarja vermelha, que é justamente o mecanismo que faz o papel voltar.
    // Qualquer tipo NOVO que venha a existir entra no alerta por padrão — o que fica
    // de fora é só o que explicitamente não pede assinatura.
    const corte = new Date(Date.now() - cfg.diasAlerta * 86400000);
    const atrasadas = await prisma.canhotoNota.findMany({
        where: {
            ...whereBase,
            tipo: { not: 'DEVOLUCAO' },
            status: STATUS.AGUARDANDO,
            OR: [{ saiuEm: { lte: corte } }, { saiuEm: null, emitidaEm: { lte: corte } }],
        },
        orderBy: { emitidaEm: 'asc' },
        take: 100,
    });

    const filtros = { ...whereBase };
    if (status && status !== 'todos') {
        if (status === 'pendentes') filtros.status = { in: [STATUS.AGUARDANDO, STATUS.DESCONHECIDO] };
        else if (status === 'arquivo') filtros.status = { in: NO_ARQUIVO };
        else filtros.status = String(status).toUpperCase();
    }
    const termo = String(busca || '').trim();
    if (termo) {
        const soDigitos = termo.replace(/\D/g, '');
        filtros.AND = [{
            OR: [
                { clienteNome: { contains: termo, mode: 'insensitive' } },
                ...(soDigitos && soDigitos.length <= 9 ? [{ numero: Number(soDigitos) }] : []),
                ...(soDigitos.length === 44 ? [{ chave: soDigitos }] : []),
            ],
        }];
    }

    const itens = await prisma.canhotoNota.findMany({ where: filtros, orderBy: [{ emitidaEm: 'desc' }, { numero: 'desc' }], take: LIMITE_LISTA });

    // A pasta física do CABEÇALHO só existe quando o período inteiro cai num mês só.
    // "Últimos 30 dias" em 14/08 começa em 15/07: anunciar "Notas Emitidas Julho 2026"
    // mandaria guardar nota de agosto na pasta errada. Cruzou mês → `null`, e o front
    // some com o rótulo (cada linha continua trazendo a SUA pasta, sempre correta).
    const competenciaIni = competenciaDe(ini);
    const competenciaFim = competenciaDe(fim);
    const mesUnico = competenciaIni === competenciaFim;
    return {
        de,
        ate,
        modo: cfg.modo,
        diasAlerta: cfg.diasAlerta,
        competencia: mesUnico ? competenciaIni : null,
        pastaFisica: mesUnico ? pastaDe(competenciaIni) : null,
        periodoCruzaMeses: !mesUnico,
        curados,
        contadores,
        alerta: atrasadas.map(c => publico(c, cfg.diasAlerta)),
        itens: itens.map(c => publico(c, cfg.diasAlerta)),
        truncado: itens.length === LIMITE_LISTA,
    };
}

// ── Conferência no Caixa — DISPENSADA pelo dono (08/2026) ───────────────────
// O plano original (`docs/plano-canhoto-nf.md`, "Pedaço 2") previa card no Caixa,
// trava do fechamento e liberação com senha. Ao aprovar o Desfazer, o dono disse que
// NÃO quer essa etapa. Não é trabalho pendente nem coisa a caminho: é decisão tomada.
//
// O que sobrou daqui — `MOTIVOS_LIBERACAO`, `podeLiberarSemCanhoto`, o status
// `SEM_CANHOTO` e os campos de liberação no schema — fica onde está porque não custa
// nada e não atrapalha ninguém (nenhuma tela cria esse estado hoje), e porque estaria
// pronto se um dia o dono mudar de ideia. Quem mexer aqui: não escreva, no código nem
// no manual, que isso "vai entrar" — não vai, até alguém decidir o contrário.
// `resumoDoCaixa` e `liberarSemCanhoto` nunca foram escritos.

/** Quem poderia liberar uma nota sem canhoto, se essa liberação existisse na tela. */
function podeLiberarSemCanhoto(perms = {}) {
    return !!(perms.admin
        || perms.Pode_Liberar_Nota_Sem_Canhoto
        || perms.Pode_Conferir_Dinheiro_Caixa
        || perms.Pode_Conferir_Devolucao_Caixa);
}

module.exports = {
    STATUS,
    RESOLVIDOS,
    NO_ARQUIVO,
    ROTULOS,
    bipeJaNoAlvo, // "bipar aqui muda algo?" — quem ligar o bipe do Caixa precisa desta
    MOTIVOS_LIBERACAO,
    ORIGENS_BIPE,
    competenciaDe,
    pastaDe,
    pedidoElegivel,
    registrarDeNotaApp,
    registrarDeNotaCA,
    bipar,
    arquivar,
    marcarSemAssinatura,
    desfazer,
    alvoDoDesfazer,
    listarPeriodo,
    backfill,
    limparMemoriaAutocura,
    podeLiberarSemCanhoto,
    publico,
};
