// Gera o "golden" da Fatia 5: as respostas do mapa, sugerir, estimar, roteirizar (POST/GET) e aplicar-divisao com a flag do
// local de entrega DESLIGADA. Foi gerado com o HEAD da Fatia 4 (commit 5f4715f4) extraído por `git archive HEAD` num diretório temporário (copiando só este
// gerador e o helper de banco para lá) — NUNCA com o código novo —, ANTES de qualquer mudança da Fatia 5.
// É o oráculo do "byte a byte igual a hoje" (tests/localEntregaFatia5.test.js compara contra ele).
// NÃO rode de novo depois de mexer nas rotas — senão o golden passa a refletir o código novo e deixa de provar qualquer coisa.
//   uso: node tests/helpers/gerarGoldenFatia5.js
const fs = require('fs');
const path = require('path');
const H = require('./localEntregaFatia5Banco');

(async () => {
    const saida = {};
    for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar', 'roteirizarGet', 'aplicar']) {
        const h = H.montar({ config: H.DESLIGADO });
        try {
            await H.comServidor(async (chamar) => {
                const r = await H.chamarReq(chamar, nome);
                saida[nome] = { status: r.status, texto: r.texto };
                if (nome === 'roteirizar') saida[nome].upserts = JSON.stringify(h.e.rotaUpserts);
                if (nome === 'aplicar') {
                    saida[nome].rotaUpdates = JSON.stringify(h.e.rotaUpdates);
                    saida[nome].rotaDeletes = JSON.stringify(h.e.rotaDeletes);
                    saida[nome].pedidoUpdates = JSON.stringify(h.e.pedidoUpdates);
                    saida[nome].txOpts = JSON.stringify(h.e.txOpts);
                }
            });
        } finally { h.restaurar(); }
    }
    const alvo = path.join(__dirname, 'localEntregaFatia5.golden.json');
    fs.writeFileSync(alvo, JSON.stringify(saida, null, 2));
    console.log('golden gravado em', alvo);
    for (const [k, v] of Object.entries(saida)) console.log(k, v.status, v.texto.length, 'bytes');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
