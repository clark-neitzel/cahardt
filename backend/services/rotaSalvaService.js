// ─────────────────────────────────────────────────────────────────────────────
// Rota salva do motorista (tabela `roteirizacoes`) — Fatia 5 do Local de entrega (12/2026).
//
// A rota que o motorista "organizou" guarda a ORDEM das paradas pelo ponto de quando foi organizada. Se o local de entrega
// de um pedido mudar depois (outra loja, outro endereço, ponto da loja, ligar/desligar o recurso), essa ordem fica velha.
// Aqui ficam as peças que ACHAM essas rotas e as MARCAM (`resumo.recalcularNecessario = true`) — a tela do motorista
// mostra "organize a rota de novo". Só marca: não remove paradas, não recalcula km/tempo, não apaga rota.
//
// Só depende do banco (`prisma`). NÃO importa `localEntregaService` (quem importa é ele: evita ciclo de require).
// Tudo que "marca" é best-effort: nunca lança e roda FORA de qualquer transação.
// ─────────────────────────────────────────────────────────────────────────────
const prisma = require('../config/database');

/**
 * Roteirizações salvas que PODEM conter os pedidos remanejados. (Movida de routes/embarquesMapa.js SEM mudar o corpo.)
 * Antes isto era um `findMany()` sem `where`: trazia a rota de TODOS os vendedores (cada linha carrega a sequência inteira
 * em JSON) a cada aplicação da divisão. Agora são duas peneiras somadas:
 *   1) as rotas dos MOTORISTAS das cargas envolvidas — a rota salva do motorista é montada com os pedidos das cargas
 *      dele (routes/roteirizacao.js);
 *   2) as rotas que citam algum dos pedidos movidos, filtradas DENTRO do banco (jsonb). Cobre o caso da carga que trocou
 *      de motorista depois que a rota foi organizada. Se esta consulta falhar, sobra a peneira 1 (best-effort).
 * `cargasAfetadas` null/vazio = só a peneira 2 (é o que a marcação por local de entrega usa: só rota que CITA o pedido).
 */
async function rotasComPedidos(pedidoIds, cargasAfetadas) {
    const filtros = [];

    if (cargasAfetadas?.length) {
        const cargas = await prisma.embarque.findMany({
            where: { id: { in: cargasAfetadas } },
            select: { responsavelId: true }
        });
        const vendedorIds = [...new Set(cargas.map(c => c.responsavelId).filter(Boolean))];
        if (vendedorIds.length) filtros.push({ vendedorId: { in: vendedorIds } });
    }

    if (pedidoIds?.length) {
        try {
            const linhas = await prisma.$queryRaw`
                SELECT id FROM roteirizacoes
                 WHERE (jsonb_typeof(sequencia) = 'array'
                        AND EXISTS (SELECT 1 FROM jsonb_array_elements(sequencia) it
                                     WHERE it->>'pedidoId' = ANY(${pedidoIds})))
                    OR (jsonb_typeof("semGPS") = 'array'
                        AND EXISTS (SELECT 1 FROM jsonb_array_elements("semGPS") it
                                     WHERE it->>'pedidoId' = ANY(${pedidoIds})))`;
            const ids = linhas.map(l => l.id);
            if (ids.length) filtros.push({ id: { in: ids } });
        } catch (err) {
            console.error('[EmbarquesMapa] Filtro jsonb das roteirizações falhou (segue pelas cargas):', err.message);
        }
    }

    if (!filtros.length) return [];
    return prisma.roteirizacao.findMany({ where: filtros.length === 1 ? filtros[0] : { OR: filtros } });
}

const resumoDe = (rota) => (rota && rota.resumo && typeof rota.resumo === 'object' && !Array.isArray(rota.resumo)) ? rota.resumo : {};

/**
 * Marca UMA rota como desatualizada. Idempotente: já marcada = não regrava. A escrita é otimista (guarda em `updatedAt`):
 * se o "Organizar rota" gravou uma rota nova entre a leitura e agora, relê e decide de novo — nunca sobrescreve a rota nova
 * com o resumo velho. → true se gravou a marca agora.
 */
async function marcarUma(rota) {
    let atual = rota;
    for (let tentativa = 0; tentativa < 3; tentativa++) {
        const resumo = resumoDe(atual);
        if (resumo.recalcularNecessario === true) return false;
        const r = await prisma.roteirizacao.updateMany({
            where: { id: atual.id, updatedAt: atual.updatedAt },
            data: { resumo: { ...resumo, recalcularNecessario: true } }
        });
        if (r.count > 0) return true;
        const novo = await prisma.roteirizacao.findUnique({ where: { vendedorId: atual.vendedorId } });
        if (!novo) return false; // a rota deixou de existir
        atual = novo;
    }
    return false;
}

/**
 * Marca as rotas salvas que CITAM algum destes pedidos (em `sequencia` ou `semGPS`). Nunca lança.
 * → { marcadas, erro? }
 */
async function marcarRecalcularPorPedidos(pedidoIds) {
    try {
        const ids = [...new Set((pedidoIds || []).filter(Boolean))];
        if (!ids.length) return { marcadas: 0 };
        const rotas = await rotasComPedidos(ids, null);
        let marcadas = 0;
        for (const rota of rotas) {
            if (await marcarUma(rota)) marcadas++;
        }
        return { marcadas };
    } catch (e) {
        console.error('[RotaSalva] não consegui marcar as rotas salvas (a gravação já está feita):', e.message);
        return { marcadas: 0, erro: true };
    }
}

/**
 * Marca as rotas salvas que citam algum pedido PENDENTE JÁ EM CARGA destes clientes (mudou a loja do cliente).
 * Aqui `embarqueId: { not: null }` é exatamente o que se quer (pedido em carga) — não há linha "null" a preservar.
 * Nunca lança. → { marcadas, erro? }
 */
async function marcarRecalcularPorClientes(clienteUuids) {
    try {
        const ids = [...new Set((clienteUuids || []).filter(Boolean))];
        if (!ids.length) return { marcadas: 0 };
        const pedidos = await prisma.pedido.findMany({
            where: { clienteId: { in: ids }, statusEntrega: 'PENDENTE', embarqueId: { not: null } },
            select: { id: true }
        });
        return await marcarRecalcularPorPedidos(pedidos.map(p => p.id));
    } catch (e) {
        console.error('[RotaSalva] não consegui achar as rotas dos clientes (a gravação já está feita):', e.message);
        return { marcadas: 0, erro: true };
    }
}

const numeroDoGps = (g) => (g && Number.isFinite(Number(g.lat)) && Number.isFinite(Number(g.lng))) ? `${Number(g.lat)},${Number(g.lng)}` : null;
const numeroDoPonto = (p) => {
    if (typeof p !== 'string') return null;
    const [a, b] = p.split(',').map(Number);
    return (Number.isFinite(a) && Number.isFinite(b)) ? `${a},${b}` : null;
};

/**
 * PURA — "cinto" da marcação: a rota guardada ainda vale para o local de entrega de HOJE dos pedidos que ela cita?
 * `atuais`: Map(pedidoId → { pendente: boolean, fora: boolean, chave: string|null, ponto: "lat,lng"|null }) — só dos pedidos
 * que o chamador conseguiu ler. Pedido que não está no Map, ou que já não está PENDENTE, não conta.
 * Regras (por item guardado em `sequencia`/`semGPS`; `chaveLocal` ausente = parada do cadastro):
 *   • a chave guardada difere da de hoje (cadastro ↔ loja ↔ outro endereço)  → desatualizada;
 *   • mesma parada fora do cadastro, mas o PONTO mudou (loja marcada/movida, link novo)  → desatualizada.
 * O ponto do CADASTRO não é conferido aqui (comportamento de sempre; quem mexe nele não passa por esta marcação).
 */
function estaDesatualizada(rota, atuais) {
    if (!rota || !atuais || !atuais.size) return false;
    const itens = [
        ...(Array.isArray(rota.sequencia) ? rota.sequencia : []),
        ...(Array.isArray(rota.semGPS) ? rota.semGPS : []),
    ];
    for (const it of itens) {
        const a = it && it.pedidoId ? atuais.get(it.pedidoId) : null;
        if (!a || !a.pendente) continue;
        const guardada = it.chaveLocal || null;
        const hoje = a.fora ? (a.chave || null) : null;
        if (guardada !== hoje) return true;
        if (hoje && numeroDoGps(it.gps) !== numeroDoPonto(a.ponto)) return true;
    }
    return false;
}

module.exports = { rotasComPedidos, marcarRecalcularPorPedidos, marcarRecalcularPorClientes, marcarUma, estaDesatualizada };
