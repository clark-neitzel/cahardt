// Teste da lógica do TextoFormatado (roda no Node, sem navegador):  node docs/qa-pedido-claro/teste-texto-formatado.mjs
import assert from 'node:assert/strict';
import { organizarTextoLongo, parseBlocos, parseInline, textoDosBlocos, blocosDoTexto } from '../../frontend/src/components/Luke/textoFormatadoLogica.js';

const semEspaco = (s) => s.replace(/\s+/g, '');
const REAL = 'Pronto, Clarkson! Conciliei os 4 casamentos do extrato do ASAAS de 27/11 (forma de pagamento: boleto): R$ 2.669,00 (Auriverde, NF-e 729600 parc. 2), R$ 1.478,75 (Oesa Alimentos, NF-e 729811 parc. 1), R$ 912,40 (Mercado Bom Preço, NF-e 730002 parc. 3) e R$ 3.250,10 (Casa do Pão, NF-e 730115 parc. 1). Ainda NÃO lancei os R$ 7.000,00 do extrato porque não achei a nota correspondente. Me confirme se posso seguir lançando como despesa avulsa, ou se prefere que eu espere a nota chegar.';

function removerCortes(orig, cortes) {
    let r = ''; let p = 0;
    for (const [a, b] of [...cortes].sort((x, y) => x[0] - y[0])) { r += orig.slice(p, a); p = b; }
    return r + orig.slice(p);
}
function checarSemPerda(orig) {
    const { texto, cortes } = organizarTextoLongo(orig);
    const blocos = parseBlocos(texto);
    assert.equal(semEspaco(textoDosBlocos(blocos)), semEspaco(removerCortes(orig, cortes)), 'nenhum caractere perdido/reordenado');
    return { texto, cortes, blocos };
}

// 1) texto real
{
    const { texto, cortes, blocos } = checarSemPerda(REAL);
    console.log('--- texto organizado ---\n' + texto + '\n');
    assert.equal(cortes.length, 3, 'só os 3 separadores da lista foram descartados');
    assert.deepEqual(blocos.map((b) => b.tipo), ['p', 'ul', 'p', 'p']);
    assert.equal(blocos[1].itens.length, 4);
    assert.ok(blocos[1].itens[0].startsWith('R$ 2.669,00 (Auriverde'));
    assert.ok(blocos[2].linhas[0].startsWith('Ainda NÃO'));
    assert.ok(blocos[3].linhas[0].startsWith('Me confirme'));
    // separadores descartados são só vírgula/"e"
    for (const [a, b] of cortes) assert.match(REAL.slice(a, b), /^(,\s+e\s+|,\s+|;\s+|\s+e\s+)$/);
}
// 2) texto curto não é mexido
{ const t = 'Pronto! Fiz. Ainda falta uma coisa.'; assert.equal(organizarTextoLongo(t).texto, t); }
// 3) texto longo sem gancho nem enumeração: não mexe
{ const t = 'a'.repeat(100) + ' ' + 'b'.repeat(200); assert.equal(organizarTextoLongo(t).texto, t); }
// 4) só 2 itens: não vira lista
{
    const t = 'Conciliei dois casamentos do extrato de hoje: R$ 10,00 (Fulano, NF 1), R$ 20,00 (Beltrano, NF 2). ' + 'x'.repeat(200);
    const r = organizarTextoLongo(t); assert.ok(!r.texto.includes('\n- ')); checarSemPerda(t);
}
// 5) lista seguida de frase que continua ("...), totalizando"): não mexe na lista
{
    const t = 'Lancei ' + 'x'.repeat(280) + ' R$ 1,00 (a), R$ 2,00 (b), R$ 3,00 (c), totalizando R$ 6,00 no mês.';
    assert.ok(!organizarTextoLongo(t).texto.includes('\n- ')); checarSemPerda(t);
}
// 6) já tem marcação: não aplica heurística
{ const t = '**Pronto!** ' + 'palavra '.repeat(60) + '. Ainda falta.'; assert.equal(organizarTextoLongo(t).texto, t); }
{ const t = 'linha um\n' + 'palavra '.repeat(60) + '. Ainda falta.'; assert.equal(organizarTextoLongo(t).texto, t); }
// 7) "Pronto" no começo não gera parágrafo vazio; abreviação "parc." não quebra
{ const { blocos } = checarSemPerda(REAL); assert.ok(!blocos.some((b) => b.tipo === 'p' && b.linhas.every((l) => !l))); }
// 8) markup
{
    const b = parseBlocos('Olá **Ana**, veja:\n- um\n- dois com *ênfase* e `x`\n\n1. primeiro\n2. segundo\nfim');
    assert.deepEqual(b.map((x) => x.tipo), ['p', 'ul', 'ol', 'p']);
    assert.equal(b[1].itens.length, 2);
    const ins = parseInline('Olá **Ana** e *você* e `código` R$ 1.234,56.');
    assert.deepEqual(ins.map((x) => x.t), ['txt', 'b', 'txt', 'i', 'txt', 'code', 'txt', 'rs', 'txt']);
    assert.equal(ins[7].v, 'R$ 1.234,56');
    assert.equal(ins[8].v, '.');
}
// 9) marcação sem par e HTML ficam como texto puro (nunca interpretado)
{
    const ins = parseInline('2 * 3 = 6 e **aberto <script>alert(1)</script> [link](javascript:x)');
    assert.ok(ins.every((x) => x.t === 'txt'));
    assert.equal(ins.map((x) => x.v).join(''), '2 * 3 = 6 e **aberto <script>alert(1)</script> [link](javascript:x)');
    assert.ok(parseInline('snake_case_nome e a*b*c').every((x) => x.t === 'txt'));
}
// 10) texto qualquer: nada se perde
for (const t of ['', '   ', 'Oi', 'R$ 5 e R$ 6 e R$ 7 (x) e ' + 'palavra '.repeat(50) + '. Agora vai. Atenção: cuidado. Falta pouco.']) checarSemPerda(t);
// 11) ***negrito+itálico*** limpo
{
    const ins = parseInline('veja ***isto*** agora');
    assert.deepEqual(ins.map((x) => x.t), ['txt', 'b', 'txt']);
    assert.equal(ins[1].filhos[0].t, 'i');
    assert.equal(textoDosBlocos(parseBlocos('veja ***isto*** agora')), 'veja isto agora');
}
// 12) entradas adversárias de ~50 KB têm de rodar em < 100 ms (nada quadrático)
for (const [nome, unidade] of [['a *', 'a *'], ['* a', '* a'], ['**a ', '**a '], ['***a ', '***a '], ['`a ', '`a '], ['a*b ', 'a*b '], ['*a', '*a'], ['* ', '* ']]) {
    const t = unidade.repeat(Math.ceil(50000 / unidade.length));
    const ini = performance.now();
    const ins = parseInline(t);
    const ms = performance.now() - ini;
    const bs = parseBlocos(t); organizarTextoLongo(t);
    assert.equal(semEspaco(textoDosBlocos(bs)).length > 0, true);
    console.log(`  adversário "${nome}" 50 KB: ${ms.toFixed(1)} ms`);
    assert.ok(ms < 100, `"${nome}" demorou ${ms} ms`);
    void ins;
}
{
    const t = 'R$ 1,00 (a, '.repeat(4000); const ini = performance.now(); organizarTextoLongo(t); const ms = performance.now() - ini;
    console.log(`  organizarTextoLongo com parênteses abertos (48 KB): ${ms.toFixed(1)} ms`); assert.ok(ms < 100);
}
console.log('OK — todos os testes passaram');
