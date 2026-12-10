// Gera o "golden" da Fatia 6: as respostas da separação, conferência do motorista, conferência da carga (itens e bipe),
// Entregas (gerencial e detalhe), dashboard do entregador, estrela de prioridade e os textos do evento da agenda, com a flag do
// local de entrega DESLIGADA. Foi gerado com o HEAD da Fatia 5 (commit a12a4151) extraído por `git archive HEAD` num diretório
// temporário (copiando só este gerador e os helpers para lá) — NUNCA com o código novo —, ANTES de qualquer mudança da Fatia 6.
// É o oráculo do "byte a byte igual a hoje" (tests/localEntregaFatia6.test.js compara contra ele).
// NÃO rode de novo depois de mexer nas rotas — senão o golden passa a refletir o código novo e deixa de provar qualquer coisa.
//   uso: node tests/helpers/gerarGoldenFatia6.js
const fs = require('fs');
const path = require('path');
const H = require('./localEntregaFatia6Banco');

(async () => {
    const saida = { rotas: {}, conferenciaCarga: null, agenda: null };
    for (const nome of Object.keys(H.REQS)) {
        const h = H.montar({ config: H.DESLIGADO });
        try {
            await H.comServidor(async (chamar) => {
                const r = await H.chamarReq(chamar, nome);
                saida.rotas[nome] = { status: r.status, json: H.normalizar(r.json) };
                if (nome.startsWith('prioridade')) saida.rotas[nome].pedidoUpdates = JSON.stringify(h.e.pedidoUpdates);
            });
        } finally { h.restaurar(); }
    }
    {
        const h = H.montar({ config: H.DESLIGADO });
        try {
            saida.conferenciaCarga = await H.rodarConferenciaCarga();
            saida.agenda = H.eventosDaAgenda(h);
        } finally { h.restaurar(); }
    }
    const alvo = path.join(__dirname, 'localEntregaFatia6.golden.json');
    fs.writeFileSync(alvo, JSON.stringify(saida, null, 2));
    console.log('golden gravado em', alvo);
    for (const [k, v] of Object.entries(saida.rotas)) console.log(k, v.status, JSON.stringify(v.json).length, 'bytes');
    console.log('conferenciaCarga', saida.conferenciaCarga.itens.length, 'itens,', saida.conferenciaCarga.bipes.length, 'bipes');
    console.log('agenda', Object.keys(saida.agenda).join(','));
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
