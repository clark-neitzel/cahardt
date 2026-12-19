// O que um telefone do cadastro precisa ter para receber WhatsApp (nov/2026, pergunta do Clarkson).
//
// A Z-API (que o bot da Ana usa) exige o número no formato DDI + DDD + número, só dígitos:
// "5547999998888". O cadastro guarda quase sempre SEM o 55 ("47 99999-8888"): isso é seguro —
// o 55 é colocado na hora do envio. O que NÃO dá para adivinhar é número sem DDD, com DDD que
// não existe ou com dígito a menos/a mais. Esses vão para a Leticia acertar.
//
// DDD 55 (dez/2026): 55 é, ao mesmo tempo, o código do país e o DDD do Rio Grande do Sul. Um número
// de 10/11 dígitos que começa com 55 e forma número válido É DDD 55 (RS) — vale como está, para
// qualquer UF do cadastro, sem ninguém clicar em nada ("55996293920" do Posto 44 Richter, de
// Joinville, vira 5555996293920). Antes o sistema barrava esse caso como `ddd_55` e a cópia do
// pedido nunca saía. O WhatsApp já entende o 55 duplicado; o sistema é que precisava se adequar.
//
// ATENÇÃO: esta régua aceita DDD 55 sem confirmação, mas a do bot (backend/src/services/telefoneBR.js do
// hardt-wpp-bot) NÃO foi alterada (decisão do dono) — hoje elas divergem nesse ponto. Não afeta o envio:
// o bot recebe daqui o número já pronto (55 + DDD + número) e não passa por essa régua. Pura, sem banco.

// DDDs brasileiros em uso (Anatel).
const DDDS = new Set([
    11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28,
    31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49,
    51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69,
    71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89,
    91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

const MOTIVOS = {
    sem_ddd: 'Falta o DDD',
    ddd_55: 'Parece que falta o DDD (tem 55 no lugar do DDD)', // legado: não é mais emitido (dez/2026)
    ddd_invalido: 'DDD não existe',
    tamanho: 'Quantidade de dígitos errada',
    celular_sem_9: 'Celular com 9 dígitos precisa começar com 9',
    numero_invalido: 'Número inválido',
};

/**
 * Avalia um telefone do cadastro.
 *  - `uf` e `ddd55Confirmado`: aceitos por compatibilidade e IGNORADOS (o DDD 55 vale como está,
 *    para qualquer UF, desde dez/2026).
 * Devolve { status, numero, motivo, rotulo }:
 *  - status 'ok'          → já estava com 55 + DDD + número;
 *  - status 'normalizado' → tinha DDD + número; o 55 foi colocado (seguro, sem incomodar ninguém);
 *  - status 'incompleto'  → não dá para mandar com segurança (motivo/rotulo dizem por quê);
 *  - status 'vazio'       → sem número.
 * `numero` = só dígitos com 55 (o formato da Z-API) quando dá para usar; senão null.
 */
function avaliarTelefone(raw, { uf, ddd55Confirmado = false } = {}) { // eslint-disable-line no-unused-vars
    let d = String(raw ?? '').replace(/\D/g, '');
    if (!d) return { status: 'vazio', numero: null, motivo: null, rotulo: null };
    d = d.replace(/^0+/, ''); // "047 ..." (zero do interurbano)
    const incompleto = (motivo) => ({ status: 'incompleto', numero: null, motivo, rotulo: MOTIVOS[motivo] });
    let nacional;
    let status;
    if ((d.length === 12 || d.length === 13) && d.startsWith('55')) { nacional = d.slice(2); status = 'ok'; }
    else if (d.length === 10 || d.length === 11) { nacional = d; status = 'normalizado'; }
    else if (d.length === 8 || d.length === 9) return incompleto('sem_ddd');
    else return incompleto('tamanho');
    if (new Set(nacional).size === 1) return incompleto('numero_invalido'); // 0000000000, 9999999999…
    const ddd = Number(nacional.slice(0, 2));
    const numero = nacional.slice(2);
    if (!DDDS.has(ddd)) return incompleto('ddd_invalido');
    if (numero.length === 9 && numero[0] !== '9') return incompleto('celular_sem_9');
    if (numero[0] === '0' || numero[0] === '1') return incompleto('numero_invalido');
    return { status, numero: `55${nacional}`, motivo: null, rotulo: null };
}

/** Atalho: número pronto para a Z-API (55 + DDD + número) ou null. */
function numeroWhatsapp(raw, opts) {
    return avaliarTelefone(raw, opts).numero;
}

module.exports = { DDDS, MOTIVOS, avaliarTelefone, numeroWhatsapp };
