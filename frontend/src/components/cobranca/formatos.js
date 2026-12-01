// Formatação compartilhada das telas de cobrança (escritório e motorista).
// Todo campo do servidor pode vir null: nada é interpolado sem conferir antes.
import { dataLocalHoje } from '../../utils/dataLocal';

export const fmtMoeda = (v) =>
    `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Datas do financeiro são gravadas "sem hora": ler em UTC para não voltar um dia.
export const fmtData = (d) => (d
    ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: '2-digit' })
    : null);

// Dias corridos desde o vencimento: > 0 vencida, 0 vence hoje, < 0 a vencer, null sem data.
export const diasDeAtraso = (vencimento) => {
    if (!vencimento) return null;
    const venc = Date.parse(`${String(vencimento).slice(0, 10)}T00:00:00Z`);
    const hoje = Date.parse(`${dataLocalHoje()}T00:00:00Z`);
    if (Number.isNaN(venc) || Number.isNaN(hoje)) return null;
    return Math.round((hoje - venc) / 86400000);
};

export const textoVencimento = (vencimento) => {
    const data = fmtData(vencimento);
    if (!data) return null;
    return `${diasDeAtraso(vencimento) > 0 ? 'Venceu' : 'Vence'} ${data}`;
};

export const seloVencimento = (vencimento) => {
    const dias = diasDeAtraso(vencimento);
    if (dias == null || dias < 0) return null;
    if (dias === 0) return { texto: 'Vence hoje', cls: 'bg-amber-100 text-amber-800' };
    return { texto: `Vencida há ${dias} ${dias === 1 ? 'dia' : 'dias'}`, cls: 'bg-red-100 text-red-700' };
};

// "#123" ou "ZZ#123" (especial). null quando o título não nasceu de um pedido.
export const numeroDoPedido = (t) => {
    if (t?.numeroExibicao) return t.numeroExibicao;
    if (t?.pedidoNumero == null) return null;
    return `${t.especial ? 'ZZ#' : '#'}${t.pedidoNumero}`;
};

export const nomeDoTitulo = (t) => {
    const numero = numeroDoPedido(t);
    return numero ? `Pedido ${numero}` : 'Título sem pedido';
};

// "parcela 2/3" só quando há mais de uma (senão é ruído)
export const textoParcela = (t) => (Number(t?.totalParcelas) > 1 && t?.numeroParcela != null
    ? `parcela ${t.numeroParcela}/${t.totalParcelas}`
    : null);

const COR_AVISO = {
    NAO_ENTREGUE: 'bg-amber-100 text-amber-800',
    DEVOLVIDO_NA_ENTREGA: 'bg-amber-100 text-amber-800',
    PARCIALMENTE_INFORMADO: 'bg-blue-100 text-blue-800',
    BOLETO_ATIVO: 'bg-gray-100 text-gray-700'
};
export const corDoAviso = (codigo) => COR_AVISO[codigo] || 'bg-amber-100 text-amber-800';

// Cores seguem o significado do status no app: verde = pago, azul = em andamento, vermelho = cancelado
const COR_BLOQUEIO = {
    AGUARDANDO_BANCO: 'bg-blue-100 text-blue-800',
    AGUARDANDO_CAIXA: 'bg-blue-100 text-blue-800',
    JA_COBRADA: 'bg-blue-100 text-blue-800',
    PAGO_ASAAS: 'bg-green-100 text-green-800',
    TITULO_PAGO: 'bg-green-100 text-green-800',
    TITULO_CANCELADO: 'bg-red-100 text-red-700',
    PEDIDO_CANCELADO: 'bg-red-100 text-red-700',
    PEDIDO_EXCLUIDO: 'bg-red-100 text-red-700',
    EM_CARGA: 'bg-gray-200 text-gray-700',
    // o pagamento entra no fechamento da entrega (de quem for a carga), não aqui
    ENTREGA_DA_MINHA_CARGA: 'bg-blue-100 text-blue-800',
    ENTREGA_EM_CARGA: 'bg-blue-100 text-blue-800'
};
export const corDoBloqueio = (codigo) => COR_BLOQUEIO[codigo] || 'bg-gray-200 text-gray-700';

// `bloqueada` é o campo atual; `jaEmRota` só cobre o instante do deploy em que o servidor ainda é o antigo
export const tituloTravado = (t) => !!(t.bloqueada ?? t.jaEmRota);
// Quanto dá para cobrar (nota livre) / quanto está em aberto (nota travada)
export const valorDoTitulo = (t) => Number((tituloTravado(t) ? t.saldo : (t.saldoCobravel ?? t.saldo)) || 0);
