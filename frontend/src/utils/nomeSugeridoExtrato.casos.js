// Tabela de casos do nomeSugeridoExtrato — rodar: node frontend/src/utils/nomeSugeridoExtrato.casos.js
// (sai com código 1 se algum caso falhar). Os 5 primeiros grupos vêm de extratos reais do QA.
import { nomeSugeridoExtrato } from './nomeSugeridoExtrato.js';

export const CASOS = [
    // --- reprovados pelo QA ---
    ['PIX ENVIADO Pagamento Pix 27.182.818/0001-29 PADARIA NOVA ESTRELA LTDA', 'PADARIA NOVA ESTRELA LTDA'],
    ['PAGAMENTO DE CONTA ENERGIA CELESC 25/11', 'ENERGIA CELESC'],
    ['DÉBITO PAGAMENTO BOLETO - TRANSPORTADORA RAPIDO SUL LTDA', 'TRANSPORTADORA RAPIDO SUL LTDA'],
    ['PIX ENVIADO Pagamento Pix 12345678901234567890 COMERCIAL XYZ LTDA', 'COMERCIAL XYZ LTDA'],
    ['DÉB.TIT.COMPE EFETIVADO', ''],
    // --- já estavam certos ---
    ['TED ENVIADA - MERCADO BOM PRECO LTDA', 'MERCADO BOM PRECO LTDA'],
    ['PIX ENVIADO MARIA SILVA', 'MARIA SILVA'],
    ['TED ENVIADA', ''],
    ['COBRANÇA', ''],
    // --- variações de extratos brasileiros ---
    ['PIX ENVIADO - Pagamento Pix - 12.345.678/0001-90 AGROPECUARIA SANTA FE LTDA', 'AGROPECUARIA SANTA FE LTDA'],           // Sicoob
    ['PIX ENVIADO PARA JOSE CARLOS DA SILVA', 'JOSE CARLOS DA SILVA'],                                                          // Nubank
    ['Transferência enviada pelo Pix - EMBALAGENS VALE DO ITAJAI LTDA - ••• 123.456.789-** - ITAU UNIBANCO', 'EMBALAGENS VALE DO ITAJAI LTDA ITAU UNIBANCO'], // Nubank: o nome do banco que sobra o usuário edita
    ['PAGTO BOLETO BANCARIO - DISTRIBUIDORA DE BEBIDAS SOL LTDA', 'DISTRIBUIDORA DE BEBIDAS SOL LTDA'],                         // Itaú
    ['PIX TRANSF  PADARIA PAO QUENTE 28/11', 'PADARIA PAO QUENTE'],                                                              // Itaú
    ['DEB AUTOR. CELESC DISTRIBUICAO SA', 'CELESC DISTRIBUICAO SA'],                                                            // Bradesco
    ['PAGTO ELETRONICO COBRANCA 12345 FORNECEDOR NORTE LTDA', 'FORNECEDOR NORTE LTDA'],                              // Bradesco
    ['TARIFA PACOTE SERVICOS', ''],                                                                                              // BB
    ['PIX - ENVIADO 28/11 14:32 COOPERATIVA AGRO UNIAO', 'COOPERATIVA AGRO UNIAO'],                                              // BB (data e hora somem)
    ['LIQUIDACAO DE COBRANCA - FRIGORIFICO BOA CARNE EIRELI', 'FRIGORIFICO BOA CARNE EIRELI'],                                   // BB
    ['PAGAMENTO DE TITULO 00190.00009 03456.789012', ''],                                                                        // Sicoob, só números
    ['DOC ENVIADO 33.000.167/0001-01', ''],                                                                                      // só CNPJ
    ['DÉBITO CONVÊNIO TELEFONICA BRASIL', 'TELEFONICA BRASIL'],
    ['COMPRA CARTAO DEBITO COCA-COLA FEMSA', 'COCA-COLA FEMSA'],
    ['PIX ENVIADO CHAVE ALEATORIA LOJA 2 MATRIZ', 'LOJA 2 MATRIZ'],
    ['IOF', '']
];

// Roda direto no node (no navegador este arquivo nem é importado)
if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
    let falhas = 0;
    for (const [entrada, esperado] of CASOS) {
        const saiu = nomeSugeridoExtrato(entrada);
        const ok = saiu === esperado;
        if (!ok) falhas++;
        console.log(`${ok ? 'OK  ' : 'FALHA'} | ${entrada}\n       -> "${saiu}"${ok ? '' : `   (esperado "${esperado}")`}`);
    }
    console.log(`\n${CASOS.length - falhas}/${CASOS.length} casos certos`);
    process.exit(falhas ? 1 : 0);
}
