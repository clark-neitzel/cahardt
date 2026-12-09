// Entrega SEM carga (Delivery/balcão) × Caixa — textos e contas que as telas dividem.
// O contrato com o servidor está em docs/devolucao-delivery-caixa/CONTRATO-F2.md.
// Permissões: a tela NÃO recalcula nada — usa os "pode…" que o servidor já manda.

export const reais = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const centavos = (v) => Math.round((Number(v) || 0) * 100) / 100;

const FUSO = 'America/Sao_Paulo';
const valida = (v) => (v && !Number.isNaN(new Date(v).getTime()) ? new Date(v) : null);

/** "01/12" a partir de um instante (fuso de Brasília). '' se não houver data. */
export const diaMes = (instante) => {
    const d = valida(instante);
    return d ? d.toLocaleDateString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit' }) : '';
};

/** "01/12 14:10" */
export const diaMesHora = (instante) => {
    const d = valida(instante);
    return d ? `${diaMes(d)} ${d.toLocaleTimeString('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' })}` : '';
};

/** "01/12" a partir de um dia puro 'YYYY-MM-DD' (data do caixa — sem fuso). */
export const diaMesDeDia = (dia) => String(dia || '').slice(0, 10).split('-').reverse().slice(0, 2).join('/');

/** Mesma regra da tela do motorista e do servidor: Pix "comum" (boleto e dinheiro vêm antes). */
export const ehNomeDePix = (nome) => {
    const n = String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    if (!n || n.includes('boleto') || n.includes('dinheiro') || n.includes('especie')) return false;
    if (n.includes('pix asaas') && n.includes('estornado')) return false;
    return n.includes('pix');
};

// Recusas em que a janela não tem mais o que fazer: mostra o motivo, fecha e recarrega o quadro.
export const CODIGOS_FECHAR_E_RECARREGAR = new Set([
    'RECEBIMENTO_NAO_SE_APLICA', 'ENTREGA_JA_REGISTRADA', 'ETAPA_MUDOU', 'EM_CARGA', 'NAO_FATURADO',
    'PEDIDO_CANCELADO', 'PEDIDO_EXCLUIDO', 'DEVOLVIDO', 'DEVOLUCAO_FINALIZADA', 'FORA_DO_DELIVERY',
    'FORA_DA_ETAPA', 'RECEBIMENTO_JA_LANCADO', 'SEM_ENTREGA', 'PEDIDO_NAO_ENCONTRADO', 'ENTREGA_MUDOU', 'LOCAL_NAO_ESCOLHIDO'
]);

// Alguns textos do servidor trazem "R$ 40.00": na tela o centavo vai com vírgula.
export const mensagemDoErro = (e, padrao = 'Não deu para concluir. Confira a internet e tente de novo.') =>
    String(e?.response?.data?.error || padrao).replace(/R\$\s*(\d+)\.(\d{2})(?!\d)/g, 'R$ $1,$2');

/**
 * Quem pode ficar responsável por uma cobrança — mesmo critério do servidor
 * (backend/services/vendedorCaixa.js): usuário externo (contador) e agente (API) nunca.
 */
export const podeSerResponsavel = (v) => {
    if (!v || v.acessoExterno === true || v.agente === true) return false;
    let permissoes = v.permissoes;
    if (typeof permissoes === 'string') {
        try { permissoes = JSON.parse(permissoes); } catch { permissoes = null; }
    }
    return permissoes?.Usuario_Externo !== true;
};

/** Teclado e mouse (computador/iPad com trackpad): focar um campo não abre o teclado do celular. */
export const temPonteiroFino = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;

const levarFoco = (seletores, soSeSolto) => {
    setTimeout(() => {
        // Com uma janela do caixa aberta, o cursor é dela
        if (document.querySelector('[data-janela-caixa]')) return;
        const ativo = document.activeElement;
        if (soSeSolto && ativo && ativo !== document.body) return;
        for (const seletor of seletores) {
            const alvo = [...document.querySelectorAll(seletor)].find(el => el.getClientRects().length > 0 && !el.disabled);
            if (alvo) { alvo.focus({ preventScroll: true }); return; }
        }
    }, 80);
};

/** Janela fechada sem gravar: só age se o cursor ficou "solto" (quem abriu a janela não existe mais). */
export const devolverFoco = (...seletores) => levarFoco(seletores, true);

/** Depois de gravar: leva o cursor ao primeiro seletor visível (o resultado do que acabou de ser feito). */
export const focarDepoisDeGravar = (...seletores) => levarFoco(seletores, false);

/**
 * Aviso final de quem confirmou o recebimento. Só diz "no caixa" o que a pessoa recebeu de fato:
 * o que ficou para cobrar depois, o PIX confirmado pelo banco e o que já estava pago aparecem
 * à parte, porque não entram no que ela presta.
 *
 * linhas: [{ forma, valor, papel, vendedorNome }] digitadas na janela · pixBanco / jaPago: valores
 * quem: nome de quem recebeu (só no acerto) · dia: "dd/mm" do caixa (só no acerto)
 */
export const avisoDoRecebimento = ({ acerto, linhas = [], pixBanco = 0, jaPago = 0, bonificacao, quem, dia }) => {
    const proprias = linhas.filter(l => !l.papel);
    const aCobrar = linhas.filter(l => l.papel);
    const doCaixa = acerto ? `caixa${quem ? ` de ${quem}` : ''}${dia ? ` (${dia})` : ''}` : 'seu caixa';
    const quemCobra = (l) => {
        if (l.papel === 'ESCRITORIO') return 'o escritório cobrar';
        if (l.papel === 'VENDEDOR') return `${l.vendedorNome || 'o vendedor'} cobrar`;
        return acerto ? `${quem || 'quem recebeu'} cobrar` : 'você cobrar';
    };
    const partes = [];
    if (proprias.length) {
        const total = centavos(proprias.reduce((s, l) => s + Number(l.valor || 0), 0));
        partes.push(`Lançado no ${doCaixa}: ${reais(total)} (${proprias.map(l => l.forma).join(' + ')}).`);
    }
    aCobrar.forEach(l => partes.push(`Em aberto, para ${quemCobra(l)}: ${reais(l.valor)}.`));
    if (pixBanco > 0) partes.push(`PIX confirmado pelo banco, direto na conta da empresa: ${reais(pixBanco)}.`);
    if (jaPago > 0) partes.push(linhas.length || pixBanco > 0 ? `Já estava pago antes: ${reais(jaPago)}.` : 'O pedido já estava pago.');
    if (!partes.length) partes.push(bonificacao ? 'Bonificação: nada a receber.' : 'Nada a receber.');
    if (!proprias.length) partes.push(`Nada a prestar no ${doCaixa}.`);
    return partes;
};

