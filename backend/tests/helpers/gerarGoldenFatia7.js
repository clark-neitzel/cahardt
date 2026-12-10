// Gera o "golden" da Fatia 7: o `dados` (texto JSON exato) de TODOS os endpoints /api/ia-consulta/v1 que a Fatia 7 toca
// (reconhecer-telefone geral e congelados, historico-pedidos, pedido/:numero e POST congelados/pedido — novo, retry idempotente,
// retirada, visitante e erros) com a flag do local de entrega DESLIGADA e o relógio congelado. Foi gerado com o HEAD da Fatia 6
// (commit 8e22e49a) extraído por `git archive HEAD` num diretório temporário (copiando só este gerador e o helper de banco para
// lá) — NUNCA com o código novo —, ANTES de qualquer mudança da Fatia 7.
// É o oráculo do "idêntico a hoje" (tests/localEntregaFatia7.test.js compara contra ele; só `meta.versaoApi` muda, e `meta`
// nem entra aqui: o golden guarda só o `dados`).
// NÃO rode de novo depois de mexer nas rotas — senão o golden passa a refletir o código novo e deixa de provar qualquer coisa.
//   uso: node tests/helpers/gerarGoldenFatia7.js
const fs = require('fs');
const path = require('path');
const H = require('./localEntregaFatia7Banco');

(async () => {
    const saida = await H.rodarGolden(H.DESLIGADO);
    const alvo = path.join(__dirname, 'localEntregaFatia7.golden.json');
    fs.writeFileSync(alvo, JSON.stringify(saida, null, 2));
    console.log('golden gravado em', alvo);
    for (const [k, v] of Object.entries(saida.rotas)) console.log(k.padEnd(22), v.status, v.dados.length, 'bytes');
    console.log('consultas ao local (esperado 0/0/0):', JSON.stringify(saida.consultasAoLocal), 'filas criadas:', saida.filaCriada);
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
