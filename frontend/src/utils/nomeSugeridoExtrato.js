/**
 * Nome sugerido para um fornecedor novo, a partir do texto que o banco escreve no extrato.
 * Função PURA (sem React), testável em node: a tabela de casos fica em nomeSugeridoExtrato.casos.js.
 *
 * Regra: tira os termos de OPERAÇÃO bancária em qualquer posição (pix, ted, pagamento, débito, boleto,
 * "de conta"…), CNPJ/CPF, datas e números longos. Se não sobrar um nome com cara de nome, devolve VAZIO —
 * melhor deixar o usuário digitar do que gravar um nome errado que os próximos PIX herdam.
 */

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Termos de operação bancária (comparados sem acento e em minúsculas)
const OPERACAO = new Set([
    'pix', 'ted', 'doc', 'tev', 'dda', 'ordem', 'pagamento', 'pagamentos', 'pagto', 'pgto', 'pag', 'pagar', 'pago',
    'debito', 'deb', 'debitos', 'credito', 'cred', 'creditos', 'boleto', 'boletos', 'bloqueto', 'titulo', 'titulos', 'tit',
    'compe', 'cobranca', 'cobr', 'enviado', 'enviada', 'enviados', 'envio', 'recebido', 'recebida', 'recebimento',
    'efetivado', 'efetivada', 'efetivacao', 'transferencia', 'transferencias', 'transf', 'transferido', 'transferida',
    'conta', 'liquidacao', 'liquid', 'tarifa', 'tarifas', 'documento', 'documentos', 'compra', 'convenio', 'conv',
    'automatico', 'automatica', 'agendado', 'agendada', 'agendamento', 'realizado', 'realizada', 'processado',
    'favorecido', 'beneficiario', 'benef', 'remetente', 'destinatario', 'pagador', 'cartao', 'cart', 'saida', 'entrada',
    'mensagem', 'chave', 'aleatoria', 'cpf', 'cnpj', 'ref', 'referente', 'via', 'dinheiro', 'fatura',
    'bancario', 'bancaria', 'eletronico', 'eletronica', 'autor', 'aut', 'autorizado', 'autorizada', 'autorizacao', 'online'
]);
// Ligações que ficam soltas quando a operação é tirada ("PAGAMENTO DE CONTA ENERGIA")
const LIGACAO = new Set(['de', 'da', 'do', 'dos', 'das', 'para', 'pra', 'por', 'pelo', 'pela', 'pelos', 'pelas', 'a', 'o', 'e', 'em', 'no', 'na', 'ao']);
// Palavras que sozinhas não são nome de fornecedor
const GENERICAS = new Set([
    'ltda', 'me', 'epp', 'eireli', 'sa', 's.a', 'cia', 'banco', 'itau', 'bradesco', 'sicoob', 'sicredi', 'nubank', 'santander',
    'caixa', 'bb', 'inter', 'saque', 'deposito', 'juros', 'iof', 'seguro', 'pacote', 'servico', 'servicos', 'cesta',
    'anuidade', 'tributo', 'tributos', 'imposto', 'impostos', 'darf', 'gps', 'fgts', 'inss', 'simples', 'nacional', 'folha',
    'salario', 'rendimento', 'rendimentos', 'aplicacao', 'resgate', 'mensalidade', 'parcela', 'energia', 'agua', 'luz',
    'telefone', 'internet', 'tributacao', 'estorno', 'devolucao', 'ajuste', 'lancamento', 'saldo', 'total', 'diversos', 'outros', 'app'
]);

const ehOperacao = (p) => OPERACAO.has(semAcento(p));

export function nomeSugeridoExtrato(textoBanco) {
    let t = String(textoBanco || '');
    // CNPJ / CPF (com ou sem máscara) e datas
    t = t.replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, ' ').replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, ' ');
    t = t.replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' ').replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/\b\d{1,2}-\d{1,2}-\d{2,4}\b/g, ' ');
    // números longos / máscaras (conta, protocolo, CPF mascarado)
    t = t.replace(/[\d*.\-/]{6,}/g, ' ').replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ').replace(/[•·●▪]+/g, ' ');

    // separa em palavras; palavra "colada" por . - / _ : só é quebrada se uma das partes for termo de operação
    const palavras = [];
    for (const bruto of t.split(/\s+/).filter(Boolean)) {
        const partes = bruto.split(/[-_:;|,.\/]+/).filter(Boolean);
        if (partes.length > 1 && partes.some(ehOperacao)) palavras.push(...partes);
        else {
            let limpa = bruto.replace(/^[-_:;|,./()\s]+|[-_:;|,/()\s]+$/g, '');
            if (!/^([a-z]\.)+[a-z]?$/i.test(limpa)) limpa = limpa.replace(/\.+$/, ''); // mantém "S.A", tira "LTDA."
            if (limpa) palavras.push(limpa);
        }
    }

    // tira operação bancária e números soltos longos; ligação logo antes de operação também sai
    const ficam = [];
    for (let i = 0; i < palavras.length; i++) {
        const p = palavras[i];
        const n = semAcento(p);
        if (ehOperacao(p)) continue;
        if (/^\d{4,}$/.test(p)) continue;
        if (LIGACAO.has(n) && i + 1 < palavras.length && ehOperacao(palavras[i + 1])) continue;
        ficam.push(p);
    }
    // ligações soltas nas pontas
    while (ficam.length && LIGACAO.has(semAcento(ficam[0]))) ficam.shift();
    while (ficam.length && LIGACAO.has(semAcento(ficam[ficam.length - 1]))) ficam.pop();

    // precisa sobrar nome de verdade: ao menos 2 letras úteis e alguma palavra que não seja genérica
    const letras = ficam.join('').replace(/[^A-Za-zÀ-ÿ]/g, '').length;
    if (letras < 2) return '';
    const soGenerica = ficam.every((p) => GENERICAS.has(semAcento(p).replace(/\.$/, '')) || LIGACAO.has(semAcento(p)) || /^\d{1,3}$/.test(p));
    if (soGenerica) return '';
    return ficam.join(' ').slice(0, 80).trim();
}

// Texto do banco de uma linha do extrato: o nome estruturado do banco, quando há; senão a descrição
export function nomeSugeridoDaLinha(lancamento) {
    return nomeSugeridoExtrato(lancamento?.detalhes?.nome || lancamento?.descricao || '');
}
