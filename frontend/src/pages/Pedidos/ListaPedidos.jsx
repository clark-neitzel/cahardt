import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, X, AlertCircle, AlertTriangle, Package, ChevronDown, ChevronUp, Printer, CheckSquare, Square, Trash2, Calendar, User, Filter, Pencil, CheckCircle, RotateCcw, MessageCircle, XCircle, Loader2, List, FileEdit, Send, RefreshCw, FileCheck, Receipt, Bell, FileText, ExternalLink, Truck, CircleDollarSign, Zap, MapPin, Ban, Tag, Undo2, Wallet, Mail, Info, Clock, MoreHorizontal, MessageSquare } from 'lucide-react';
import pedidoService from '../../services/pedidoService';
import EntregarEm, { enderecoDoCadastro } from '../../components/EntregarEm';
import { ModalEnderecoEntrega } from '../../components/CamposEnderecoEntrega';
import { useModalLocalEntrega } from '../../components/LocalEntrega/useModalLocalEntrega';
import { localParaExibir, cidadeDaEntrega, bairroDaEntrega } from '../../components/LocalEntrega/lojaUtils';
import api, { API_URL } from '../../services/api';
import amostraService from '../../services/amostraService';
import { dataLocalHoje } from '../../utils/dataLocal';
import vendedorService from '../../services/vendedorService';
import SelectBusca from '../../components/SelectBusca';
import { opcoesVendedorFiltro, somenteAtivos } from '../../utils/vendedoresFiltro';
import FiltroPeriodo, { usePeriodoSalvo } from '../../components/FiltroPeriodo';
import { useFiltrosSalvos, useFiltroSalvo } from '../../hooks/useFiltrosSalvos';
import { useAuth } from '../../contexts/AuthContext';
import toast from 'react-hot-toast';
import ListaDevolucoes from './ListaDevolucoes';
import ClientePopup from '../Rota/ClientePopup';
import asaasService from '../../services/asaasService';
import BoletosAsaasModal from '../Financeiro/BoletosAsaasModal';
import LinhaDoTempoPedido from '../../components/historico/LinhaDoTempoPedido';
import ObservacoesPedido, { SeloObservacoes } from '../../components/ObservacoesPedido';
import { TarjaAvisoPreco, SeloPrecoItem } from '../../components/AvisoPrecoTabela';
import { TarjaAvisoCompra, SeloCompraItem } from '../../components/AvisoCompraCliente';
import PixAvulsoModal from './PixAvulsoModal';
import EnviarNotaEmailModal from './EnviarNotaEmailModal';
import ImprimirLoteModal from './ImprimirLoteModal';
import EtiquetaPedidoModal from './EtiquetaPedidoModal';
import ModalCancelarAmostra from './ModalCancelarAmostra';
import ModalDevolucao from './ModalDevolucao';
import MenuAcoesPortal from './MenuAcoesPortal';
import devolucaoService from '../../services/devolucaoService';
import { podeDevolverPeloPedido, pedidoNoAlcance, pedidoAceitaDevolucao } from '../../utils/devolucaoPeloPedido';
import { fmtNumero } from '../../utils/numeroPedido';
import PageHeader from '../../components/PageHeader';
import JanelaRecebimento from '../../components/EntregaCaixa/JanelaRecebimento';
import JanelaDesfazerEntrega from '../../components/EntregaCaixa/JanelaDesfazerEntrega';
import SituacaoNoCaixa from '../../components/EntregaCaixa/SituacaoNoCaixa';
import { focarDepoisDeGravar } from '../../utils/entregaCaixa';
import EstadoVazio from '../../components/EstadoVazio';
import SeloInadimplencia from '../../components/SeloInadimplencia';
import PopupContasEmAberto from '../../components/PopupContasEmAberto';
import CampoNumero from '../../components/CampoNumero';
import ModalCadastroACorrigir from '../../components/ModalCadastroACorrigir';
import { nomeVenda, nomeClienteVenda } from '../../utils/nomeCliente'; // fantasia em cima, razão como linha secundária
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { erroCadastroACorrigir, mensagemCadastroACorrigir } from '../../utils/cadastroACorrigir';

// Encaixe de entrega: NÃO é campo do Pedido — o NovoPedido.jsx grava o prefixo "ENCAIXE DE
// ENTREGA" na 1ª linha de `observacoes` (com ou sem o resto do texto do vendedor embaixo).
// Aqui separamos o marcador (vira selo) do restante (vira o texto de observação exibido).
const PREFIXO_ENCAIXE = 'ENCAIXE DE ENTREGA';
const getEncaixeInfo = (pedido) => {
    const obs = (pedido.observacoes || '').trim();
    const ehEncaixe = obs.toUpperCase().startsWith(PREFIXO_ENCAIXE);
    if (!ehEncaixe) return { encaixe: false, obsExibida: obs };
    // Laço: pedidos antigos podem ter o prefixo repetido (duplicava a cada edição)
    let resto = obs;
    while (resto.toUpperCase().startsWith(PREFIXO_ENCAIXE)) resto = resto.slice(PREFIXO_ENCAIXE.length).trim();
    return { encaixe: true, obsExibida: resto };
};

// Pedido "faturado" = RECEBIDO no app (faturamento local/especial aprovado) ou FATURADO no CA.
// Enquanto não faturar, a linha leva a pílula dourada NOVO (pedido do dono, 07/2026).
const pedidoFaturado = (p) => p.statusEnvio === 'RECEBIDO' || p.situacaoCA === 'FATURADO';

// Pedido com NF-e viva — autorizada ou em processamento na SEFAZ (nota do app) ou emitida
// no Conta Azul. Nesse caso não dá mais para cancelar nem excluir: o documento fiscal já
// existe e o caminho é cancelar a NF-e na SEFAZ / emitir devolução.
const notaFiscalViva = (p) => !!p.nfeChave || (p.notasFiscaisApp || []).some(
    n => n.tipo !== 'DEVOLUCAO' && ['AUTORIZADO', 'PROCESSANDO'].includes(n.status)
);

// Estado fiscal da venda — a decisão é do SERVIDOR (`pedido.situacaoFiscal`, que já ignora nota
// de teste/homologação, pedido cancelado e pedido com nota autorizada do Conta Azul). A tela NÃO
// recalcula: se o campo não vier (servidor antigo durante o deploy), não acusa nada.
// RECUSADA / CANCELADA (nota cancelada na SEFAZ) só valem para pedido que consta FATURADO.
const estadoNotaVenda = (p) => {
    const sit = p?.situacaoFiscal?.situacao;
    if (!sit || p.especial || p.bonificacao || p.cancelado) return null;
    if (sit === 'PROCESSANDO') return p.situacaoCA === 'FATURADO' ? 'PROCESSANDO' : null;
    if (p.situacaoCA !== 'FATURADO') return null;
    if (sit === 'RECUSADA') return 'RECUSADA';
    if (sit === 'CANCELADA') return 'CANCELADA';
    return null;
};

// Pedido que consta FATURADO mas cuja nota foi recusada/cancelada: não existe DANFE para ele.
// Fica fora de "Selecionar faturados" e da impressão em lote (servidor antigo, sem o campo: false).
const semNotaValida = (p) => ['RECUSADA', 'CANCELADA'].includes(estadoNotaVenda(p));

// Bonificação COM nota: chip do estado da NF-e. A decisão de ALARMAR é do SERVIDOR (`pedido.situacaoFiscal`):
// vermelho só quando RECUSADA/CANCELADA; NAO_SE_APLICA (pedido cancelado, devolvido por inteiro, bonificação
// "sem nota" com erro antigo) não mostra chip nenhum. `notaApp` só dá o número/rótulo. Se o campo não vier
// (servidor antigo durante o deploy), mantém o comportamento anterior (lê o status de `notaApp`).
// Devolve null quando não há nada a mostrar (bonificação "sem nota" nunca tem nota).
const estadoNotaBonificacao = (pedido) => {
    const n = pedido.notaApp;
    const sf = pedido.situacaoFiscal;
    const sit = sf?.situacao;
    if (sit === 'NAO_SE_APLICA') return null;
    if (sit === 'RECUSADA') return { texto: n?.status === 'DENEGADO' ? 'Denegada' : 'Erro', cls: 'bg-red-100 text-red-700' };
    if (sit === 'CANCELADA') return { texto: 'Nota cancelada', cls: 'bg-red-100 text-red-700' };
    if (sit === 'PROCESSANDO') return { texto: 'Processando', cls: 'bg-amber-100 text-amber-700' };
    if (sit === 'AUTORIZADA') {
        const num = sf.numero ?? n?.numero;
        return { texto: num != null ? `NF ${num} autorizada` : 'NF autorizada', cls: 'bg-green-100 text-green-800' };
    }
    if (!n) return pedido.nfBonificacao ? { texto: 'Aguardando emissão', cls: 'bg-amber-100 text-amber-700' } : null;
    if (sit) { // SEM_NOTA com registro do app que o servidor não considera (ex.: teste/homologação): sem alarme
        return pedido.nfBonificacao ? { texto: 'Aguardando emissão', cls: 'bg-amber-100 text-amber-700' } : null;
    }
    // Servidor antigo (sem `situacaoFiscal`): comportamento de antes
    if (n.status === 'PROCESSANDO') return { texto: 'Processando', cls: 'bg-blue-100 text-blue-800' };
    if (n.status === 'AUTORIZADO') return { texto: n.numero != null ? `NF ${n.numero} autorizada` : 'NF autorizada', cls: 'bg-green-100 text-green-800' };
    if (n.status === 'ERRO') return { texto: 'Erro', cls: 'bg-red-100 text-red-700' };
    if (n.status === 'CANCELADO') return { texto: 'Nota cancelada', cls: 'bg-red-100 text-red-700' };
    return { texto: n.status || '—', cls: 'bg-gray-100 text-gray-700' };
};

// Nota viva (autorizada ou a caminho da SEFAZ): a escolha com/sem nota não muda mais
const notaBonificacaoViva = (pedido) => ['AUTORIZADO', 'PROCESSANDO'].includes(pedido.notaApp?.status);

// Selo de devolução do pedido (lista e popup). Só conta devolução ATIVA (a revertida some; o servidor também
// zera devolucaoFinalizada na reversão). Escopo vem de pedido.devolucoes[]; se há devolução finalizada mas
// as devoluções não vieram, rótulo neutro (não afirmar total sem saber).
const seloDevolucao = (pedido) => {
    if (!pedido) return null;
    const ativas = (pedido.devolucoes || []).filter(d => !d.status || d.status === 'ATIVA');
    if (ativas.length > 0) {
        return ativas.some(d => d.escopo === 'TOTAL')
            ? { texto: 'DEVOLVIDO', cls: 'bg-red-100 text-red-700', dica: 'Pedido devolvido por inteiro' }
            : { texto: 'DEVOLVIDO PARCIAL', cls: 'bg-amber-100 text-amber-700', dica: 'Parte dos itens do pedido foi devolvida' };
    }
    if (pedido.devolucaoFinalizada) return { texto: 'COM DEVOLUÇÃO', cls: 'bg-amber-100 text-amber-700', dica: 'Este pedido tem devolução registrada' };
    return null;
};

const fmtMoeda = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDataHora = (d) => d ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const fmtData = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';

// Marca do Asaas (a azul) para os botões de boleto/PIX no pedido
const AsaasIcon = ({ className }) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <rect x="1" y="1" width="22" height="22" rx="6" fill="#0030b9" />
        <path
            d="M12 5.6c-3.8 0-6.4 2.9-6.4 6.4s2.6 6.4 6.4 6.4c1.5 0 2.8-.5 3.8-1.3l.5.9h2.1v-6c0-3.5-2.6-6.4-6.4-6.4Zm0 3.1c1.8 0 3.2 1.5 3.2 3.3 0 1.9-1.4 3.3-3.2 3.3s-3.2-1.4-3.2-3.3c0-1.8 1.4-3.3 3.2-3.3Z"
            fill="#fff"
        />
    </svg>
);

const ListaPedidos = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { user } = useAuth();
    const [highlightId, setHighlightId] = useState(null);
    
    // Filtros persistentes por usuário/tela. Busca livre NÃO persiste.
    const [filtros, setFiltros] = useFiltrosSalvos('lista-pedidos', {
        embarqueNumero: '',
        motorista: '',
        vendedorId: ''
    });

    // "Só clientes em atraso": filtrado no SERVIDOR (soEmAtraso=1) — a lista é paginada
    const [soEmAtraso, setSoEmAtraso] = useFiltroSalvo('lista-pedidos:soEmAtraso', false);
    const [popupInad, setPopupInad] = useState(null); // { id, nome }
    // Aba Amostras: "Só sem carga" (lembrado por usuário) — ignora o período de propósito,
    // senão a amostra esquecida de semanas atrás some do filtro justamente quando mais importa
    const [soSemCarga, setSoSemCarga] = useFiltroSalvo('lista-pedidos:amostrasSemCarga', false);
    const [resumoAmostras, setResumoAmostras] = useState(null); // { semCarga, vermelhas } — contador da sub-aba (não persiste)
    const [amostraAlvo, setAmostraAlvo] = useState(null);       // amostra destacada vinda de ?amostra=<id>

    // Datas em FiltroPeriodo (persistem o PRESET por usuário). Padrão: sem limite.
    const [perEntrega, ctlEntrega] = usePeriodoSalvo('lista-pedidos:entrega', 'todo');
    const [perCriacao, ctlCriacao] = usePeriodoSalvo('lista-pedidos:criacao', 'todo');
    const [perVencimento, ctlVencimento] = usePeriodoSalvo('lista-pedidos:vencimento', 'todo');

    // Objeto no formato antigo (dataEntregaDe/Ate...) consumido pelas buscas e pelo
    // ListaDevolucoes. Sobrescreve qualquer data absoluta que tenha ficado salva no
    // localStorage da era dos inputs de data.
    const filtrosComDatas = React.useMemo(() => ({
        ...filtros,
        dataEntregaDe: perEntrega.de,
        dataEntregaAte: perEntrega.ate,
        dataCriacaoDe: perCriacao.de,
        dataCriacaoAte: perCriacao.ate,
        vencimentoDe: perVencimento.de,
        vencimentoAte: perVencimento.ate,
        soEmAtraso: !!soEmAtraso,
        semCarga: !!soSemCarga,
    }), [filtros, perEntrega, perCriacao, perVencimento, soEmAtraso, soSemCarga]);
    const [busca, setBusca] = useState('');
    const [buscaServer, setBuscaServer] = useState('');
    const debounceRef = useRef(null);

    // Paginação: carrega TAM_PAGINA por vez + botão "Carregar mais"
    const TAM_PAGINA = 50;
    const [pedidos, setPedidos] = useState([]);
    const [total, setTotal] = useState(0);
    const [pagina, setPagina] = useState(1);
    const [contagens, setContagens] = useState(null); // { TODOS, ABERTO, ENVIAR, ... } do backend
    const [loadingMais, setLoadingMais] = useState(false);
    const [loading, setLoading] = useState(true);
    const [selectedPedido, setSelectedPedido] = useState(null);
    const [clientePopup, setClientePopup] = useState(null); // ficha rápida (mesma da Rota) aberta pelo nome do cliente
    const [abaAtiva, setAbaAtiva] = useState(() => {
        return localStorage.getItem('pedidos_aba_ativa') || 'pedidos';
    }); // 'pedidos' | 'especiais' | 'bonificacao' | 'amostras'

    useEffect(() => {
        localStorage.setItem('pedidos_aba_ativa', abaAtiva);
    }, [abaAtiva]);

    // Se chegou vindo de um novo pedido salvo, abre a aba correta e destaca
    useEffect(() => {
        const st = location.state;
        if (!st || !st.highlightId) return;
        const abaAlvo = st.bonificacao ? 'bonificacao' : st.especial ? 'especiais' : 'pedidos';
        setAbaAtiva(abaAlvo);
        setFiltroStatus('TODOS');
        setHighlightId(st.highlightId);
        navigate(location.pathname, { replace: true, state: null });
    }, [location, navigate]);

    // Vindo da Central de Pendências ("ver todos"/"Abrir" do bloco de cliente em atraso):
    // /pedidos?soEmAtraso=1&aba=especiais liga o filtro "Só clientes em atraso" e abre a aba certa.
    useEffect(() => {
        const q = new URLSearchParams(location.search);
        if (q.get('soEmAtraso') !== '1') return;
        const aba = q.get('aba');
        if (['pedidos', 'especiais', 'bonificacao'].includes(aba)) setAbaAtiva(aba);
        setSoEmAtraso(true);
        setFiltroStatus('TODOS');
        navigate(location.pathname, { replace: true, state: location.state });
    }, [location.search]); // eslint-disable-line

    // Vindo da Central de Pendências / Cargas: /pedidos?aba=amostras&semCarga=1&amostra=<id>
    // abre a sub-aba Amostras, liga "Só sem carga" e destaca a amostra (não depende de soEmAtraso).
    useEffect(() => {
        const q = new URLSearchParams(location.search);
        if (q.get('aba') !== 'amostras') return;
        setAbaAtiva('amostras');
        if (q.get('semCarga') === '1') setSoSemCarga(true);
        const alvo = q.get('amostra');
        if (alvo) { setAmostraAlvo(alvo); setExpandedAmostra(alvo); }
        navigate(location.pathname, { replace: true, state: location.state });
    }, [location.search]); // eslint-disable-line

    useEffect(() => {
        if (!highlightId || loading) return;
        const el = document.getElementById(`pedido-row-${highlightId}`);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        const t = setTimeout(() => setHighlightId(null), 4000);
        return () => clearTimeout(t);
    }, [highlightId, loading, pedidos]);
    const [aprovando, setAprovando] = useState(null);
    const [amostras, setAmostras] = useState([]);
    const [loadingAmostras, setLoadingAmostras] = useState(false);
    const [expandedAmostra, setExpandedAmostra] = useState(null);

    // Contador vermelho/âmbar no nome da sub-aba: amostras abertas sem carga que ESTE usuário enxerga
    const carregarResumoAmostras = useCallback(async () => {
        try {
            const r = await amostraService.resumoAbertas();
            setResumoAmostras({ hoje: r?.hoje || null, semCarga: Number(r?.semCarga) || 0, vermelhas: Number(r?.vermelhas) || 0 });
        } catch { /* contador é secundário: sem ele a aba continua funcionando */ }
    }, []);
    useEffect(() => { carregarResumoAmostras(); }, [carregarResumoAmostras, abaAtiva]);

    // Rola até a amostra destacada assim que a lista chega
    useEffect(() => {
        if (!amostraAlvo || loadingAmostras || abaAtiva !== 'amostras') return;
        const el = document.getElementById(`amostra-row-${amostraAlvo}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const t = setTimeout(() => setAmostraAlvo(null), 5000);
        return () => clearTimeout(t);
    }, [amostraAlvo, loadingAmostras, amostras, abaAtiva]);
    const [todosVendedores, setTodosVendedores] = useState([]);
    const [showFilters, setShowFilters] = useState(false);
    const [filtroStatus, setFiltroStatus] = useFiltroSalvo('lista-pedidos:filtroStatus', 'TODOS');
    // Chip "com nota recusada": filtro em memória sobre o que já está carregado (não persiste de propósito)
    const [soNotaRecusada, setSoNotaRecusada] = useState(false);
    // Aba Bonificações: com nota / sem nota / nota pendente (filtrado no servidor)
    const [filtroNota, setFiltroNota] = useFiltroSalvo('lista-pedidos:notaBonificacao', 'todas');
    const [contagensNota, setContagensNota] = useState(null); // { com, sem, pendente } do backend
    const [menuAcoes, setMenuAcoes] = useState(null);         // pedidoId com o menu Ações aberto
    // Cartão da lista: no celular "Mostrar mais" (por cartão) e "⋯ Mais ações" (um aberto por vez). Não persistem.
    const ehDesktop = useMediaQuery('(min-width: 768px)');
    const [maisAbertos, setMaisAbertos] = useState(() => new Set());
    const [menuMaisId, setMenuMaisId] = useState(null);
    useEffect(() => {
        if (!menuMaisId) return undefined;
        // fecha o "⋯ Mais ações" ao tocar/clicar fora do botão e do painel
        const fora = (e) => {
            const alvo = e.target;
            if (alvo?.closest && alvo.closest(`[data-menu-mais="${menuMaisId}"]`)) return;
            setMenuMaisId(null);
        };
        document.addEventListener('pointerdown', fora);
        return () => document.removeEventListener('pointerdown', fora);
    }, [menuMaisId]);
    // trocar de aba fecha os menus do cartão (senão o da Bonificação reaparece aberto ao voltar)
    useEffect(() => { setMenuAcoes(null); setMenuMaisId(null); }, [abaAtiva]);
    const [mudandoNota, setMudandoNota] = useState(null);     // pedidoId trocando com/sem nota
    const [cadastroBloqueio, setCadastroBloqueio] = useState(null); // 403 CADASTRO_A_CORRIGIR ao emitir NF
    const [emitindoNota, setEmitindoNota] = useState(null);   // pedidoId em emissão de NF-e
    const emitindoNotaRef = useRef(null);                     // guarda síncrona: o state só trava após o render
    // Aviso de reversão de bonificação com NF-e autorizada. É MODAL DO APP, não
    // window.confirm: no iPad/iOS o 2º diálogo nativo seguido pode ser suprimido
    // ("impedir diálogos adicionais") e a reversão falharia em silêncio.
    // Guarda os dados por cópia — recarregar a lista não desmonta o aviso.
    const [avisoNotaReversao, setAvisoNotaReversao] = useState(null); // { pedidoId, numero, numeroNota }

    const podeAprovar = user?.permissoes?.Pode_Aprovar_Especial || user?.permissoes?.admin;
    const podeReverter = user?.permissoes?.Pode_Reverter_Especial || user?.permissoes?.admin;
    const podeAprovarBonificacao = user?.permissoes?.Pode_Aprovar_Bonificacao || user?.permissoes?.admin;
    const podeReverterBonificacao = user?.permissoes?.Pode_Reverter_Bonificacao || user?.permissoes?.admin;
    const podeExcluirPedido = user?.permissoes?.Pode_Excluir_Pedido || user?.permissoes?.admin;
    // Espelham EXATAMENTE o backend: quem cria bonificação muda a escolha da nota;
    // quem emite NF emite também a de bonificação.
    const podeCriarBonificacao = user?.permissoes?.admin || user?.permissoes?.Pode_Criar_Bonificacao;
    const podeEmitirNF = user?.permissoes?.admin || user?.permissoes?.Pode_Emitir_NF;
    // Espelha o checkVerOuDevolucao de notasFiscaisRoutes.js (GET /:id/danfe):
    // sem uma destas três, baixar a DANFE volta 403.
    const podeBaixarDanfeNota = user?.permissoes?.admin
        || user?.permissoes?.Pode_Acessar_Notas_Fiscais
        || user?.permissoes?.Pode_Fazer_Devolucao;

    // Boletos Asaas direto do pedido (espelha o checkPodeCobrar do backend)
    const podeBoletoAsaas = user?.permissoes?.admin || user?.permissoes?.Pode_Baixar_Contas_Receber
        || user?.permissoes?.Pode_Executar_Entregas || user?.permissoes?.Pode_Ver_Todas_Entregas;
    const [asaasDisponivel, setAsaasDisponivel] = useState(false);
    const [boletosModal, setBoletosModal] = useState(null); // { pedidoId, clienteNome, pedidoNumero }
    const [pixModal, setPixModal] = useState(null); // { id, numero, especial, clienteNome, valorSugerido }
    const [loteModal, setLoteModal] = useState(null); // { pedidoIds } ou { amostraIds } p/ impressão em lote
    const [etiquetaAmostra, setEtiquetaAmostra] = useState(null); // amostra (do card) p/ a etiqueta 100×120
    const [cancelandoAmostra, setCancelandoAmostra] = useState(null); // amostra no modal "Cancelar amostra" (com motivo)
    const [etiquetaPedido, setEtiquetaPedido] = useState(null);   // pedido (do card) p/ a etiqueta 100×120
    const [gerandoDanfe, setGerandoDanfe] = useState(null); // pedidoId com DANFE em geração
    const [emailNota, setEmailNota] = useState(null);   // { notaId, numero, subtitulo } — janela "Enviar nota por e-mail"
    const [versaoEmail, setVersaoEmail] = useState(0);   // sobe após um envio: a linha do tempo busca de novo
    const [convertendo, setConvertendo] = useState(null); // pedidoId em conversão especial→pedido
    const [detalheExtra, setDetalheExtra] = useState(null); // detalhe completo do pedido do modal (parcelas, cobranças, NFs)
    const [editandoEndereco, setEditandoEndereco] = useState(null); // { pedidoId, rotulo } — janela "Endereço de entrega"

    // DANFE (PDF da NF-e emitida no CA) — o backend baixa o XML autorizado e gera o PDF
    const handleDanfe = async (pedido) => {
        setGerandoDanfe(pedido.id);
        try {
            const resp = await api.get(`/pedidos/${pedido.id}/danfe`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([resp.data], { type: 'application/pdf' }));
            window.open(url, '_blank'); // visualização de documento (como link externo)
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (e) {
            let msg = 'Erro ao gerar a DANFE.';
            try { msg = JSON.parse(await e.response.data.text()).error || msg; } catch (_) { /* mantém genérica */ }
            toast.error(msg, { duration: 10000 }); // motivo da SEFAZ é longo: tempo para ler
        } finally {
            setGerandoDanfe(null);
        }
    };
    useEffect(() => {
        if (!podeBoletoAsaas) return;
        asaasService.status()
            .then(s => setAsaasDisponivel(!!s.configurado))
            .catch(() => setAsaasDisponivel(false));
    }, [podeBoletoAsaas]);
    const podeExcluirEspecial = user?.permissoes?.Pode_Excluir_Especial || user?.permissoes?.admin;
    const podeExcluirBonificacao = user?.permissoes?.Pode_Excluir_Bonificacao || user?.permissoes?.admin;
    const podeExcluirAmostra = user?.permissoes?.Pode_Excluir_Amostra || user?.permissoes?.admin;
    const podeVerTodosVendedores = user?.permissoes?.admin || user?.permissoes?.pedidos?.clientes === 'todos';
    const podeReatribuirVendedor = user?.permissoes?.admin || user?.permissoes?.Pode_Reatribuir_Vendedor;
    // `permissoes.pedidos` é OBJETO ({view, edit, clientes}) — `edit === true` é o
    // espelho exato do gate usado em RotaLeads.jsx; `!!perms.pedidos` liberaria até
    // quem só LÊ a aba (regra do projeto, não repetir esse bug).
    // Etiqueta 100×120: espelha o backend (impressaoEtiquetasRoutes.podeOrigem 'PEDIDO')
    const podeEtiquetaPedido = user?.permissoes?.admin || user?.permissoes?.pedidos?.view === true || user?.permissoes?.pedidos?.edit === true;
    const podeCriarPedido = user?.permissoes?.admin || user?.permissoes?.pedidos?.edit === true;
    // Botão "Devolver" (cartão e detalhe) — mesma expressão do servidor
    const podeDevolver = podeDevolverPeloPedido(user?.permissoes);
    const mostraDevolverNoCartao = (p) => podeDevolver && pedidoNoAlcance(user, p) && pedidoAceitaDevolucao(p);
    const [devolvendo, setDevolvendo] = useState(null);   // dados do pedido na janela de devolução
    const [elegDetalhe, setElegDetalhe] = useState(null); // { id, dados, erro } do pedido aberto no detalhe
    const [versaoEleg, setVersaoEleg] = useState(0);      // força conferir de novo
    const [versaoObs, setVersaoObs] = useState(0);        // informação acrescentada: linha do tempo busca de novo
    // "Lançar no caixa" / "Desfazer entrega" (entrega sem carga) — o servidor diz quem pode (entregaCaixa)
    const [janelaCaixa, setJanelaCaixa] = useState(null); // { tipo: 'lancar'|'desfazer', pedidoId }
    const [reatribuindo, setReatribuindo] = useState(false);
    const [novoVendedorId, setNovoVendedorId] = useState('');
    
    const [revertendo, setRevertendo] = useState(null);
    const [cancelando, setCancelando] = useState(null); // pedidoId em cancelamento
    const [selecionados, setSelecionados] = useState(new Set());
    const [pendencias, setPendencias] = useState(null);

    // WhatsApp: { [id]: { status: 'enviando'|'ok'|'erro', motivo?: string } }
    const [whatsappStatus, setWhatsappStatus] = useState({});

    const getWsStatus = (id) => whatsappStatus[id]?.status || whatsappStatus[id]; // compat string ou objeto
    const getWsMotivo = (id) => whatsappStatus[id]?.motivo || '';
    const getWsTitle = (id, pedido) => {
        const st = getWsStatus(id);
        if (st === 'ok') return 'WhatsApp enviado!';
        if (st === 'erro') {
            const motivo = getWsMotivo(id) || pedido?.whatsappErro || 'Falha no envio';
            return `Erro: ${motivo}`;
        }
        return 'Enviar via WhatsApp';
    };

    const handleEnviarWhatsapp = async (id, tipo = 'pedido') => {
        setWhatsappStatus(prev => ({ ...prev, [id]: { status: 'enviando' } }));
        try {
            if (tipo === 'amostra') {
                await amostraService.enviarWhatsapp(id);
            } else {
                await pedidoService.enviarWhatsapp(id);
            }
            setWhatsappStatus(prev => ({ ...prev, [id]: { status: 'ok' } }));
            toast.success('WhatsApp enviado!');
        } catch (error) {
            const motivo = error.response?.data?.motivo || 'Erro ao enviar';
            setWhatsappStatus(prev => ({ ...prev, [id]: { status: 'erro', motivo } }));
            toast.error(motivo);
        }
    };

    // Monta os params comuns (datas/embarque/motorista/vendedor) a partir dos filtros
    const montarParamsFiltro = useCallback((f) => {
        const params = {};
        if (f.dataEntregaDe && f.dataEntregaAte) {
            params.dataVendaDe = f.dataEntregaDe;
            params.dataVendaAte = f.dataEntregaAte;
        }
        if (f.dataCriacaoDe && f.dataCriacaoAte) {
            params.createdAtDe = f.dataCriacaoDe;
            params.createdAtAte = f.dataCriacaoAte;
        }
        if (f.vencimentoDe) params.vencimentoDe = f.vencimentoDe;
        if (f.vencimentoAte) params.vencimentoAte = f.vencimentoAte;
        if (f.embarqueNumero) params.embarqueNumero = f.embarqueNumero;
        if (f.motorista) params.motorista = f.motorista;
        if (f.vendedorId) params.vendedorId = f.vendedorId;
        if (f.soEmAtraso) params.soEmAtraso = '1';
        return params;
    }, []);

    // Carrega uma página. pg === 1 reinicia a lista; pg > 1 acrescenta (Carregar mais).
    // Resposta velha não pode sobrescrever a nova (aba/filtro trocado no meio da busca)
    const seqCarga = useRef(0);
    const carregar = useCallback(async (pg, aba, f, status, buscaSrv, notaBon) => {
        const primeira = pg === 1;
        const minhaCarga = ++seqCarga.current;
        if (primeira) setLoading(true); else setLoadingMais(true);
        try {
            const params = { ...montarParamsFiltro(f) };
            if (buscaSrv) params.busca = buscaSrv;

            // Aba de amostras: serviço próprio, sem paginação (lista menor)
            if (aba === 'amostras') {
                setLoadingAmostras(true);
                const amostraParams = { ...params };
                if (f.dataEntregaDe && f.dataEntregaAte) {
                    amostraParams.dataEntregaDe = f.dataEntregaDe;
                    amostraParams.dataEntregaAte = f.dataEntregaAte;
                    delete amostraParams.dataVendaDe;
                    delete amostraParams.dataVendaAte;
                }
                if (f.semCarga) {
                    // "Só sem carga": o período NÃO vale (a amostra esquecida pode ser antiga)
                    delete amostraParams.dataEntregaDe; delete amostraParams.dataEntregaAte;
                    delete amostraParams.dataVendaDe; delete amostraParams.dataVendaAte;
                    delete amostraParams.createdAtDe; delete amostraParams.createdAtAte;
                    amostraParams.semCarga = 1;
                }
                const data = await amostraService.listar(amostraParams);
                if (minhaCarga !== seqCarga.current) { return; }
                setAmostras(data);
                setLoadingAmostras(false);
                return;
            }

            // Aba de devoluções: renderiza componente próprio (ListaDevolucoes) — nada a buscar aqui
            if (aba === 'devolucoes') return;

            // Abas de pedidos/especiais/bonificação: paginado no servidor
            params.pagina = pg;
            params.tamanhoPagina = TAM_PAGINA;
            if (status && status !== 'TODOS') params.statusRapido = status;
            if (aba === 'bonificacao') {
                params.bonificacao = 'true';
                if (notaBon && notaBon !== 'todas') params.notaBonificacao = notaBon;
            } else {
                params.especial = aba === 'especiais' ? 'true' : 'false';
                params.bonificacao = 'false';
            }

            const data = await pedidoService.listar(params);
            if (minhaCarga !== seqCarga.current) return; // chegou depois de uma busca mais nova
            const items = data.items || [];
            setTotal(data.total || 0);
            if (primeira) {
                setPedidos(items);
                if (data.contagens) setContagens(data.contagens);
                setContagensNota(data.contagensNota || null);
            } else {
                setPedidos(prev => [...prev, ...items]);
            }

            // Inicializar status WhatsApp a partir dos dados persistidos
            const wsStatus = {};
            items.forEach(p => {
                if (p.whatsappEnviado) wsStatus[p.id] = { status: 'ok' };
                else if (p.whatsappErro) wsStatus[p.id] = { status: 'erro', motivo: p.whatsappErro };
            });
            setWhatsappStatus(prev => ({ ...prev, ...wsStatus }));

            // Pendências (banner) em paralelo — só na 1ª página
            if (primeira) {
                const pendenciaParams = {};
                if (f.dataEntregaDe) pendenciaParams.dataVendaDe = f.dataEntregaDe;
                if (f.dataEntregaAte) pendenciaParams.dataVendaAte = f.dataEntregaAte;
                pedidoService.resumoPendencias(pendenciaParams).then(setPendencias).catch(() => {});
            }
        } catch (error) {
            console.error("Erro ao carregar dados", error);
            toast.error("Erro ao carregar lista.");
        } finally {
            if (minhaCarga === seqCarga.current) {
                setLoading(false);
                setLoadingMais(false);
            }
        }
    }, [montarParamsFiltro]);

    // Recarrega a 1ª página sempre que aba, filtros, status ou busca (debounced) mudam
    useEffect(() => {
        setPagina(1);
        setAvisoNotaReversao(null); // trocou de aba/filtro: o aviso não fica preso na tela
        carregar(1, abaAtiva, filtrosComDatas, filtroStatus, buscaServer, filtroNota);
    }, [carregar, abaAtiva, filtrosComDatas, filtroStatus, buscaServer, filtroNota]);

    // Detalhe completo do pedido do modal (parcelas, cobranças Asaas, NF-e, conversão) —
    // buscado ao abrir; as seções aparecem quando chega (o modal já abre com o que a lista tem)
    useEffect(() => {
        setDetalheExtra(null);
        const id = selectedPedido?.id;
        if (!id) return;
        let ativo = true;
        pedidoService.detalhar(id)
            .then(d => { if (ativo && d?.id === id) setDetalheExtra(d); })
            .catch(() => { /* modal segue com os dados da lista */ });
        return () => { ativo = false; };
    }, [selectedPedido?.id]);

    // Detalhe aberto: o servidor diz se dá para devolver — e, se não der, o motivo
    useEffect(() => {
        setElegDetalhe(null);
        const id = selectedPedido?.id;
        if (!id || !podeDevolver || !pedidoNoAlcance(user, selectedPedido)) return;
        let ativo = true;
        devolucaoService.elegibilidade(id)
            .then(dados => { if (ativo) setElegDetalhe({ id, dados, erro: null }); })
            .catch(e => { if (ativo) setElegDetalhe({ id, dados: null, erro: e.response?.data?.error || 'Não deu para conferir se este pedido pode ser devolvido.' }); });
        return () => { ativo = false; };
    }, [selectedPedido?.id, selectedPedido?.situacaoCA, selectedPedido?.statusEnvio, selectedPedido?.cancelado, selectedPedido?.devolucaoFinalizada, podeDevolver, versaoEleg]); // eslint-disable-line react-hooks/exhaustive-deps

    const abrirDevolucao = (p) => setDevolvendo({
        pedidoId: p.id,
        numero: p.numero,
        rotulo: fmtNumero(p),
        clienteNome: p.cliente?.NomeFantasia || p.cliente?.Nome || 'Cliente Desconhecido',
        especial: !!p.especial,
        bonificacao: !!p.bonificacao,
        statusEntrega: p.statusEntrega,
        valorPedido: (p.itens?.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0) || 0) + Number(p.valorFrete || 0),
        idVendaContaAzul: p.idVendaContaAzul
    });

    // Atualiza só o pedido devolvido (sem recarregar a lista: o scroll não volta ao topo)
    const aoDevolver = (devolucao) => {
        const id = devolvendo?.pedidoId;
        setDevolvendo(null);
        if (!id) return;
        const aplicar = (p, extra) => {
            if (!p || p.id !== id) return p;
            const novo = { ...p, devolucaoFinalizada: true, ...extra };
            // boleto/PIX em aberto cancelado no registro: o check do cartão deixa de valer
            if (Number(devolucao?.cobrancasCanceladas || 0) > 0) {
                if (novo.asaasBoleto === 'PENDENTE') delete novo.asaasBoleto;
                if (novo.asaasPix === 'PENDENTE') delete novo.asaasPix;
            }
            return novo;
        };
        setPedidos(prev => prev.map(p => aplicar(p)));
        setSelectedPedido(prev => aplicar(prev));
        pedidoService.detalhar(id)
            .then(d => {
                if (d?.id !== id) return;
                const extra = { devolucoes: (d.devolucoes || []).filter(x => !x.status || x.status === 'ATIVA') };
                setPedidos(prev => prev.map(p => aplicar(p, extra)));
                setSelectedPedido(prev => aplicar(prev, extra));
                setDetalheExtra(atual => (atual?.id === id ? d : atual));
            })
            .catch(() => { /* a devolução já foi registrada; a lista se acerta ao recarregar */ });
        setVersaoEleg(v => v + 1);
    };

    // Informações acrescentadas: troca só este pedido (lista e popup), sem recarregar nem rolar.
    // Se houve gravação (ou recusa por mudança no pedido), a linha do tempo busca de novo.
    const aoMudarObservacoes = (pedidoId, lista, houveGravacao) => {
        const aplicar = (p) => (!p || p.id !== pedidoId ? p : { ...p, observacoesAdicionais: lista });
        setPedidos(prev => prev.map(aplicar));
        setSelectedPedido(prev => aplicar(prev));
        setDetalheExtra(prev => aplicar(prev));
        if (houveGravacao) setVersaoObs(v => v + 1);
    };

    // Depois de lançar/desfazer no caixa: atualiza só o pedido (o especial pago em Pix muda de número)
    const atualizarEntregaCaixa = () => {
        const id = janelaCaixa?.pedidoId;
        if (!id) return;
        pedidoService.detalhar(id)
            .then(d => {
                if (d?.id !== id) return;
                const campos = ['numero', 'especial', 'statusEntrega', 'dataEntrega'];
                const aplicar = (p) => (!p || p.id !== id
                    ? p
                    : { ...p, ...Object.fromEntries(campos.filter(c => d[c] !== undefined).map(c => [c, d[c]])) });
                setPedidos(prev => prev.map(aplicar));
                setSelectedPedido(prev => aplicar(prev));
                setDetalheExtra(atual => (atual?.id === id ? d : atual));
                setVersaoEleg(v => v + 1);
                // O botão usado (Lançar/Desfazer) sai da tela: o cursor vai para o quadro "Entrega"
                focarDepoisDeGravar('[data-secao-entrega]');
            })
            .catch(() => toast.error('Gravado, mas não deu para atualizar a tela. Feche o pedido e abra de novo.'));
    };

    // Depois de gravar o endereço de entrega/link: traz o pedido de novo e troca só os campos de endereço
    // (o servidor omite o campo quando não há dado — por isso aplicamos o valor mesmo undefined)
    const aoSalvarEnderecoEntrega = () => {
        const id = editandoEndereco?.pedidoId;
        if (!id) return;
        pedidoService.detalhar(id)
            .then(d => {
                if (d?.id !== id) return;
                const aplicar = (p) => {
                    if (!p || p.id !== id) return p;
                    return {
                        ...p,
                        enderecoEntregaPedido: d.enderecoEntregaPedido,
                        kitFestaPedido: p.kitFestaPedido
                            ? { ...p.kitFestaPedido, enderecoEntrega: d.kitFestaPedido?.enderecoEntrega, linkLocalizacao: d.kitFestaPedido?.linkLocalizacao, divergeCadastro: d.kitFestaPedido?.divergeCadastro }
                            : p.kitFestaPedido
                    };
                };
                setPedidos(prev => prev.map(aplicar));
                setSelectedPedido(prev => aplicar(prev));
                setDetalheExtra(atual => (atual?.id === id ? d : atual));
            })
            .catch(() => toast.error('Endereço gravado, mas não deu para atualizar a tela. Feche o pedido e abra de novo.'));
    };

    // Depois de escolher/alterar o local de entrega: traz o pedido de novo e troca só o que depende do local
    // (o servidor omite `localEntrega` quando a entrega volta ao cadastro — por isso aplicamos mesmo undefined)
    const aoSalvarLocalEntrega = (id) => {
        pedidoService.detalhar(id)
            .then(d => {
                if (d?.id !== id) return;
                // Trocar o local pode apagar o endereço/link digitado no pedido: reaplica esses campos também (mesmo undefined)
                const aplicar = (p) => (!p || p.id !== id ? p : {
                    ...p,
                    localEntrega: d.localEntrega,
                    clienteTemOutraLoja: d.clienteTemOutraLoja,
                    enderecoEntregaPedido: d.enderecoEntregaPedido,
                    kitFestaPedido: p.kitFestaPedido
                        ? { ...p.kitFestaPedido, enderecoEntrega: d.kitFestaPedido?.enderecoEntrega, linkLocalizacao: d.kitFestaPedido?.linkLocalizacao, divergeCadastro: d.kitFestaPedido?.divergeCadastro }
                        : p.kitFestaPedido
                });
                setPedidos(prev => prev.map(aplicar));
                setSelectedPedido(prev => aplicar(prev));
                setDetalheExtra(atual => (atual?.id === id ? d : atual));
            })
            .catch(() => toast.error('Local gravado, mas não deu para atualizar a tela. Feche o pedido e abra de novo.'));
    };
    const { abrir: abrirLocal, modal: modalLocal } = useModalLocalEntrega(aoSalvarLocalEntrega);

    const carregarMais = () => {
        const nova = pagina + 1;
        setPagina(nova);
        carregar(nova, abaAtiva, filtrosComDatas, filtroStatus, buscaServer, filtroNota);
    };

    const handleBuscaChange = (valor) => {
        setBusca(valor);
        clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => setBuscaServer(valor.trim()), 400);
    };

    useEffect(() => {
        if (podeVerTodosVendedores || podeReatribuirVendedor) {
            vendedorService.listar().then(v => {
                const list = Array.isArray(v) ? v : (v?.vendedores || []);
                setTodosVendedores(list);
            }).catch(() => {});
        }
    }, [podeVerTodosVendedores, podeReatribuirVendedor]);

    const handleReatribuirVendedor = async () => {
        if (!selectedPedido || !novoVendedorId) return;
        if (novoVendedorId === selectedPedido.vendedorId) {
            toast.error('Selecione um vendedor diferente do atual.');
            return;
        }
        setReatribuindo(true);
        try {
            const { pedido } = await pedidoService.reatribuirVendedor(selectedPedido.id, novoVendedorId);
            toast.success('Vendedor reatribuído.');
            setSelectedPedido(prev => prev ? { ...prev, vendedorId: pedido.vendedorId, vendedor: pedido.vendedor } : prev);
            setPedidos(prev => prev.map(p => p.id === pedido.id ? { ...p, vendedorId: pedido.vendedorId, vendedor: pedido.vendedor } : p));
            setNovoVendedorId('');
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao reatribuir vendedor.');
        } finally {
            setReatribuindo(false);
        }
    };

    // Trava de "cliente em atraso" na APROVAÇÃO (espelha o servidor: bloqueiaVenda + admin/Pode_Vender_Inadimplente).
    // Bonificação não trava. Permissão de aprovar continua necessária — a de inadimplente é ADICIONAL.
    const inadSel = selectedPedido?.inadimplencia || null;
    const podeLiberarInad = !!(user?.permissoes?.admin || user?.permissoes?.Pode_Vender_Inadimplente);
    const travaInad = !!inadSel?.bloqueiaVenda && !selectedPedido?.bonificacao;
    const travadoParaMim = travaInad && !podeLiberarInad;
    const assumirResp = travaInad && podeLiberarInad;
    const classeBtnInad = (corNormal) => travadoParaMim
        ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
        : assumirResp ? 'bg-orange-500 hover:bg-orange-600 text-white w-full sm:w-auto justify-center' : corNormal;
    const rotuloInad = (normal, verbo) => assumirResp ? `Assumir responsabilidade e ${verbo}` : normal;
    const confirmarResponsabilidade = () => !assumirResp || window.confirm(
        `Este cliente tem ${Number(inadSel?.totalVencido || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em atraso.\n\nSe continuar, o seu nome fica registrado na observação do pedido como responsável por esta venda. Continuar?`
    );
    const avisoTravaInad = travadoParaMim ? (
        <p data-aviso-trava-inad className="w-full text-xs font-semibold text-red-600">Só um responsável pode liberar este pedido.</p>
    ) : assumirResp ? (
        <p className="w-full text-xs text-orange-700">Ao aprovar, seu nome fica na observação do pedido como responsável pela venda a cliente em atraso.</p>
    ) : null;
    const msgErroAcao = (error, padrao) => {
        const d = error?.response?.data;
        if (d?.codigo === 'CLIENTE_EM_ATRASO') toast.error(d.error || 'Cliente em atraso: só um responsável pode liberar este pedido.', { duration: 9000, style: { maxWidth: '600px' } });
        else toast.error(d?.error || padrao);
    };

    const handleAprovarEspecial = async (pedidoId) => {
        if (!podeAprovar) return;
        if (travadoParaMim) return;
        if (!confirmarResponsabilidade()) return;
        try {
            setAprovando(pedidoId);
            await pedidoService.aprovarEspecial(pedidoId);
            toast.success('Pedido especial aprovado!');
            setPedidos(prev => prev.map(p =>
                p.id === pedidoId ? { ...p, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO' } : p
            ));
            if (selectedPedido?.id === pedidoId) {
                setSelectedPedido(prev => ({ ...prev, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO' }));
            }
        } catch (error) {
            msgErroAcao(error, 'Erro ao aprovar pedido.');
        } finally {
            setAprovando(null);
        }
    };

    const handleReverterEspecial = async (pedidoId) => {
        if (!podeReverter) return;
        if (!window.confirm('Tem certeza que deseja reverter este pedido para ABERTO? A conta a receber será cancelada.')) return;
        try {
            setRevertendo(pedidoId);
            await pedidoService.reverterEspecial(pedidoId);
            toast.success('Pedido revertido para ABERTO!');
            setPedidos(prev => prev.map(p =>
                p.id === pedidoId ? { ...p, statusEnvio: 'ABERTO', situacaoCA: null } : p
            ));
            if (selectedPedido?.id === pedidoId) {
                setSelectedPedido(prev => ({ ...prev, statusEnvio: 'ABERTO', situacaoCA: null }));
            }
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao reverter pedido.');
        } finally {
            setRevertendo(null);
        }
    };

    // Conversão manual: especial → pedido com NF (qualquer forma de recebimento).
    // Mesmo motor da conversão automática por PIX — o registro só muda de aba.
    const handleConverterEspecial = async (pedido) => {
        if (!podeAprovar) return;
        if (travadoParaMim) return;
        if (!confirmarResponsabilidade()) return;
        if (!window.confirm(`Converter o especial ZZ#${pedido.numero ?? '?'} em pedido com NF?\n\nEle ganha número novo na sequência oficial, vai para a fila de faturamento/NF-e e leva junto entrega, carga e tudo que já foi recebido (dinheiro, PIX, boleto).\n\nNão dá para desfazer.`)) return;
        try {
            setConvertendo(pedido.id);
            const { data } = await api.post(`/pedidos/${pedido.id}/converter-especial`);
            toast.success(data?.message || 'Pedido convertido! Ele agora está na aba Pedidos.', { duration: 8000 });
            // Sai da aba Especiais (o registro mudou de aba, não foi excluído)
            setPedidos(prev => prev.filter(p => p.id !== pedido.id));
            setSelectedPedido(null);
        } catch (error) {
            msgErroAcao(error, 'Erro ao converter o pedido.');
        } finally {
            setConvertendo(null);
        }
    };

    const handleAprovarBonificacao = async (pedidoId) => {
        if (!podeAprovarBonificacao) return;
        try {
            setAprovando(pedidoId);
            await pedidoService.aprovarBonificacao(pedidoId);
            toast.success('Bonificação aprovada!');
            setPedidos(prev => prev.map(p =>
                p.id === pedidoId ? { ...p, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO' } : p
            ));
            if (selectedPedido?.id === pedidoId) {
                setSelectedPedido(prev => ({ ...prev, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO' }));
            }
        } catch (error) {
            msgErroAcao(error, 'Erro ao aprovar bonificação.');
        } finally {
            setAprovando(null);
        }
    };

    // Recarrega a 1ª página com os filtros da tela (usado depois das ações do menu)
    const recarregarLista = () => {
        setPagina(1);
        carregar(1, abaAtiva, filtrosComDatas, filtroStatus, buscaServer, filtroNota);
    };

    // Corrigir a escolha do vendedor enquanto a NF-e não saiu (PATCH /pedidos/:id/nf-bonificacao)
    const handleMudarNfBonificacao = async (pedido, novoValor) => {
        if (!podeCriarBonificacao) return;
        setMenuAcoes(null);
        const rotulo = novoValor ? 'COM nota fiscal' : 'SEM nota fiscal';
        if (!window.confirm(`Marcar a bonificação BN#${pedido.numero} como ${rotulo}?`)) return;
        setMudandoNota(pedido.id);
        try {
            const data = await pedidoService.definirNfBonificacao(pedido.id, novoValor);
            toast.success(`Bonificação marcada como ${rotulo}.`);
            // Atualiza a linha na hora com o que o servidor devolveu (quem mudou e quando)
            if (data?.pedido) {
                setPedidos(prev => prev.map(p => p.id === pedido.id ? { ...p, ...data.pedido } : p));
            }
            recarregarLista();
        } catch (error) {
            // 400/403/409 chegam com a explicação em português já pronta do backend
            toast.error(error.response?.data?.error || 'Não foi possível mudar a escolha da nota.', { duration: 7000 });
            recarregarLista();
        } finally {
            setMudandoNota(null);
        }
    };

    // Emitir a NF-e da bonificação sem sair da lista (mesma rota da fila do Financeiro)
    const handleEmitirNfBonificacao = async (pedido) => {
        if (!podeEmitirNF) return;
        if (emitindoNotaRef.current) return;   // clique duplo: o 2º não dispara nada
        emitindoNotaRef.current = pedido.id;
        setMenuAcoes(null);
        setEmitindoNota(pedido.id);
        try {
            await api.post(`/notas-fiscais/emitir/${pedido.id}`);
            toast.success(`NF-e da bonificação BN#${pedido.numero} enviada para emissão.`);
            recarregarLista();
        } catch (error) {
            const b = erroCadastroACorrigir(error);
            if (b) setCadastroBloqueio({ clienteNome: pedido.cliente?.Nome || pedido.cliente?.nome || '', ...b });
            else toast.error(error.response?.data?.error || 'Erro ao emitir a NF-e da bonificação.', { duration: 7000 });
            recarregarLista();
        } finally {
            emitindoNotaRef.current = null;
            setEmitindoNota(null);
        }
    };

    // DANFE da nota emitida pelo app (a do CA tem rota própria — handleDanfe acima)
    const handleDanfeNotaApp = async (pedido) => {
        const notaId = pedido.notaApp?.id;
        if (!notaId) return;
        setMenuAcoes(null);
        setGerandoDanfe(pedido.id);
        try {
            const resp = await api.get(`/notas-fiscais/${notaId}/danfe`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([resp.data], { type: 'application/pdf' }));
            window.open(url, '_blank'); // visualização de documento (como link externo)
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (e) {
            let msg = 'Erro ao gerar a DANFE.';
            try { msg = JSON.parse(await e.response.data.text()).error || msg; } catch (_) { /* mantém genérica */ }
            toast.error(msg);
        } finally {
            setGerandoDanfe(null);
        }
    };

    // Executa a reversão. `confirmado` = o usuário já aceitou o aviso da NF-e autorizada
    // (é o que o backend exige em `{ confirmarComNotaEmitida: true }`).
    const executarReversaoBonificacao = async (pedidoId, confirmado) => {
        setRevertendo(pedidoId);
        try {
            await pedidoService.reverterBonificacao(pedidoId, confirmado ? { confirmarComNotaEmitida: true } : undefined);
            toast.success('Bonificação revertida para ABERTO!');
            setPedidos(prev => prev.map(p =>
                p.id === pedidoId ? { ...p, statusEnvio: 'ABERTO', situacaoCA: null } : p
            ));
            if (selectedPedido?.id === pedidoId) {
                setSelectedPedido(prev => ({ ...prev, statusEnvio: 'ABERTO', situacaoCA: null }));
            }
            setAvisoNotaReversao(null);
        } catch (error) {
            const dados = error.response?.data;
            // 409 + exigeConfirmacao: a BN# tem NF-e AUTORIZADA e o backend só reverte
            // com o aceite explícito. Abre o aviso DENTRO do app (ver comentário do estado).
            if (!confirmado && error.response?.status === 409 && dados?.exigeConfirmacao) {
                const pedido = pedidos.find(p => p.id === pedidoId);
                setAvisoNotaReversao({
                    pedidoId,
                    numero: pedido?.numero ?? null,
                    numeroNota: dados.numeroNota ?? null,
                });
                return;
            }
            toast.error(dados?.error || 'Erro ao reverter bonificação.', { duration: 8000 });
            setAvisoNotaReversao(null);
        } finally {
            setRevertendo(null);
        }
    };

    const handleReverterBonificacao = async (pedidoId) => {
        if (!podeReverterBonificacao) return;
        if (!window.confirm('Tem certeza que deseja reverter esta bonificação para ABERTO?')) return;
        await executarReversaoBonificacao(pedidoId, false);
    };

    const handleExcluirPedido = async (pedido) => {
        const tipo = pedido.bonificacao ? 'bonificação' : pedido.especial ? 'pedido especial' : 'pedido';
        if (!window.confirm(`Tem certeza que deseja excluir este ${tipo}? Esta ação não pode ser desfeita.`)) return;
        try {
            await pedidoService.excluir(pedido.id);
            toast.success('Pedido excluído com sucesso!');
            setPedidos(prev => prev.filter(p => p.id !== pedido.id));
            if (selectedPedido?.id === pedido.id) setSelectedPedido(null);
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao excluir pedido.');
        }
    };

    // Cancelar pedido: a venda não vai acontecer, mas o registro fica no histórico.
    // Sai da fila de faturamento/NF e a emissão da nota passa a ser recusada.
    const handleCancelarPedido = async (pedido) => {
        const motivo = window.prompt(
            `Cancelar o pedido #${pedido.numero || '—'} de ${pedido.cliente?.NomeFantasia || pedido.cliente?.Nome || 'cliente'}?\n\n` +
            'O pedido continua no histórico, mas sai da fila de faturamento e não vai mais emitir NF-e.\n\n' +
            'Motivo do cancelamento:'
        );
        if (motivo === null) return; // desistiu
        setCancelando(pedido.id);
        try {
            const res = await pedidoService.cancelar(pedido.id, motivo);
            toast.success('Pedido cancelado.');
            const patch = {
                cancelado: true,
                canceladoEm: res?.pedido?.canceladoEm || new Date().toISOString(),
                motivoCancelamento: motivo || null,
            };
            setPedidos(prev => prev.map(p => p.id === pedido.id ? { ...p, ...patch } : p));
            if (selectedPedido?.id === pedido.id) setSelectedPedido(prev => ({ ...prev, ...patch }));
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao cancelar pedido.');
        } finally {
            setCancelando(null);
        }
    };

    const handleExcluirAmostra = async (amostraId) => {
        if (!window.confirm('Tem certeza que deseja excluir esta amostra? Esta ação não pode ser desfeita.')) return;
        try {
            await amostraService.excluir(amostraId);
            toast.success('Amostra excluída com sucesso!');
            setAmostras(prev => prev.filter(a => a.id !== amostraId));
            carregarResumoAmostras();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao excluir amostra.');
        }
    };

    // Cancelada com motivo: o card fica na lista como "Cancelada" (com motivo/quem/quando) e sai da carga
    const handleAmostraCancelada = (resp) => {
        const nova = resp?.amostra;
        if (nova?.id) {
            setAmostras(prev => prev.map(a => a.id === nova.id
                ? { ...a, ...nova, status: 'CANCELADA', embarqueId: null, embarque: null }
                : a));
            setSelecionados(prev => { const s = new Set(prev); s.delete(nova.id); return s; });
        }
        setCancelandoAmostra(null);
        carregarResumoAmostras();
    };

    const handleAvancarAmostra = async (amostraId, statusAtual) => {
        const proximoStatus = { 'SOLICITADA': 'PREPARACAO', 'PREPARACAO': 'LIBERADO' };
        const proximo = proximoStatus[statusAtual];
        if (!proximo) return;
        try {
            await amostraService.atualizarStatus(amostraId, proximo);
            setAmostras(prev => prev.map(a => a.id === amostraId ? { ...a, status: proximo } : a));
            carregarResumoAmostras();
            toast.success(`Amostra movida para ${proximo}`);
        } catch (error) {
            toast.error('Erro ao atualizar status da amostra.');
        }
    };

    const statusAmostraLabels = {
        'SOLICITADA': 'Solicitada',
        'PREPARACAO': 'Preparação',
        'LIBERADO': 'Liberado',
        'ENTREGUE': 'Entregue',
        'CANCELADA': 'Cancelada',
    };

    const statusAmostraCores = {
        'SOLICITADA': 'bg-blue-100 text-blue-800',
        'PREPARACAO': 'bg-yellow-100 text-yellow-800',
        'LIBERADO': 'bg-emerald-100 text-emerald-800',
        'ENTREGUE': 'bg-green-100 text-green-800',
        'CANCELADA': 'bg-red-100 text-red-700',
    };

    const StatusBadge = ({ status, title, grande = false }) => {
        const colors = {
            'ABERTO': 'bg-gray-100 text-gray-800',
            'ENVIAR': 'bg-blue-100 text-blue-800',
            'SINCRONIZANDO': 'bg-yellow-100 text-yellow-800',
            'RECEBIDO': 'bg-green-100 text-green-800',
            'ERRO': 'bg-red-100 text-red-800',
            'EXCLUIDO': 'bg-red-100 text-red-700'
        };
        const colorClass = colors[status] || 'bg-gray-100 text-gray-800';
        return (
            <span
                className={`px-2 py-1 flex-shrink-0 inline-flex leading-tight font-semibold rounded-full ${grande ? 'text-[11px] whitespace-nowrap' : 'text-[10px]'} ${colorClass} ${title ? 'cursor-help' : ''}`}
                title={title || undefined}
            >
                {status}
            </span>
        );
    };

    // Abre a ficha rápida do cliente (mesma da aba Rota) a partir do nome no card.
    // stopPropagation é obrigatório: o card inteiro já tem onClick próprio (expandir/selecionar
    // pedido) e o clique no nome não pode disparar isso também. Sem cliente/lead, não faz nada.
    const abrirFichaCliente = (e, alvo) => {
        e.stopPropagation();
        if (!alvo) return;
        setClientePopup(alvo);
    };

    const toggleSelecao = (id) => {
        setSelecionados(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // Faturados com DANFE (fora os de nota recusada/cancelada) — base do "Selecionar faturados"
    const pedidosSelecionaveis = pedidos.filter(p => p.situacaoCA === 'FATURADO' && !semNotaValida(p));
    const qtdSemNotaValida = pedidos.filter(semNotaValida).length;
    const pedidosVisiveis = soNotaRecusada ? pedidos.filter(semNotaValida) : pedidos;

    const toggleTodosFiltrados = () => {
        // Amostras: seleciona todas (menos canceladas); demais abas: só faturados
        const ids = abaAtiva === 'amostras'
            ? amostras.filter(a => a.status !== 'CANCELADA').map(a => a.id)
            : pedidosSelecionaveis.map(p => p.id);
        const todosJaSelecionados = ids.length > 0 && ids.every(id => selecionados.has(id));
        if (todosJaSelecionados) { setSelecionados(new Set()); return; }
        setSelecionados(new Set(ids));
        if (abaAtiva !== 'amostras' && qtdSemNotaValida > 0) {
            toast(`${qtdSemNotaValida} pedido(s) com nota recusada ou cancelada ficaram de fora.`, { icon: '⚠️', duration: 6000 });
        }
    };

    // Não misturar seleção de pedidos com amostras ao trocar de aba
    useEffect(() => { setSelecionados(new Set()); setSoNotaRecusada(false); }, [abaAtiva]);

    const handlePrintPedido = async (pedido) => {
        try {
            await pedidoService.registrarImpressao(pedido.id);
            setPedidos(prev => prev.map(p => p.id === pedido.id ? { ...p, impressoEm: new Date().toISOString() } : p));
            if (selectedPedido?.id === pedido.id) {
                setSelectedPedido(prev => ({ ...prev, impressoEm: new Date().toISOString() }));
            }
        } catch (error) {
            console.error('Erro ao registrar impressão', error);
        }
        navigate(`/pedidos/imprimir/${pedido.id}`);
    };

    // Impressão em lote nova (DANFEs 2 vias + boletos / recibo do especial)
    const imprimirSelecionados = async () => {
        if (selecionados.size === 0) return;
        const idsArray = Array.from(selecionados);
        if (abaAtiva === 'amostras') {
            // Amostras: só o recibo (sem registro de impressão nem conferência de boleto)
            setLoteModal({ amostraIds: idsArray });
            return;
        }
        // Nota recusada/cancelada = sem DANFE: avisa e pula (mesmo padrão do "sem NF-e" do modal do lote)
        const puladosLote = pedidos.filter(p => selecionados.has(p.id) && semNotaValida(p));
        const idsLote = idsArray.filter(id => !puladosLote.some(p => p.id === id));
        if (idsLote.length === 0) {
            toast.error(`${puladosLote.length} pedido(s) com nota recusada ou cancelada não têm DANFE para imprimir.`, { duration: 6000 });
            return;
        }
        try {
            await Promise.all(idsLote.map(id => pedidoService.registrarImpressao(id)));
            const now = new Date().toISOString();
            setPedidos(prev => prev.map(p => idsLote.includes(p.id) ? { ...p, impressoEm: now } : p));
        } catch (error) {
            console.error('Erro ao registrar impressões em lote', error);
        }
        setLoteModal({ pedidoIds: idsLote, pulados: puladosLote.map(p => ({ id: p.id, numero: p.numero ?? p.id })) });
    };

    // Padrão = tudo limpo (períodos inclusive). "Limpar" volta a este estado.
    const filtrosPadrao = React.useMemo(() => (
        { embarqueNumero: '', motorista: '', vendedorId: '' }
    ), []);

    const isFiltroAtivo = React.useMemo(() => {
        if (filtros.vendedorId) return true;
        if (!perEntrega.padrao || !perCriacao.padrao || !perVencimento.padrao) return true;
        if (filtros.embarqueNumero || filtros.motorista) return true;
        if (soEmAtraso) return true;
        if (soSemCarga && abaAtiva === 'amostras') return true;
        return false;
    }, [filtros, perEntrega, perCriacao, perVencimento, soEmAtraso, soSemCarga, abaAtiva]);

    const limparFiltros = () => {
        setFiltros({ ...filtrosPadrao });
        ctlEntrega.limpar();
        ctlCriacao.limpar();
        ctlVencimento.limpar();
        setBusca('');
        setBuscaServer('');
        setFiltroStatus('TODOS');
        setSoEmAtraso(false);
        setSoSemCarga(false);
    };

    // Ação do estado vazio: se tem filtro/busca/status ativo, oferece limpar;
    // senão, oferece criar (só pra quem tem permissão) — nunca as duas ao mesmo tempo.
    const temFiltroOuBuscaAtiva = isFiltroAtivo || !!busca.trim() || filtroStatus !== 'TODOS';
    const acaoEstadoVazio = temFiltroOuBuscaAtiva
        ? { label: 'Limpar filtros', onClick: limparFiltros }
        : (podeCriarPedido ? { label: '+ Novo pedido', onClick: () => navigate('/pedidos/novo') } : undefined);

    // Retorno do render
    return (
        <>
        <div className="w-full py-3 sm:py-5 overflow-x-hidden px-3 sm:px-0">
            {/* Topbar */}
            <PageHeader icon={Package} cor="blue" titulo="Pedidos" className="!p-0 mb-4" />

            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3 sm:p-4 mb-4">
                <div className="flex gap-2 w-full">
                    <div className="relative flex-1 min-w-0">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                        <input
                            autoFocus
                            type="text"
                            placeholder="Buscar cliente, cidade, vendedor, nº..."
                            value={busca}
                            onChange={e => handleBuscaChange(e.target.value)}
                            className="w-full pl-9 pr-8 py-1.5 border border-gray-300 rounded focus:ring-1 focus:ring-primary focus:border-primary text-sm shadow-sm"
                        />
                        {busca && (
                            <button
                                onClick={() => handleBuscaChange('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        className={`p-1.5 rounded border transition-colors relative shrink-0 ${showFilters || isFiltroAtivo ? 'bg-primary text-white border-primary' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}
                        title="Filtros avançados"
                    >
                        <Filter className="h-5 w-5" />
                        {isFiltroAtivo && !showFilters && (
                            <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500 border border-white"></span>
                            </span>
                        )}
                    </button>
                </div>
            </div>

            {/* Painel de Filtros Avançados */}
            {showFilters && (
                <div className="mb-3 bg-white p-3 rounded-xl border border-gray-200 shadow-sm animate-in fade-in slide-in-from-top-2 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <Calendar className="h-3 w-3" /> Entrega
                            </label>
                            <FiltroPeriodo periodo={perEntrega} controle={ctlEntrega} className="w-full" />
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <Calendar className="h-3 w-3" /> Criação
                            </label>
                            <FiltroPeriodo periodo={perCriacao} controle={ctlCriacao} className="w-full" />
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <Calendar className="h-3 w-3" /> Vencimento
                            </label>
                            <FiltroPeriodo periodo={perVencimento} controle={ctlVencimento} className="w-full" />
                        </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <Truck className="h-3 w-3" /> Embarque
                            </label>
                            <CampoNumero
                                placeholder="Nº"
                                value={filtros.embarqueNumero}
                                onChange={e => setFiltros(prev => ({ ...prev, embarqueNumero: e.target.value }))}
                                className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm focus:border-primary focus:ring-0"
                            />
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <User className="h-3 w-3" /> Vendedor
                            </label>
                            <SelectBusca
                                value={filtros.vendedorId}
                                disabled={!podeVerTodosVendedores}
                                onChange={e => setFiltros(prev => ({ ...prev, vendedorId: e.target.value }))}
                                className="w-full"
                            >
                                <option value="">Todos</option>
                                {opcoesVendedorFiltro(todosVendedores)}
                            </SelectBusca>
                        </div>
                        <div>
                            <label className="text-[10px] font-bold text-gray-500 uppercase flex items-center gap-1 mb-0.5">
                                <Truck className="h-3 w-3" /> Motorista
                            </label>
                            <input
                                type="text"
                                placeholder="Nome"
                                value={filtros.motorista}
                                onChange={e => setFiltros(prev => ({ ...prev, motorista: e.target.value }))}
                                className="w-full border border-gray-200 rounded px-2 py-1.5 text-sm focus:border-primary focus:ring-0"
                            />
                        </div>
                    </div>
                    {isFiltroAtivo && (
                        <div className="mt-2 flex justify-end">
                            <button
                                onClick={limparFiltros}
                                className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-500 hover:text-white hover:bg-red-500 border border-red-300 rounded-full transition-colors"
                            >
                                <X className="h-3 w-3" />
                                Limpar
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Abas: Pedidos | Especiais | Bonificação | Amostras */}
            <div className="mb-2">
                <div className="flex overflow-x-auto scrollbar-hide gap-1 pb-0.5">
                    <button
                        onClick={() => setAbaAtiva('pedidos')}
                        className={`flex-shrink-0 whitespace-nowrap px-3 py-1.5 text-[12px] sm:text-[13px] font-bold rounded-t border transition-colors ${abaAtiva === 'pedidos' ? 'bg-white text-blue-700 border-gray-200 border-b-white z-10 -mb-[1px]' : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'}`}
                    >
                        Pedidos
                    </button>
                    <button
                        onClick={() => setAbaAtiva('especiais')}
                        className={`flex-shrink-0 whitespace-nowrap px-3 py-1.5 text-[12px] sm:text-[13px] font-bold rounded-t border transition-colors ${abaAtiva === 'especiais' ? 'bg-white text-purple-700 border-gray-200 border-b-white z-10 -mb-[1px]' : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'}`}
                    >
                        Especiais
                    </button>
                    <button
                        onClick={() => setAbaAtiva('bonificacao')}
                        className={`flex-shrink-0 whitespace-nowrap px-3 py-1.5 text-[12px] sm:text-[13px] font-bold rounded-t border transition-colors ${abaAtiva === 'bonificacao' ? 'bg-white text-green-700 border-gray-200 border-b-white z-10 -mb-[1px]' : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'}`}
                    >
                        Bonificação
                    </button>
                    <button
                        onClick={() => setAbaAtiva('amostras')}
                        className={`flex-shrink-0 whitespace-nowrap flex items-center gap-1 px-3 py-1.5 text-[12px] sm:text-[13px] font-bold rounded-t border transition-colors ${abaAtiva === 'amostras' ? 'bg-white text-orange-700 border-gray-200 border-b-white z-10 -mb-[1px]' : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'}`}
                    >
                        <Package className="h-3.5 w-3.5" />
                        Amostras
                        {resumoAmostras?.semCarga > 0 && (
                            <span
                                data-contador-amostras
                                title={`${resumoAmostras.semCarga} amostra(s) aberta(s) sem carga`}
                                className={`flex-none min-w-[18px] h-[18px] px-1 inline-flex items-center justify-center rounded-full text-[10px] font-bold text-white ${resumoAmostras.vermelhas > 0 ? 'bg-red-600' : 'bg-amber-500'}`}
                            >
                                {resumoAmostras.semCarga}
                            </span>
                        )}
                    </button>
                    {(user?.permissoes?.admin || user?.permissoes?.Pode_Fazer_Devolucao) && (
                        <button
                            onClick={() => setAbaAtiva('devolucoes')}
                            className={`flex-shrink-0 whitespace-nowrap flex items-center gap-1 px-3 py-1.5 text-[12px] sm:text-[13px] font-bold rounded-t border transition-colors ${abaAtiva === 'devolucoes' ? 'bg-white text-red-700 border-gray-200 border-b-white z-10 -mb-[1px]' : 'bg-gray-100 text-gray-500 border-transparent hover:text-gray-700'}`}
                        >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Devoluções
                        </button>
                    )}
                </div>
                {abaAtiva === 'amostras' ? (
                    amostras.filter(a => a.status !== 'CANCELADA').length > 0 && (
                        <button
                            onClick={toggleTodosFiltrados}
                            className="mt-1 px-2 py-1 text-[10px] font-medium text-gray-500 hover:text-purple-600 transition-colors"
                        >
                            {amostras.filter(a => a.status !== 'CANCELADA').every(a => selecionados.has(a.id)) ? 'Desmarcar todas' : 'Selecionar todas'}
                        </button>
                    )
                ) : !soNotaRecusada && pedidos.some(p => p.situacaoCA === 'FATURADO') && (
                    <button
                        onClick={toggleTodosFiltrados}
                        className="mt-1 px-2 py-1 text-[10px] font-medium text-gray-500 hover:text-purple-600 transition-colors"
                    >
                        {pedidosSelecionaveis.length > 0 && pedidosSelecionaveis.every(p => selecionados.has(p.id)) ? 'Desmarcar todos' : 'Selecionar faturados'}
                    </button>
                )}
            </div>

            {/* Painel de Ações Pendentes – depois das abas */}
            {pendencias && (() => {
                const statusConfig = [
                    { key: 'ENVIAR', label: 'Enviar', color: 'blue', icon: Send, pulse: true },
                    { key: 'APROVADO', label: 'Aprovados', color: 'green', icon: CheckCircle, pulse: true },
                    { key: 'ERRO', label: 'Erro', color: 'red', icon: XCircle, pulse: true },
                ];
                const tipoConfig = [
                    { key: 'pedidos', label: 'Pedidos' },
                    { key: 'especiais', label: 'Especiais' },
                    { key: 'bonificacao', label: 'Bonificação' },
                ];
                const totais = {};
                const detalhe = {};
                for (const st of statusConfig) {
                    totais[st.key] = 0;
                    detalhe[st.key] = [];
                    for (const tp of tipoConfig) {
                        const cnt = pendencias[tp.key]?.[st.key] || 0;
                        if (cnt > 0) { totais[st.key] += cnt; detalhe[st.key].push({ ...tp, count: cnt }); }
                    }
                }
                const temPendencias = statusConfig.some(s => totais[s.key] > 0);
                if (!temPendencias) return null;
                const colorMap = {
                    blue: { bg: 'bg-blue-50', border: 'border-blue-200', text: 'text-blue-700', dot: 'bg-blue-500' },
                    green: { bg: 'bg-green-50', border: 'border-green-200', text: 'text-green-700', dot: 'bg-green-500' },
                    red: { bg: 'bg-red-50', border: 'border-red-200', text: 'text-red-700', dot: 'bg-red-500' },
                };
                return (
                    <div className="mb-2 flex items-center gap-2 flex-wrap">
                        <div className="flex items-center gap-1 text-[10px] font-bold text-amber-700 uppercase tracking-wide">
                            <Bell className="h-3 w-3 text-amber-600" /> Pendentes:
                        </div>
                        {statusConfig.filter(st => totais[st.key] > 0).map(st => {
                            const c = colorMap[st.color];
                            const Icon = st.icon;
                            const detalhes = detalhe[st.key];
                            return (
                                <button
                                    key={st.key}
                                    onClick={() => {
                                        const primeiro = detalhes[0];
                                        if (primeiro) setAbaAtiva(primeiro.key);
                                        setFiltroStatus(st.key);
                                    }}
                                    className={`flex items-center gap-1 px-2 py-0.5 rounded-full border ${c.border} ${c.bg} hover:opacity-80 transition-all`}
                                    title={detalhes.map(d => `${d.label}: ${d.count}`).join(', ')}
                                >
                                    <span className={`inline-flex rounded-full h-1.5 w-1.5 ${c.dot}`}></span>
                                    <Icon className={`h-3 w-3 ${c.text}`} />
                                    <span className={`text-[11px] font-bold ${c.text}`}>{totais[st.key]}</span>
                                    <span className={`text-[10px] ${c.text} opacity-80`}>{st.label}</span>
                                </button>
                            );
                        })}
                    </div>
                );
            })()}

            {/* Aba Bonificações: filtro com nota / sem nota / nota pendente (servidor) */}
            {abaAtiva === 'bonificacao' && (
                <div className="flex items-center gap-1.5 mb-2 overflow-x-auto scrollbar-hide">
                    <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wide shrink-0">Nota:</span>
                    {[
                        { key: 'com', label: 'Com nota', count: contagensNota?.com, active: 'bg-green-100 text-green-800 border-green-300' },
                        { key: 'sem', label: 'Sem nota', count: contagensNota?.sem, active: 'bg-gray-200 text-gray-800 border-gray-400' },
                        { key: 'pendente', label: 'Nota pendente', count: contagensNota?.pendente, active: 'bg-amber-100 text-amber-800 border-amber-300' },
                    ].map(({ key, label, count, active }) => {
                        const ativo = filtroNota === key;
                        return (
                            <button
                                key={key}
                                onClick={() => setFiltroNota(ativo ? 'todas' : key)}
                                title={label}
                                className={`flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] text-[11px] font-bold rounded-full border transition-colors shrink-0 ${ativo ? active : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'}`}
                            >
                                <FileText className="h-3.5 w-3.5" />
                                <span>{label}</span>
                                {count != null && (
                                    <span className={`px-1.5 rounded-full text-[10px] ${ativo ? 'bg-white/70' : 'bg-gray-100'}`}>{count}</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}

            {/* Faturados com nota recusada/cancelada — linha própria (no celular a fila de status rola para o lado e esconderia o aviso) */}
            {!['amostras'].includes(abaAtiva) && (qtdSemNotaValida > 0 || soNotaRecusada) && (
                <div className="flex mb-2">
                    <button
                        type="button"
                        data-chip-nota-recusada
                        onClick={() => {
                            // Ligar o chip esconde parte da lista: limpa a seleção para o lote agir só no que está visível
                            if (!soNotaRecusada && selecionados.size > 0) {
                                setSelecionados(new Set());
                                toast('Seleção limpa: o filtro mostra só pedidos com nota recusada/cancelada.', { duration: 4000 });
                            }
                            setSoNotaRecusada(v => !v);
                        }}
                        aria-pressed={soNotaRecusada}
                        title="Pedidos que constam faturados mas cuja nota foi recusada ou cancelada (sem DANFE). Considera só os pedidos já carregados na lista."
                        className={`flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] text-[11px] font-bold rounded-full border transition-colors max-w-full text-left ${soNotaRecusada ? 'bg-red-100 text-red-800 border-red-300' : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'}`}
                    >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>{qtdSemNotaValida} com nota recusada/cancelada{pedidos.length < total ? ' (entre os carregados)' : ''}</span>
                    </button>
                </div>
            )}

            {/* Filtro rápido por status */}
            {!['amostras'].includes(abaAtiva) && (
                <div className="flex items-center gap-1.5 mb-3 overflow-x-auto scrollbar-hide">
                    {[
                        { key: 'TODOS', label: 'Todos', icon: List, active: 'bg-gray-200 text-gray-800 border-gray-400' },
                        { key: 'ABERTO', label: 'Aberto', icon: FileEdit, active: 'bg-gray-100 text-gray-800 border-gray-300' },
                        { key: 'ENVIAR', label: 'Enviar', icon: Send, active: 'bg-blue-100 text-blue-800 border-blue-300' },
                        { key: 'SINCRONIZANDO', label: 'Sincroniz.', icon: RefreshCw, active: 'bg-yellow-100 text-yellow-800 border-yellow-300' },
                        { key: 'APROVADO', label: 'Aprovado', icon: CheckCircle, active: 'bg-green-100 text-green-800 border-green-300' },
                        { key: 'ERRO', label: 'Erro', icon: XCircle, active: 'bg-red-100 text-red-800 border-red-300' },
                        { key: 'FATURADO', label: 'Faturado', icon: Receipt, active: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
                        // Só na aba Pedidos: quem nasceu especial e foi convertido
                        ...(abaAtiva === 'pedidos' ? [{ key: 'CONVERTIDO', label: 'Convertidos', icon: Zap, active: 'bg-amber-100 text-amber-800 border-amber-300' }] : []),
                    ].map(({ key, label, icon: Icon, active }) => {
                        const ativo = filtroStatus === key;
                        // Contagens vêm do backend (groupBy sobre a aba/filtro atual, não só a página carregada)
                        const count = contagens?.[key] ?? 0;
                        return (
                            <button
                                key={key}
                                onClick={() => setFiltroStatus(ativo ? 'TODOS' : key)}
                                title={label}
                                className={`flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-full border transition-colors shrink-0 ${ativo
                                    ? active
                                    : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'
                                }`}
                            >
                                <Icon className="h-3.5 w-3.5" />
                                <span className={`${ativo ? 'inline' : 'hidden sm:inline'}`}>{label}</span>
                                {count > 0 && <span className="text-[10px] opacity-70">({count})</span>}
                            </button>
                        );
                    })}
                    {/* Só clientes em atraso — lembrado por usuário; filtra no servidor */}
                    <button
                        type="button"
                        data-filtro-so-atraso
                        onClick={() => setSoEmAtraso(v => !v)}
                        aria-pressed={!!soEmAtraso}
                        title="Só clientes em atraso"
                        className={`flex items-center gap-1 px-2.5 py-1.5 min-h-[32px] text-[11px] font-bold rounded-full border transition-colors shrink-0 ${soEmAtraso ? 'bg-red-100 text-red-800 border-red-300' : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'}`}
                    >
                        <AlertCircle className="h-3.5 w-3.5" />
                        <span className="sm:hidden">Só em atraso</span>
                        <span className="hidden sm:inline">Só clientes em atraso</span>
                    </button>
                </div>
            )}

            {/* Barra de seleção em lote */}
            {selecionados.size > 0 && (
                <div className="flex items-center justify-between bg-purple-50 border border-purple-200 rounded px-2 sm:px-3 py-2 mb-2">
                    <div className="flex items-center gap-1.5 text-xs sm:text-sm text-purple-700">
                        <CheckSquare className="h-4 w-4" />
                        <span className="font-bold">{selecionados.size} selecionado{selecionados.size > 1 ? 's' : ''}</span>
                        <button onClick={() => setSelecionados(new Set())} className="text-purple-500 hover:text-purple-700 ml-1">
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <button
                        onClick={imprimirSelecionados}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-purple-600 text-white rounded hover:bg-purple-700"
                    >
                        <Printer className="h-3.5 w-3.5" />
                        Imprimir {selecionados.size}
                    </button>
                </div>
            )}

            {/* Conteúdo: Devoluções */}
            {abaAtiva === 'devolucoes' ? (
                <ListaDevolucoes filtros={filtrosComDatas} />
            ) : abaAtiva === 'amostras' ? (
                <>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                    <button
                        type="button"
                        data-filtro-so-sem-carga
                        onClick={() => setSoSemCarga(v => !v)}
                        aria-pressed={!!soSemCarga}
                        className={`flex items-center gap-1 px-3 py-1.5 min-h-[36px] text-[12px] font-bold rounded-full border transition-colors shrink-0 ${soSemCarga ? 'bg-red-100 text-red-800 border-red-300' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}`}
                    >
                        <AlertCircle className="h-3.5 w-3.5" />
                        Só sem carga
                    </button>
                    {soSemCarga && <span className="text-[11px] text-gray-500">mostrando amostras abertas sem carga, ignorando o período</span>}
                </div>
                <div className="bg-white rounded-xl overflow-hidden border border-gray-200 shadow-sm">
                    <div className="divide-y divide-gray-200">
                        {loadingAmostras ? (
                            <div className="flex items-center justify-center gap-2 p-10">
                                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary"></div>
                                <span className="text-sm text-gray-500">Carregando amostras…</span>
                            </div>
                        ) : amostras.length === 0 ? (
                            <EstadoVazio
                                icon={Package}
                                titulo="Nenhuma amostra encontrada no período"
                                acao={temFiltroOuBuscaAtiva ? { label: 'Limpar filtros', onClick: limparFiltros } : undefined}
                            />
                        ) : (
                            amostras.map(amostra => {
                                const isExpanded = expandedAmostra === amostra.id;
                                const nomeDestinatario = amostra.cliente?.NomeFantasia || amostra.cliente?.Nome || amostra.lead?.nomeEstabelecimento || 'Destinatário Desconhecido';
                                const cidadeBairro = amostra.cliente ? `${amostra.cliente.End_Cidade || ''} ${amostra.cliente.End_Bairro ? ' - ' + amostra.cliente.End_Bairro : ''}` : '';
                                const alvoClienteAmostra = amostra.cliente || amostra.lead || null;
                                // Data de entrega SEMPRE pela string do dia (nunca new Date(): o fuso mostrava o dia anterior)
                                const diaEntrega = amostra.dataEntregaDia || (typeof amostra.dataEntrega === 'string' ? amostra.dataEntrega.slice(0, 10) : '');
                                const diaFmt = /^\d{4}-\d{2}-\d{2}$/.test(diaEntrega) ? `${diaEntrega.slice(8, 10)}/${diaEntrega.slice(5, 7)}/${diaEntrega.slice(0, 4)}` : '-';
                                const semCargaAberta = !amostra.embarqueId && ['SOLICITADA', 'PREPARACAO', 'LIBERADO'].includes(amostra.status);
                                const urgente = semCargaAberta && amostra.urgencia === 'vermelho';
                                const diasAtraso = (() => {
                                    // dias de atraso pela diferença de strings de dia ('YYYY-MM-DD' vs hoje do servidor/local)
                                    if (!urgente || !diaEntrega) return 0;
                                    const hoje = resumoAmostras?.hoje || dataLocalHoje();
                                    return Math.max(0, Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${diaEntrega}T12:00:00Z`)) / 86400000));
                                })();
                                const emAlvo = amostraAlvo === amostra.id;

                                return (
                                    <div key={amostra.id} id={`amostra-row-${amostra.id}`} className={`border-b border-gray-100 ${urgente ? 'border-l-4 !border-l-red-500' : ''} ${emAlvo ? 'ring-2 ring-primary ring-inset bg-yellow-50' : ''}`}>
                                        <div
                                            className="p-3 hover:bg-gray-50 cursor-pointer transition-colors"
                                            onClick={() => setExpandedAmostra(isExpanded ? null : amostra.id)}
                                        >
                                            <div className="flex justify-between items-start gap-2">
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center gap-1.5 mb-1">
                                                        {amostra.status !== 'CANCELADA' && (
                                                            <button
                                                                onClick={(e) => { e.stopPropagation(); toggleSelecao(amostra.id); }}
                                                                className="flex-shrink-0 text-gray-400 hover:text-primary transition-colors"
                                                                title="Selecionar para imprimir o recibo"
                                                            >
                                                                {selecionados.has(amostra.id) ? <CheckSquare className="h-5 w-5 text-primary" /> : <Square className="h-5 w-5" />}
                                                            </button>
                                                        )}
                                                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border text-orange-700 bg-orange-50 border-orange-200 shadow-sm shrink-0">
                                                            AM#{amostra.numero}
                                                        </span>
                                                        <h3 className="text-[14px] font-bold text-gray-900 truncate">
                                                            {alvoClienteAmostra ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => abrirFichaCliente(e, alvoClienteAmostra)}
                                                                    className="text-left hover:underline hover:text-primaryDark py-1 -my-1"
                                                                    title="Ver ficha do cliente"
                                                                >
                                                                    {nomeDestinatario}
                                                                </button>
                                                            ) : nomeDestinatario}
                                                        </h3>
                                                    </div>
                                                    <div className="flex flex-col gap-0.5 text-[11px] text-gray-500 mb-1">
                                                        <div className="flex items-center gap-1 font-medium">
                                                            <span className="text-gray-800">Entrega: {diaFmt}</span>
                                                            <span className="text-gray-300">|</span>
                                                            <span>Criação: {new Date(amostra.createdAt).toLocaleDateString('pt-BR')}</span>
                                                        </div>
                                                        {cidadeBairro.trim() && <div className="text-gray-500 capitalize">{cidadeBairro.toLowerCase()}</div>}
                                                        <div className="text-[10px] text-gray-500">Solicitado por: {amostra.solicitadoPor?.nome || '-'}</div>
                                                        {amostra.embarque?.numero != null && (
                                                            <div>
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded-full bg-sky-100 text-sky-800 border border-sky-200">
                                                                    <Truck className="h-3 w-3" /> Carga #{amostra.embarque.numero}
                                                                </span>
                                                            </div>
                                                        )}
                                                        {urgente && (
                                                            <div className="flex items-start gap-1 mt-0.5 text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">
                                                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
                                                                <span>
                                                                    {diasAtraso > 0
                                                                        ? `Entrega ATRASADA há ${diasAtraso} ${diasAtraso === 1 ? 'dia' : 'dias'} e a amostra ainda não está em nenhuma carga`
                                                                        : 'Entrega é HOJE e a amostra ainda não está em nenhuma carga'}
                                                                </span>
                                                            </div>
                                                        )}
                                                        {amostra.status === 'CANCELADA' && (amostra.motivoCancelamento || amostra.canceladoEm || amostra.canceladoPorNome) && (
                                                            <div className="text-xs text-red-700 mt-0.5" data-motivo-cancelamento>
                                                                {amostra.motivoCancelamento ? <><strong>Motivo:</strong> {amostra.motivoCancelamento}</> : <strong>Cancelada</strong>}
                                                                {amostra.canceladoPorNome ? ` · por ${amostra.canceladoPorNome}` : ''}
                                                                {amostra.canceladoEm ? ` em ${new Date(amostra.canceladoEm).toLocaleDateString('pt-BR')}` : ''}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="flex flex-col items-end gap-1.5 shrink-0">
                                                    <span className={`px-2 py-0.5 text-[10px] font-bold rounded-full border ${statusAmostraCores[amostra.status] || 'bg-gray-100 text-gray-800'}`}>
                                                        {statusAmostraLabels[amostra.status]}
                                                    </span>
                                                    <div className="flex items-center gap-1 mt-1">
                                                        {amostra.status !== 'CANCELADA' && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => { e.stopPropagation(); setEtiquetaAmostra(amostra); }}
                                                                className="p-1 text-gray-400 hover:text-primary rounded hover:bg-gray-100"
                                                                title="Imprimir etiqueta da amostra (100 × 120)"
                                                                data-etiqueta-amostra
                                                            >
                                                                <Tag className="h-4 w-4" />
                                                            </button>
                                                        )}
                                                        {amostra.clienteId && (
                                                            <button
                                                                onClick={(e) => { e.stopPropagation(); handleEnviarWhatsapp(amostra.id, 'amostra'); }}
                                                                disabled={getWsStatus(amostra.id) === 'enviando'}
                                                                className={`p-1 rounded hover:bg-gray-100 ${getWsStatus(amostra.id) === 'ok' ? 'text-green-500' : getWsStatus(amostra.id) === 'erro' ? 'text-red-500' : 'text-gray-400 hover:text-green-600'}`}
                                                                title={getWsTitle(amostra.id, amostra)}
                                                            >
                                                                {getWsStatus(amostra.id) === 'enviando' ? <Loader2 className="h-4 w-4 animate-spin" /> : getWsStatus(amostra.id) === 'ok' ? <CheckCircle className="h-4 w-4" /> : getWsStatus(amostra.id) === 'erro' ? <XCircle className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
                                                            </button>
                                                        )}
                                                        {podeExcluirAmostra && (amostra.status !== 'ENTREGUE' || user?.permissoes?.admin) && (
                                                            <button
                                                                onClick={(e) => { e.stopPropagation(); handleExcluirAmostra(amostra.id); }}
                                                                className="p-1 text-gray-400 hover:text-red-600 rounded hover:bg-gray-100"
                                                                title="Excluir Amostra"
                                                            >
                                                                <Trash2 className="h-4 w-4" />
                                                            </button>
                                                        )}
                                                        {isExpanded ? <ChevronUp className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                        {isExpanded && (
                                            <div className="px-3 pb-3 space-y-2 animate-in fade-in transition-all">
                                                {amostra.itens?.map(item => (
                                                    <div key={item.id} className="flex items-center justify-between bg-orange-50/50 px-3 py-1.5 rounded border border-orange-100/50 text-sm">
                                                        <span className="font-medium text-gray-700">{item.nomeProduto}</span>
                                                        <span className="font-bold text-gray-900">{Number(item.quantidade)} un</span>
                                                    </div>
                                                ))}
                                                {/* Recado de quem ENTREGOU na rua (≠ observação do pedido de amostra) */}
                                                {amostra.observacaoEntrega && (
                                                    <div className="text-[12px] text-gray-700 bg-gray-50 border border-gray-200 rounded px-3 py-2">
                                                        <span className="font-semibold text-gray-500">Observação da entrega: </span>
                                                        {amostra.observacaoEntrega}
                                                        {amostra.entregueEm && (
                                                            <span className="text-gray-500"> · {new Date(amostra.entregueEm).toLocaleDateString('pt-BR')}</span>
                                                        )}
                                                    </div>
                                                )}
                                                <div className="flex items-center gap-2 pt-2">
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); navigate(`/pedidos/imprimir/${amostra.id}?tipo=amostra`); }}
                                                        className="text-[11px] font-bold px-3 py-1.5 rounded border bg-white border-gray-300 text-gray-600 hover:bg-gray-50 flex items-center gap-1.5"
                                                    >
                                                        <Printer className="h-3.5 w-3.5" /> Imprimir
                                                    </button>
                                                    {amostra.status !== 'CANCELADA' && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); setEtiquetaAmostra(amostra); }}
                                                            className="text-[11px] font-bold px-3 py-1.5 rounded border bg-white border-gray-300 text-gray-600 hover:bg-gray-50 flex items-center gap-1.5"
                                                        >
                                                            <Tag className="h-3.5 w-3.5" /> Etiqueta
                                                        </button>
                                                    )}
                                                    {['SOLICITADA', 'PREPARACAO'].includes(amostra.status) && (
                                                        <button
                                                            onClick={(e) => { e.stopPropagation(); handleAvancarAmostra(amostra.id, amostra.status); }}
                                                            className="text-[11px] font-bold px-3 py-1.5 rounded border bg-orange-500 border-orange-600 text-white hover:bg-orange-600 shadow-sm"
                                                        >
                                                            Avançar status
                                                        </button>
                                                    )}
                                                    {!['ENTREGUE', 'CANCELADA'].includes(amostra.status) && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); setCancelandoAmostra(amostra); }}
                                                            className="text-[11px] font-bold px-3 py-1.5 rounded border bg-white border-red-200 text-red-700 hover:bg-red-50 flex items-center gap-1.5"
                                                            title="Cancelar a amostra com motivo (ela continua na lista como cancelada)"
                                                            data-cancelar-amostra
                                                        >
                                                            <Ban className="h-3.5 w-3.5" /> Cancelar
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
                </>
            ) : (
                /* Conteúdo: Pedidos e Especiais */
                <div className="bg-white rounded-xl overflow-hidden border border-gray-200 shadow-sm">
                    <div className="divide-y divide-gray-200">
                        {loading ? (
                            <div className="flex items-center justify-center gap-2 p-10">
                                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-primary"></div>
                                <span className="text-sm text-gray-500">Carregando pedidos…</span>
                            </div>
                        ) : pedidosVisiveis.length === 0 ? (
                            <EstadoVazio
                                icon={Package}
                                titulo="Nenhum pedido encontrado"
                                descricao={temFiltroOuBuscaAtiva ? 'Tente ajustar os filtros aplicados.' : undefined}
                                acao={acaoEstadoVazio}
                            />
                        ) : (
                            /* Filtro de status e busca já aplicados no servidor (paginado) */
                            pedidosVisiveis.map((pedido) => {
                                const { encaixe, obsExibida } = getEncaixeInfo(pedido);
                                // ABERTO/ERRO ainda não enviado: o botão principal é "Editar" (os detalhes ganham botão próprio)
                                const abreEdicao = ['ABERTO', 'ERRO'].includes(pedido.statusEnvio) && !['APROVADO', 'FATURADO', 'EM_ABERTO'].includes(pedido.situacaoCA);

                                // ── Dados derivados do cartão (cartão da lista, redesenho 12/2026) ──
                                // Venda: fantasia em destaque, razão social ao lado/embaixo (nunca cortados)
                                const nome = nomeClienteVenda(pedido.cliente, 'Cliente Desconhecido');
                                const estNota = estadoNotaVenda(pedido);
                                const notaProblema = ['RECUSADA', 'CANCELADA'].includes(estNota);
                                const podeExcluirDoTipo = pedido.bonificacao ? podeExcluirBonificacao : pedido.especial ? podeExcluirEspecial : podeExcluirPedido;
                                const totalPedido = Number((pedido.itens?.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0) || 0) + Number(pedido.valorFrete || 0));
                                const wsSt = getWsStatus(pedido.id);
                                const nomeParaModais = pedido.cliente?.NomeFantasia || pedido.cliente?.Nome;
                                const cidadeTxt = cidadeDaEntrega(pedido, pedido.kitFestaPedido) || '';
                                const bairroTxt = bairroDaEntrega(pedido, pedido.kitFestaPedido) || '';
                                const localTxt = `${cidadeTxt}${bairroTxt ? `${cidadeTxt ? ' - ' : ''}${bairroTxt}` : ''}`;
                                const entregaTxt = `${pedido.dataVenda ? new Date(pedido.dataVenda).toLocaleDateString('pt-BR') : '-'}${pedido.dataVenda && pedido.horaEntrega ? ` ${pedido.horaEntrega}` : ''}`;
                                const criacaoTxt = `${new Date(pedido.createdAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} ${new Date(pedido.createdAt).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}`;
                                const porNome = pedido.usuarioLancamento?.nome || '';
                                const vendedorNome = pedido.vendedor?.nome || '-';
                                const statusEntregaCls = pedido.statusEntrega === 'ENTREGUE' ? 'bg-green-100 text-green-700' : pedido.statusEntrega === 'ENTREGUE_PARCIAL' ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700';
                                const mostraStatusEntrega = !!pedido.statusEntrega && pedido.statusEntrega !== 'PENDENTE';
                                const maisAberto = maisAbertos.has(pedido.id);
                                const menuAberto = menuMaisId === pedido.id;

                                // ── Ações: cada uma descrita UMA vez; no computador vão todas em linha,
                                //    no celular as primeiras ficam à vista e as demais vão para "Mais ações" ──
                                const iconeAsaas = (marca) => (
                                    <span className="relative inline-flex p-[3px]">
                                        <AsaasIcon className="h-4 w-4" />
                                        {marca && (
                                            <span className={`absolute top-0 right-0 h-3 w-3 rounded-full border border-white flex items-center justify-center text-white text-[8px] font-black ${marca.cls}`} aria-hidden="true">{marca.txt}</span>
                                        )}
                                    </span>
                                );
                                const acoes = [];
                                // Bonificação: menu "Ações" (emitir NF, corrigir escolha, DANFE) — sempre à vista
                                if (pedido.bonificacao && (podeEmitirNF || podeCriarBonificacao || podeBaixarDanfeNota)) {
                                    const notaViva = notaBonificacaoViva(pedido);
                                    const autorizada = pedido.notaApp?.status === 'AUTORIZADO';
                                    // BN# cancelada/excluída: o backend recusa tanto EMITIR
                                    // (focusNfeEmissaoService) quanto ligar "com nota"
                                    // (alterarNfBonificacao). Desligar ("sem nota") continua livre.
                                    const canceladaOuExcluida = !!pedido.cancelado
                                        || pedido.statusEnvio === 'EXCLUIDO'
                                        || ['CANCELADO', 'EXCLUIDO'].includes(pedido.situacaoCA);
                                    const podeEmitirAgora = podeEmitirNF && pedido.nfBonificacao && !notaViva && !canceladaOuExcluida;
                                    const podeTrocar = podeCriarBonificacao && !notaViva
                                        && (pedido.nfBonificacao || !canceladaOuExcluida);
                                    const podeDanfe = autorizada && podeBaixarDanfeNota;
                                    if (podeEmitirAgora || podeTrocar || podeDanfe) {
                                        const ocupado = mudandoNota === pedido.id || emitindoNota === pedido.id || gerandoDanfe === pedido.id;
                                        const aberto = menuAcoes === pedido.id;
                                        const itemCls = 'w-full text-left px-3 py-2.5 min-h-[44px] text-[12px] font-semibold text-gray-700 hover:bg-gray-50 border-b border-gray-100 last:border-b-0';
                                        acoes.push({
                                            chave: 'bonificacao',
                                            node: (
                                                // Menu em portal (fixo, calculado do botão): o cartão tem overflow-hidden e cortava o menu
                                                <MenuAcoesPortal
                                                    aberto={aberto}
                                                    onFechar={() => setMenuAcoes(null)}
                                                    botao={(
                                                    <button
                                                        type="button"
                                                        onClick={(e) => { e.stopPropagation(); setMenuAcoes(aberto ? null : pedido.id); }}
                                                        disabled={ocupado}
                                                        className="flex items-center gap-1 px-3 min-h-[44px] md:min-h-[32px] rounded-full text-[12px] font-bold bg-white border border-primary text-primary hover:bg-mint/40 transition-colors disabled:opacity-50"
                                                        title="Ações da bonificação"
                                                    >
                                                        {ocupado ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                                                        Ações
                                                        <ChevronDown className="h-3 w-3" />
                                                    </button>
                                                    )}
                                                >
                                                    <>
                                                                {podeEmitirAgora && (
                                                                    <button role="menuitem" className={itemCls} onClick={() => handleEmitirNfBonificacao(pedido)}>
                                                                        Emitir NF-e agora
                                                                    </button>
                                                                )}
                                                                {podeTrocar && (
                                                                    <button role="menuitem" className={itemCls} onClick={() => handleMudarNfBonificacao(pedido, !pedido.nfBonificacao)}>
                                                                        {pedido.nfBonificacao ? 'Mudar para "sem nota"' : 'Mudar para "com nota"'}
                                                                        <span className="block text-[10.5px] font-medium text-gray-500 mt-0.5">
                                                                            Só enquanto a nota não foi emitida
                                                                        </span>
                                                                    </button>
                                                                )}
                                                                {podeDanfe && (
                                                                    <button role="menuitem" className={itemCls} onClick={() => handleDanfeNotaApp(pedido)}>
                                                                        Imprimir DANFE
                                                                    </button>
                                                                )}
                                                    </>
                                                </MenuAcoesPortal>
                                            ),
                                        });
                                    }
                                }
                                acoes.push({
                                    chave: 'whatsapp',
                                    rotulo: 'WhatsApp',
                                    cor: wsSt === 'ok' ? 'bg-green-100 text-green-700' : wsSt === 'erro' ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700 hover:bg-green-100',
                                    icone: wsSt === 'enviando' ? <Loader2 className="h-4 w-4 animate-spin" /> : wsSt === 'ok' ? <CheckCircle className="h-4 w-4" /> : wsSt === 'erro' ? <XCircle className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />,
                                    disabled: wsSt === 'enviando',
                                    title: getWsTitle(pedido.id, pedido),
                                    onClick: () => handleEnviarWhatsapp(pedido.id, 'pedido'),
                                });
                                if (pedido.situacaoCA === 'FATURADO' && !pedido.especial && !pedido.bonificacao) {
                                    const rotuloNota = estNota === 'RECUSADA' ? 'Nota recusada' : estNota === 'CANCELADA' ? 'Nota cancelada' : estNota === 'PROCESSANDO' ? 'Nota processando' : 'DANFE';
                                    acoes.push({
                                        chave: 'danfe',
                                        rotulo: rotuloNota,
                                        // com problema/estado da nota o texto fica SEMPRE visível (não só no desktop largo)
                                        rotuloFixo: !!estNota,
                                        cor: notaProblema ? 'bg-red-50 text-red-700 hover:bg-red-100 ring-1 ring-red-300' : 'bg-teal-50 text-teal-700 hover:bg-teal-100',
                                        icone: gerandoDanfe === pedido.id ? <Loader2 className="h-4 w-4 animate-spin" /> : notaProblema ? <AlertTriangle className="h-4 w-4" /> : <FileCheck className="h-4 w-4" />,
                                        disabled: gerandoDanfe === pedido.id,
                                        title: estNota === 'CANCELADA' ? 'Nota cancelada na SEFAZ: não há DANFE válido. Toque para ver o motivo.' : estNota === 'RECUSADA' ? 'Nota recusada pela SEFAZ: não há DANFE. Toque para ver o motivo.' : estNota === 'PROCESSANDO' ? 'Nota ainda em processamento na SEFAZ: o DANFE sai quando for autorizada.' : 'DANFE (PDF da NF-e)',
                                        onClick: () => handleDanfe(pedido),
                                    });
                                }
                                // Boleto Asaas (a prazo, faturado) — check verde = boleto já emitido
                                if (asaasDisponivel && podeBoletoAsaas && !pedido.bonificacao && !pedido.especial && !pedido.cancelado
                                    && pedido.situacaoCA === 'FATURADO' && pedido.tipoPagamento === 'BOLETO_BANCARIO') {
                                    acoes.push({
                                        chave: 'boleto',
                                        rotulo: 'Boleto (Asaas)',
                                        curto: 'Asaas',
                                        cor: 'bg-[#eef1ff] text-[#0030b9] hover:bg-[#dee4ff]',
                                        icone: iconeAsaas(pedido.asaasBoleto ? { cls: pedido.asaasBoleto === 'RECEBIDO' ? 'bg-gray-400' : 'bg-green-600', txt: '✓' } : null),
                                        title: pedido.asaasBoleto ? `Boleto ${pedido.asaasBoleto === 'RECEBIDO' ? 'PAGO' : 'já emitido'} (Asaas)` : 'Gerar boleto (Asaas)',
                                        onClick: () => setBoletosModal({ pedidoId: pedido.id, clienteNome: nomeParaModais, pedidoNumero: pedido.numero }),
                                    });
                                }
                                // PIX Asaas (à vista e especiais) — cobrança na hora / link de pagamento
                                if (asaasDisponivel && podeBoletoAsaas && !pedido.bonificacao && !pedido.cancelado
                                    && pedido.tipoPagamento !== 'BOLETO_BANCARIO'
                                    && (pedido.especial || pedido.situacaoCA === 'FATURADO' || pedido.statusEnvio === 'RECEBIDO')) {
                                    acoes.push({
                                        chave: 'pix',
                                        rotulo: 'PIX (Asaas)',
                                        curto: 'PIX',
                                        cor: 'bg-[#eef1ff] text-[#0030b9] hover:bg-[#dee4ff]',
                                        icone: iconeAsaas(pedido.asaasPix ? { cls: pedido.asaasPix === 'RECEBIDO' ? 'bg-green-600' : 'bg-amber-500', txt: pedido.asaasPix === 'RECEBIDO' ? '✓' : '•' } : null),
                                        title: pedido.asaasPix === 'RECEBIDO' ? 'PIX deste pedido já foi pago' : pedido.asaasPix === 'PENDENTE' ? 'Já existe QR PIX neste pedido (abre o mesmo QR)' : pedido.especial ? 'Gerar PIX (converte o especial em pedido com NF)' : 'Gerar PIX / link de pagamento (Asaas)',
                                        onClick: () => setPixModal({ id: pedido.id, numero: pedido.numero, especial: pedido.especial, clienteNome: nomeParaModais, valorSugerido: totalPedido }),
                                    });
                                }
                                // Enviar nota por e-mail: mesma regra do botão do modal de detalhes (NF-e AUTORIZADA do app)
                                if (!pedido.especial && pedido.notaApp?.id && pedido.notaApp.status === 'AUTORIZADO' && podeBaixarDanfeNota) {
                                    acoes.push({
                                        chave: 'email',
                                        rotulo: 'E-mail da nota',
                                        curto: 'E-mail',
                                        cor: 'bg-sky-50 text-sky-700 hover:bg-sky-100',
                                        icone: <Mail className="h-4 w-4" aria-hidden="true" />,
                                        title: 'Enviar nota por e-mail',
                                        dados: { 'data-enviar-nota-email-lista': true },
                                        onClick: () => setEmailNota({
                                            notaId: pedido.notaApp.id,
                                            numero: pedido.notaApp.numero ?? null,
                                            subtitulo: pedido.cliente?.NomeFantasia || pedido.cliente?.Nome || '',
                                        }),
                                    });
                                }
                                if (podeEtiquetaPedido) {
                                    acoes.push({
                                        chave: 'etiqueta',
                                        rotulo: 'Etiqueta',
                                        cor: 'bg-white border border-gray-300 text-gray-700 hover:bg-gray-50',
                                        icone: <Tag className="h-4 w-4" />,
                                        title: 'Etiqueta (100 × 120)',
                                        dados: { 'data-etiqueta-pedido': true },
                                        onClick: () => setEtiquetaPedido(pedido),
                                    });
                                }
                                if (mostraDevolverNoCartao(pedido)) {
                                    acoes.push({
                                        chave: 'devolver',
                                        rotulo: 'Devolver',
                                        rotuloMd: true,
                                        cor: 'bg-white border border-red-600 text-red-700 hover:bg-red-50',
                                        icone: <Undo2 className="h-4 w-4" />,
                                        title: 'Registrar devolução deste pedido',
                                        dados: { 'data-devolver-pedido': true },
                                        onClick: () => abrirDevolucao(pedido),
                                    });
                                }
                                // Cancelar: mantém o pedido no histórico, tira da fila de faturamento
                                // e trava a NF-e. Só enquanto não houver nota emitida.
                                if (podeExcluirDoTipo && !pedido.cancelado && !notaFiscalViva(pedido)
                                    && !pedido.embarqueId && (!pedido.statusEntrega || pedido.statusEntrega === 'PENDENTE')) {
                                    acoes.push({
                                        chave: 'cancelar',
                                        rotulo: 'Cancelar pedido',
                                        curto: 'Cancelar',
                                        cor: 'bg-amber-50 text-amber-700 hover:bg-amber-100',
                                        icone: cancelando === pedido.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />,
                                        disabled: cancelando === pedido.id,
                                        title: 'Cancelar pedido (mantém no histórico, sem NF e sem faturar)',
                                        onClick: () => handleCancelarPedido(pedido),
                                    });
                                }
                                if (podeExcluirDoTipo && (pedido.especial || (!pedido.embarqueId && (!pedido.statusEntrega || pedido.statusEntrega === 'PENDENTE'))) && !['FATURADO', 'EM_ABERTO'].includes(pedido.situacaoCA)) {
                                    acoes.push({
                                        chave: 'excluir',
                                        rotulo: 'Excluir pedido',
                                        curto: 'Excluir',
                                        cor: 'bg-red-50 text-red-600 hover:bg-red-100',
                                        icone: <Trash2 className="h-4 w-4" />,
                                        title: 'Excluir pedido',
                                        onClick: () => handleExcluirPedido(pedido),
                                    });
                                }

                                // Celular: à vista cabem 3 botões (2 quando há "Editar"); passou disso, o último slot vira "⋯ Mais ações"
                                // O botão largo (DANFE com "Nota recusada/cancelada/processando" escrito) vale 2 vagas e passa
                                // na frente: o estado da nota nunca fica escondido atrás do "⋯".
                                // "vagas" = espaço de toque na linha do celular: botão só-ícone/"Ações" vale 1; o botão largo com
                                // texto fixo (rotuloFixo) vale 2. capCelular é o total de vagas à vista (o último vira "⋯").
                                const capCelular = abreEdicao ? 2 : 3;
                                const vagas = (a) => (a.rotuloFixo ? 2 : 1);
                                let acoesDiretas = acoes;
                                let acoesNoMenu = [];
                                if (!ehDesktop && acoes.reduce((t, a) => t + vagas(a), 0) > capCelular) {
                                    const ordenadas = [...acoes.filter(a => a.rotuloFixo), ...acoes.filter(a => !a.rotuloFixo)];
                                    let usadas = 0;
                                    acoesDiretas = [];
                                    ordenadas.forEach((a) => {
                                        if (usadas + vagas(a) <= capCelular - 1) { acoesDiretas.push(a); usadas += vagas(a); }
                                        else acoesNoMenu.push(a);
                                    });
                                }

                                const botaoAcao = (a) => {
                                    if (a.node) return <React.Fragment key={a.chave}>{a.node}</React.Fragment>;
                                    return (
                                        <button
                                            key={a.chave}
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); a.onClick(); }}
                                            disabled={a.disabled}
                                            className={`relative inline-flex items-center justify-center gap-1.5 rounded-full text-[12px] font-bold transition-colors disabled:opacity-50 h-11 md:h-8 ${a.rotuloFixo ? 'px-3' : 'w-11 md:w-auto md:min-w-[2rem] md:px-2.5'} ${a.cor}`}
                                            title={a.title}
                                            aria-label={a.title || a.rotulo}
                                            {...(a.dados || {})}
                                        >
                                            {a.icone}
                                            <span className={a.rotuloFixo ? '' : a.rotuloMd ? 'hidden md:inline' : 'hidden lg:inline'}>{a.curto || a.rotulo}</span>
                                        </button>
                                    );
                                };
                                // ação com `node` (ex.: menu da bonificação) já traz o próprio elemento — não vira botão
                                const itemMenuAcao = (a) => (a.node ? <React.Fragment key={a.chave}>{a.node}</React.Fragment> : (
                                    <button
                                        key={a.chave}
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); setMenuMaisId(null); a.onClick(); }}
                                        disabled={a.disabled}
                                        className={`inline-flex items-center justify-center gap-2 min-h-[44px] px-3 rounded-full text-[12.5px] font-bold transition-colors disabled:opacity-50 ${a.cor}`}
                                        title={a.title}
                                        {...(a.dados || {})}
                                    >
                                        {a.icone}
                                        <span className="min-w-0 leading-tight">{a.rotulo}</span>
                                    </button>
                                ));

                                const botaoEditar = abreEdicao ? (
                                    <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); navigate(`/pedidos/editar/${pedido.id}`); }}
                                        className="flex-1 md:flex-none h-11 md:h-8 px-2.5 md:px-4 rounded-full bg-primary hover:bg-primaryDark text-white text-[13px] md:text-[12px] font-bold whitespace-nowrap transition-colors"
                                    >
                                        Editar
                                    </button>
                                ) : null;
                                // Informação pode ser acrescentada até a entrega: pedido em aberto também abre os detalhes
                                const botaoDetalhes = (
                                    <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); setSelectedPedido(pedido); }}
                                        className="flex-1 md:flex-none h-11 md:h-8 px-2.5 md:px-4 rounded-full bg-white border border-primary text-primary hover:bg-mint/40 text-[13px] md:text-[12px] font-bold whitespace-nowrap transition-colors"
                                        {...(abreEdicao ? { title: 'Ver o pedido e acrescentar informação', 'data-detalhes-pedido': true } : {})}
                                    >
                                        Detalhes
                                    </button>
                                );

                                // ── Selos de status (mesmas cores de sempre; letras um pouco maiores) ──
                                const selosStatus = (
                                    <>
                                        {pedido.cancelado && (
                                            <span
                                                className="px-2 py-1 flex-shrink-0 inline-flex items-center gap-1 text-[11px] leading-tight font-semibold rounded-full bg-red-100 text-red-700 cursor-help whitespace-nowrap"
                                                title={`Cancelado${pedido.canceladoEm ? ` em ${new Date(pedido.canceladoEm).toLocaleDateString('pt-BR')}` : ''}${pedido.motivoCancelamento ? ` — ${pedido.motivoCancelamento}` : ''}`}
                                            >
                                                <Ban className="h-3 w-3" /> CANCELADO
                                            </span>
                                        )}
                                        {(() => {
                                            const selo = seloDevolucao(pedido);
                                            return selo ? (
                                                <span
                                                    data-selo-devolucao
                                                    className={`px-2 py-1 flex-shrink-0 inline-flex items-center gap-1 text-[11px] leading-tight font-semibold rounded-full whitespace-nowrap ${selo.cls}`}
                                                    title={selo.dica}
                                                >
                                                    <Undo2 className="h-3 w-3" /> {selo.texto}
                                                </span>
                                            ) : null;
                                        })()}
                                        <StatusBadge grande status={pedido.statusEnvio} title={pedido.statusEnvio === 'ERRO' ? (pedido.erroEnvio || 'Sem detalhes do erro') : undefined} />
                                        {pedido.statusEnvio === 'ERRO' && pedido.erroEnvio && (
                                            <span className="block w-fit max-w-full md:max-w-2xl text-[11px] leading-tight text-red-700 bg-red-50 border border-red-200 px-2 py-1 rounded-lg [overflow-wrap:anywhere]" title={pedido.erroEnvio}>
                                                {/* o corte em 2 linhas fica num elemento SEM padding — senão a 3ª linha aparece sob a borda */}
                                                <span className="line-clamp-2">{pedido.erroEnvio}</span>
                                            </span>
                                        )}
                                        {pedido.situacaoCA && (notaProblema ? (
                                            <span className="text-[11px] leading-tight font-semibold px-2 py-1 rounded-full uppercase border text-red-700 bg-red-50 border-red-300 whitespace-nowrap" title={estNota === 'CANCELADA' ? 'O pedido consta faturado, mas a nota fiscal foi cancelada na SEFAZ: não há nota autorizada. Abra o pedido para ver o motivo.' : 'O pedido consta faturado, mas a SEFAZ recusou a nota fiscal: não há nota autorizada. Abra o pedido para ver o motivo.'}>
                                                {estNota === 'CANCELADA' ? 'FATURADO · NOTA CANCELADA' : 'FATURADO · NOTA RECUSADA'}
                                            </span>
                                        ) : (
                                            <span className={`text-[11px] leading-tight font-semibold px-2 py-1 rounded-full uppercase border whitespace-nowrap ${pedido.situacaoCA === 'FATURADO' ? 'text-green-700 bg-green-50 border-green-200' : 'text-blue-700 bg-blue-50 border-blue-100'}`}>
                                                {pedido.situacaoCA}
                                            </span>
                                        ))}
                                        {pedido.avisosConversao?.length > 0 && (
                                            <span className="text-[11px] leading-tight font-semibold px-2 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300 inline-flex items-center gap-1"
                                                title={`Nasceu como pedido especial ZZ#${pedido.avisosConversao[0].numeroAntigo ?? '?'} e foi convertido em ${fmtData(pedido.avisosConversao[0].createdAt)}`}>
                                                <Zap className="h-3 w-3 flex-none" /> Especial convertido · era ZZ#{pedido.avisosConversao[0].numeroAntigo ?? '?'}
                                            </span>
                                        )}
                                        {pedido.revisaoPendente && <span className="text-[11px] leading-tight font-semibold text-orange-600 bg-orange-100 px-2 py-1 rounded-full inline-flex items-center gap-1 whitespace-nowrap"><AlertCircle className="h-3 w-3" /> ALT ERP</span>}
                                        {pedido.impressoEm && (
                                            <span className="text-[11px] leading-tight font-semibold text-gray-600 bg-gray-100 px-2 py-1 rounded-full border border-gray-200 inline-flex items-center gap-1 whitespace-nowrap" title={`Impresso em: ${new Date(pedido.impressoEm).toLocaleString('pt-BR')}`}>
                                                <Printer className="h-3 w-3" /> Impresso
                                            </span>
                                        )}
                                    </>
                                );

                                return (
                                <div key={pedido.id} id={`pedido-row-${pedido.id}`} className={`px-3 py-3 md:px-4 hover:bg-gray-50 transition-colors border-b border-gray-100 overflow-hidden ${highlightId === pedido.id ? 'ring-2 ring-primary bg-yellow-50 animate-pulse' : encaixe ? 'bg-amber-50 border-l-4 border-l-amber-400' : pedido.inadimplencia?.inadimplente ? 'bg-red-50/70' : ''}`}>
                                  <div className="flex flex-col gap-2.5 md:gap-2">
                                    {/* Cabeçalho: selos de número | cliente + avisos | valor.
                                        Computador: o nome e os avisos dividem a MESMA linha; se faltar espaço os avisos
                                        descem inteiros — nunca cobrem nem cortam o nome.
                                        Celular: número e valor em cima, nome COMPLETO (fantasia e razão) e avisos abaixo. */}
                                    <div className="grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 md:gap-x-3 gap-y-1 items-start">
                                        <div className="flex items-center gap-1.5 flex-wrap min-w-0 md:pt-0.5">
                                            {pedido.situacaoCA === 'FATURADO' && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); toggleSelecao(pedido.id); }}
                                                    className="inline-flex items-center justify-center h-11 w-11 -ml-2.5 md:h-7 md:w-7 md:ml-0 flex-shrink-0 text-gray-500 hover:text-primary transition-colors"
                                                    aria-label={`Selecionar pedido ${fmtNumero(pedido)}`}
                                                >
                                                    {selecionados.has(pedido.id) ? <CheckSquare className="h-5 w-5 text-primary" /> : <Square className="h-5 w-5" />}
                                                </button>
                                            )}
                                            {!pedidoFaturado(pedido) && (
                                                <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-[#cba258] text-white shrink-0 tracking-wide" title="Pedido ainda não faturado">
                                                    NOVO
                                                </span>
                                            )}
                                            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0 ${pedido.especial ? 'text-purple-700 bg-purple-100' : 'text-primaryDark bg-mint'}`}>
                                                {fmtNumero(pedido)}
                                            </span>
                                            {encaixe && (
                                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 shrink-0 flex items-center gap-1" title="Pedido de encaixe de entrega">
                                                    <AlertTriangle className="h-3 w-3" /> ENCAIXE
                                                </span>
                                            )}
                                        </div>
                                        <div className="text-[17px] md:text-[16px] font-extrabold text-gray-900 whitespace-nowrap text-right md:col-start-3 md:row-start-1">
                                            R$ {totalPedido.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                        </div>
                                        <div className="col-span-2 md:col-span-1 md:col-start-2 md:row-start-1 min-w-0 md:flex md:flex-wrap md:items-center md:gap-x-4 md:gap-y-1.5">
                                            <div className="min-w-0 md:flex md:flex-wrap md:items-baseline md:gap-x-2.5 md:gap-y-0">
                                                <h3 className="min-w-0 text-[16px] md:text-[14.5px] font-extrabold text-gray-900 leading-snug">
                                                    {pedido.cliente ? (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => abrirFichaCliente(e, pedido.cliente)}
                                                            className="text-left hover:underline hover:text-primaryDark py-3.5 -my-3.5 md:py-1 md:-my-1 [overflow-wrap:anywhere]"
                                                            title="Ver ficha do cliente"
                                                        >
                                                            {nome.principal}
                                                        </button>
                                                    ) : (
                                                        <span className="[overflow-wrap:anywhere]">Cliente Desconhecido</span>
                                                    )}
                                                    <SeloInadimplencia situacao={pedido.inadimplencia} compacto className="shrink-0 ml-1.5 align-middle"
                                                        onClick={() => setPopupInad({ id: pedido.clienteId || pedido.cliente?.UUID, nome: nomeParaModais })} />
                                                </h3>
                                                {nome.secundario && (
                                                    <div className="text-[11.5px] font-semibold uppercase tracking-wide text-gray-600 leading-snug [overflow-wrap:anywhere] min-w-0">
                                                        {nome.secundario}
                                                    </div>
                                                )}
                                            </div>
                                            {/* Aviso INTERNO: preço acima/abaixo da tabela do cliente + promoção, e hábito de compra
                                                (produto novo / voltou / 1º pedido). Mesma linha do nome no computador. */}
                                            <div className="flex flex-wrap items-center gap-1 md:gap-1.5 min-w-0 mt-1.5 md:mt-0 empty:hidden [&_span]:text-[11px]">
                                                <TarjaAvisoPreco aviso={pedido.avisoPreco} compacto />
                                                <TarjaAvisoCompra aviso={pedido.avisoCompra} compacto />
                                            </div>
                                        </div>
                                    </div>

                                    {/* Entrega e cidade (sempre à vista). No computador correm na mesma linha:
                                        vendedor, criação (+ quem lançou), embarque e observação. */}
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] md:text-[12px] text-gray-700">
                                        <span className="inline-flex items-center gap-1.5 font-semibold text-gray-900">
                                            <Calendar className="h-3.5 w-3.5 flex-none text-gray-500" aria-hidden="true" />
                                            Entrega {entregaTxt}
                                        </span>
                                        {localTxt && (
                                            <span className="inline-flex items-center gap-1.5 uppercase font-medium min-w-0">
                                                <MapPin className="h-3.5 w-3.5 flex-none text-gray-500" aria-hidden="true" />
                                                <span className="min-w-0 [overflow-wrap:anywhere]">{localTxt}</span>
                                            </span>
                                        )}
                                        {ehDesktop && (
                                            <>
                                                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-gray-600">
                                                    <User className="h-3.5 w-3.5 flex-none text-gray-500" aria-hidden="true" />
                                                    Vendedor: <b className="font-semibold text-gray-800">{vendedorNome}</b>
                                                </span>
                                                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-gray-600">
                                                    <Clock className="h-3.5 w-3.5 flex-none text-gray-500" aria-hidden="true" />
                                                    <span>Criação {criacaoTxt}{porNome ? <> · por <b className="font-semibold text-gray-800">{porNome}</b></> : null}</span>
                                                </span>
                                                {pedido.embarque && (
                                                    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-gray-600">
                                                        <Truck className="h-3.5 w-3.5 flex-none text-gray-500" aria-hidden="true" />
                                                        <span>
                                                            <b className="font-semibold text-gray-800">Emb. #{pedido.embarque.numero}</b>
                                                            {pedido.embarque.responsavel?.nome ? ` · ${pedido.embarque.responsavel.nome}` : ''}
                                                            {mostraStatusEntrega && (
                                                                <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${statusEntregaCls}`}>{pedido.statusEntrega}</span>
                                                            )}
                                                        </span>
                                                    </span>
                                                )}
                                                {/* Observações do pedido — encaixe já virou o selo acima; aqui só o resto do texto */}
                                                {obsExibida && (
                                                    <span className="basis-full text-[11.5px] italic text-gray-700 line-clamp-2 whitespace-pre-line" title={obsExibida}>
                                                        {obsExibida}
                                                    </span>
                                                )}
                                            </>
                                        )}
                                    </div>

                                    {(pedido.kitFestaPedido || pedido.enderecoEntregaPedido || localParaExibir(pedido.localEntrega, pedido.kitFestaPedido)) && (
                                        <EntregarEm
                                            compacto
                                            localEntrega={localParaExibir(pedido.localEntrega, pedido.kitFestaPedido)}
                                            onLocal={() => abrirLocal(pedido)}
                                            modo={pedido.kitFestaPedido?.modo ?? null}
                                            enderecoPedido={(pedido.enderecoEntregaPedido ? pedido.enderecoEntregaPedido.texto : pedido.kitFestaPedido?.enderecoEntrega) ?? null}
                                            divergeCadastro={(pedido.enderecoEntregaPedido ? pedido.enderecoEntregaPedido.divergeCadastro : pedido.kitFestaPedido?.divergeCadastro) ?? null}
                                            linkLocalizacao={(pedido.enderecoEntregaPedido ? pedido.enderecoEntregaPedido.link : pedido.kitFestaPedido?.linkLocalizacao) ?? null}
                                            enderecoCadastro={enderecoDoCadastro(pedido.cliente)}
                                        />
                                    )}

                                    {/* Informações acrescentadas depois (app/Ana): quantas + a última; tocar abre o pedido */}
                                    <SeloObservacoes observacoes={pedido.observacoesAdicionais} onClick={() => setSelectedPedido(pedido)} />

                                    {/* Bonificação: escolha do vendedor + estado da NF-e, em LINHA PRÓPRIA.
                                        Na linha dos selos eles disputam espaço com os botões e, a 375px,
                                        "📄 Com nota" ficava escondido por baixo deles. */}
                                    {pedido.bonificacao && (
                                        <div className="flex flex-wrap items-center gap-1">
                                            <span
                                                className={`px-2 py-1 text-[11px] leading-tight font-semibold rounded-full whitespace-nowrap ${pedido.nfBonificacao ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}
                                                title={pedido.nfBonificacao
                                                    ? `Marcada COM NOTA${pedido.nfBonificacaoDefinidaPorNome ? ` por ${pedido.nfBonificacaoDefinidaPorNome}` : ''}${pedido.nfBonificacaoDefinidaEm ? ` em ${fmtData(pedido.nfBonificacaoDefinidaEm)}` : ''}`
                                                    : 'Sai só com o romaneio — nenhuma nota será emitida'}
                                            >
                                                {pedido.nfBonificacao ? '📄 Com nota' : 'Sem nota'}
                                            </span>
                                            {(() => {
                                                const est = estadoNotaBonificacao(pedido);
                                                if (!est) return null;
                                                return (
                                                    <span className={`px-2 py-1 text-[11px] leading-tight font-semibold rounded-full whitespace-nowrap ${est.cls}`}>
                                                        {est.texto}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                    )}

                                    {ehDesktop ? (
                                        /* Computador: selos de status à esquerda, botões à direita (quebram juntos se faltar espaço) */
                                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                                            <div className="flex flex-wrap items-center gap-1 min-w-0">{selosStatus}</div>
                                            <div className="flex flex-wrap items-center justify-end gap-1 ml-auto">
                                                {acoesDiretas.map(botaoAcao)}
                                                {botaoEditar}
                                                {botaoDetalhes}
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            {/* Celular: selos + "Mostrar mais" (criação, quem lançou, vendedor, embarque, observação) */}
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-1 min-w-0 flex-1">{selosStatus}</div>
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setMaisAbertos(prev => {
                                                            const prox = new Set(prev);
                                                            if (prox.has(pedido.id)) prox.delete(pedido.id); else prox.add(pedido.id);
                                                            return prox;
                                                        });
                                                    }}
                                                    className="flex-none inline-flex items-center gap-1 min-h-[44px] -my-2 pl-2 pr-1 text-[12.5px] font-bold text-primaryDark"
                                                    aria-expanded={maisAberto}
                                                    title={`Mostra: criação, vendedor${pedido.embarque ? ', embarque' : ''}${obsExibida ? ', observação' : ''}`}
                                                    data-mostrar-mais
                                                >
                                                    {maisAberto ? 'Mostrar menos' : 'Mostrar mais'}
                                                    {maisAberto ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                                                </button>
                                            </div>
                                            {maisAberto && (
                                                <ul className="space-y-1.5 pb-1 pt-2 border-t border-gray-100" data-mais-corpo>
                                                    <li className="flex items-start gap-2 text-[12.5px] text-gray-700 leading-snug">
                                                        <Clock className="h-3.5 w-3.5 flex-none mt-0.5 text-gray-500" aria-hidden="true" />
                                                        <span className="min-w-0 [overflow-wrap:anywhere]">Criação <b className="font-semibold text-gray-900">{criacaoTxt}</b>{porNome ? <> · por <b className="font-semibold text-gray-900">{porNome}</b></> : null}</span>
                                                    </li>
                                                    <li className="flex items-start gap-2 text-[12.5px] text-gray-700 leading-snug">
                                                        <User className="h-3.5 w-3.5 flex-none mt-0.5 text-gray-500" aria-hidden="true" />
                                                        <span className="min-w-0 [overflow-wrap:anywhere]">Vendedor: <b className="font-semibold text-gray-900">{vendedorNome}</b></span>
                                                    </li>
                                                    {pedido.embarque && (
                                                        <li className="flex items-start gap-2 text-[12.5px] text-gray-700 leading-snug">
                                                            <Truck className="h-3.5 w-3.5 flex-none mt-0.5 text-gray-500" aria-hidden="true" />
                                                            <span className="min-w-0 [overflow-wrap:anywhere]">
                                                                Embarque #{pedido.embarque.numero}
                                                                {pedido.embarque.responsavel?.nome ? <> · <b className="font-semibold text-gray-900">{pedido.embarque.responsavel.nome}</b></> : null}
                                                                {mostraStatusEntrega && (
                                                                    <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${statusEntregaCls}`}>{pedido.statusEntrega}</span>
                                                                )}
                                                            </span>
                                                        </li>
                                                    )}
                                                    {obsExibida && (
                                                        <li className="flex items-start gap-2 text-[12.5px] text-gray-700 leading-snug">
                                                            <MessageSquare className="h-3.5 w-3.5 flex-none mt-0.5 text-gray-500" aria-hidden="true" />
                                                            <span className="min-w-0 italic whitespace-pre-line [overflow-wrap:anywhere]">Observação: {obsExibida}</span>
                                                        </li>
                                                    )}
                                                </ul>
                                            )}
                                            {/* Botões: principais à esquerda (+ ⋯ Mais ações), Editar/Detalhes sempre no canto direito */}
                                            <div className="flex flex-wrap items-center gap-1.5 border-t border-gray-100 pt-2">
                                                <div className="flex items-center gap-1.5 flex-none">
                                                    {acoesDiretas.map(botaoAcao)}
                                                    {acoesNoMenu.length > 0 && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); setMenuMaisId(menuAberto ? null : pedido.id); }}
                                                            className={`inline-flex items-center justify-center h-11 w-11 rounded-full border border-gray-300 text-gray-700 transition-colors ${menuAberto ? 'bg-mint' : 'bg-white hover:bg-gray-50'}`}
                                                            aria-expanded={menuAberto}
                                                            aria-label="Mais ações"
                                                            title="Mais ações"
                                                            data-menu-mais={pedido.id}
                                                            data-mais-acoes
                                                        >
                                                            <MoreHorizontal className="h-5 w-5" />
                                                        </button>
                                                    )}
                                                </div>
                                                <div className={`flex flex-1 items-center gap-1.5 ${abreEdicao ? 'min-w-[150px]' : 'min-w-[88px]'}`}>
                                                    {botaoEditar}
                                                    {botaoDetalhes}
                                                </div>
                                            </div>
                                            {menuAberto && acoesNoMenu.length > 0 && (
                                                <div className="grid grid-cols-2 gap-2" data-menu-mais={pedido.id} data-mais-acoes-painel>
                                                    {acoesNoMenu.map(itemMenuAcao)}
                                                </div>
                                            )}
                                        </>
                                    )}
                                  </div>
                                </div>
                                );
                            })
                        )}
                    </div>
                    {/* Rodapé: contador + Carregar mais (paginação servidor) */}
                    {!loading && pedidos.length > 0 && (
                        <div className="flex flex-col items-center gap-2 p-3 border-t border-gray-100">
                            <span className="text-[11px] text-gray-500">
                                {soNotaRecusada
                                    ? `Mostrando ${pedidosVisiveis.length} com nota recusada/cancelada entre os ${pedidos.length} carregados (de ${total})`
                                    : `Mostrando ${pedidos.length} de ${total}`}
                            </span>
                            {pedidos.length < total && (
                                <button
                                    onClick={carregarMais}
                                    disabled={loadingMais}
                                    className="w-full sm:w-auto px-6 py-2.5 rounded-full border border-gray-300 text-sm text-gray-600 font-semibold hover:bg-gray-50 flex items-center justify-center gap-2 disabled:opacity-60"
                                >
                                    {loadingMais && <Loader2 className="h-4 w-4 animate-spin" />}
                                    Carregar mais {Math.min(TAM_PAGINA, total - pedidos.length)}
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {popupInad && popupInad.id && (
                <PopupContasEmAberto clienteId={popupInad.id} clienteNome={popupInad.nome} onClose={() => setPopupInad(null)} />
            )}

            {/* Modal de Detalhes */}
            {selectedPedido && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 z-50 animate-in fade-in">
                    <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-2xl max-h-[92vh] sm:max-h-[90vh] flex flex-col">
                        <div className="flex justify-between items-center p-3 sm:p-4 border-b">
                            <div className="min-w-0">
                                <h2 className="text-base sm:text-lg font-black text-gray-900 truncate">
                                    Pedido {fmtNumero(selectedPedido)}
                                </h2>
                                {(() => {
                                    const selo = seloDevolucao(selectedPedido);
                                    return selo ? (
                                        <span
                                            data-selo-devolucao-popup
                                            className={`mt-0.5 mb-0.5 px-2 py-1 inline-flex items-center gap-1 text-[10px] leading-tight font-semibold rounded-full ${selo.cls}`}
                                            title={selo.dica}
                                        >
                                            <Undo2 className="h-2.5 w-2.5" /> {selo.texto}
                                        </span>
                                    ) : null;
                                })()}
                                {selectedPedido.cliente ? (
                                    <button
                                        type="button"
                                        onClick={(e) => abrirFichaCliente(e, selectedPedido.cliente)}
                                        className="text-xs text-gray-500 truncate hover:underline hover:text-primaryDark text-left py-1 -my-1"
                                        title="Ver ficha do cliente"
                                    >
                                        {selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome}
                                    </button>
                                ) : (
                                    <p className="text-xs text-gray-500 truncate">Cliente Desconhecido</p>
                                )}
                                {nomeVenda(selectedPedido.cliente).secundario && (
                                    <p className="text-[11px] text-gray-600 truncate" title={nomeVenda(selectedPedido.cliente).secundario}>Razão: {nomeVenda(selectedPedido.cliente).secundario}</p>
                                )}
                            </div>
                            <button onClick={() => setSelectedPedido(null)} className="p-2 text-gray-400 hover:text-gray-700 shrink-0"><X className="h-6 w-6" /></button>
                        </div>
                        <div className="p-3 sm:p-4 overflow-y-auto flex-1 space-y-3 sm:space-y-4">
                            {/* Faixa de cliente em atraso (qualquer pedido do cliente) */}
                            {inadSel?.inadimplente && (
                                <div data-faixa-inad-pedido className="bg-red-50 border border-red-300 text-red-800 rounded-lg px-3 py-2.5 flex items-start gap-2 text-sm">
                                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                    <div className="min-w-0 flex-1">
                                        <p className="font-bold leading-tight">Cliente com {Number(inadSel.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em atraso</p>
                                        <p className="text-xs mt-0.5">
                                            {inadSel.parcelasVencidas != null ? `${inadSel.parcelasVencidas} ${Number(inadSel.parcelasVencidas) === 1 ? 'parcela' : 'parcelas'}` : ''}
                                            {inadSel.diasMaisAntiga != null ? `${inadSel.parcelasVencidas != null ? ', a ' : 'A '}mais antiga há ${inadSel.diasMaisAntiga}d` : ''}
                                            {' · '}
                                            <button type="button" className="underline font-semibold py-2 -my-2"
                                                onClick={() => setPopupInad({ id: selectedPedido.clienteId || selectedPedido.cliente?.UUID, nome: selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome })}>
                                                ver contas
                                            </button>
                                        </p>
                                    </div>
                                </div>
                            )}
                            {/* Pedido cancelado — some da fila de faturamento e não emite NF-e */}
                            {selectedPedido.cancelado && (
                                <div className="bg-red-50 p-3 rounded border border-red-200">
                                    <div className="flex items-center gap-2 text-sm font-bold text-red-800">
                                        <Ban className="h-4 w-4 shrink-0" /> Pedido cancelado
                                    </div>
                                    <p className="mt-1 text-xs text-red-700">
                                        Não entra mais na fila de faturamento e não pode emitir NF-e.
                                        {selectedPedido.canceladoEm ? ` Cancelado em ${fmtDataHora(selectedPedido.canceladoEm)}` : ''}
                                        {selectedPedido.canceladoPorNome ? ` por ${selectedPedido.canceladoPorNome}` : ''}.
                                    </p>
                                    {selectedPedido.motivoCancelamento && (
                                        <p className="mt-1 text-xs text-red-700"><strong>Motivo:</strong> {selectedPedido.motivoCancelamento}</p>
                                    )}
                                </div>
                            )}
                            {/* Cancelar pelo modal (mesma regra da lista: sem NF, sem carga, não entregue) */}
                            {!selectedPedido.cancelado && !notaFiscalViva(selectedPedido)
                                && !selectedPedido.embarqueId
                                && (!selectedPedido.statusEntrega || selectedPedido.statusEntrega === 'PENDENTE')
                                && (selectedPedido.bonificacao ? podeExcluirBonificacao : selectedPedido.especial ? podeExcluirEspecial : podeExcluirPedido) && (
                                <div className="bg-amber-50 p-3 rounded border border-amber-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-amber-900">A venda não vai acontecer?</span>
                                    <button
                                        onClick={() => handleCancelarPedido(selectedPedido)}
                                        disabled={cancelando === selectedPedido.id}
                                        className="px-4 py-2 bg-white border border-amber-500 text-amber-700 hover:bg-amber-100 rounded-full font-semibold text-sm flex items-center gap-1 disabled:opacity-50"
                                    >
                                        <Ban className="h-4 w-4" /> {cancelando === selectedPedido.id ? 'Cancelando…' : 'Cancelar pedido'}
                                    </button>
                                </div>
                            )}
                            {/* Actions area inside modal */}
                            {selectedPedido.especial && selectedPedido.statusEnvio === 'ENVIAR' && (
                                <div className="bg-purple-50 p-3 rounded border border-purple-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-purple-900">Pendente de aprovação</span>
                                    <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                                        <button onClick={() => { setSelectedPedido(null); navigate(`/pedidos/editar/${selectedPedido.id}`); }} className="px-4 py-2 bg-blue-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1">
                                            <Pencil className="h-4 w-4" /> Editar
                                        </button>
                                        {podeAprovar && (
                                            <button onClick={() => handleAprovarEspecial(selectedPedido.id)} disabled={travadoParaMim || aprovando === selectedPedido.id} className={`px-4 py-2 rounded font-bold text-sm shadow-sm ${classeBtnInad('bg-purple-600 text-white')}`}>{rotuloInad('Aprovar agora', 'aprovar')}</button>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial === false && (
                                            <span className="text-xs text-gray-500 self-center">Pedido interno — não converte em nota fiscal</span>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial !== false && (
                                            <button onClick={() => handleConverterEspecial(selectedPedido)} disabled={convertendo === selectedPedido.id || travadoParaMim}
                                                className={`px-4 py-2 rounded font-bold text-sm shadow-sm flex items-center gap-1 disabled:opacity-50 ${classeBtnInad('bg-primary hover:bg-primaryDark text-white')}`}>
                                                <Zap className="h-4 w-4" /> {convertendo === selectedPedido.id ? 'Convertendo…' : rotuloInad('Converter em pedido c/ NF', 'converter')}
                                            </button>
                                        )}
                                    </div>
                                    {avisoTravaInad}
                                </div>
                            )}
                            {selectedPedido.especial && selectedPedido.statusEnvio === 'RECEBIDO' && (podeReverter || podeAprovar) && (
                                <div className="bg-orange-50 p-3 rounded border border-orange-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-orange-900">Pedido faturado</span>
                                    <div className="flex gap-2 flex-wrap w-full sm:w-auto">
                                        {podeReverter && (
                                            <button
                                                onClick={() => handleReverterEspecial(selectedPedido.id)}
                                                disabled={revertendo === selectedPedido.id}
                                                className="px-4 py-2 bg-orange-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1 hover:bg-orange-700 disabled:opacity-50"
                                            >
                                                <RotateCcw className="h-4 w-4" /> {revertendo === selectedPedido.id ? 'Revertendo...' : 'Reverter para Aberto'}
                                            </button>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial === false && (
                                            <span className="text-xs text-gray-500 self-center">Pedido interno — não converte em nota fiscal</span>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial !== false && (
                                            <button onClick={() => handleConverterEspecial(selectedPedido)} disabled={convertendo === selectedPedido.id || travadoParaMim}
                                                className={`px-4 py-2 rounded font-bold text-sm shadow-sm flex items-center gap-1 disabled:opacity-50 ${classeBtnInad('bg-primary hover:bg-primaryDark text-white')}`}>
                                                <Zap className="h-4 w-4" /> {convertendo === selectedPedido.id ? 'Convertendo…' : rotuloInad('Converter em pedido c/ NF', 'converter')}
                                            </button>
                                        )}
                                    </div>
                                    {avisoTravaInad}
                                </div>
                            )}
                            {selectedPedido.especial && ['ABERTO', 'ERRO'].includes(selectedPedido.statusEnvio) && !(['APROVADO', 'FATURADO', 'EM_ABERTO'].includes(selectedPedido.situacaoCA)) && (
                                <div className="bg-blue-50 p-3 rounded border border-blue-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-blue-900">Pedido em aberto</span>
                                    <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                                        <button onClick={() => { setSelectedPedido(null); navigate(`/pedidos/editar/${selectedPedido.id}`); }} className="px-4 py-2 bg-blue-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1">
                                            <Pencil className="h-4 w-4" /> Editar
                                        </button>
                                        {podeAprovar && (
                                            <button onClick={() => handleAprovarEspecial(selectedPedido.id)} disabled={travadoParaMim || aprovando === selectedPedido.id} className={`px-4 py-2 rounded font-bold text-sm shadow-sm flex items-center gap-1 ${classeBtnInad('bg-green-600 text-white')}`}>
                                                <CheckCircle className="h-4 w-4" /> {rotuloInad('Faturar', 'faturar')}
                                            </button>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial === false && (
                                            <span className="text-xs text-gray-500 self-center">Pedido interno — não converte em nota fiscal</span>
                                        )}
                                        {podeAprovar && selectedPedido.podeConverterEspecial !== false && (
                                            <button onClick={() => handleConverterEspecial(selectedPedido)} disabled={convertendo === selectedPedido.id || travadoParaMim}
                                                className={`px-4 py-2 rounded font-bold text-sm shadow-sm flex items-center gap-1 disabled:opacity-50 ${classeBtnInad('bg-primary hover:bg-primaryDark text-white')}`}>
                                                <Zap className="h-4 w-4" /> {convertendo === selectedPedido.id ? 'Convertendo…' : rotuloInad('Converter em pedido c/ NF', 'converter')}
                                            </button>
                                        )}
                                    </div>
                                    {avisoTravaInad}
                                </div>
                            )}

                            {/* Bonificação: pendente de aprovação */}
                            {selectedPedido.bonificacao && selectedPedido.statusEnvio === 'ENVIAR' && (
                                <div className="bg-green-50 p-3 rounded border border-green-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-green-900">Bonificação pendente de aprovação</span>
                                    <div className="flex gap-2">
                                        <button onClick={() => { setSelectedPedido(null); navigate(`/pedidos/editar/${selectedPedido.id}`); }} className="px-4 py-2 bg-blue-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1">
                                            <Pencil className="h-4 w-4" /> Editar
                                        </button>
                                        {podeAprovarBonificacao && (
                                            <button onClick={() => handleAprovarBonificacao(selectedPedido.id)} disabled={aprovando === selectedPedido.id} className="px-4 py-2 bg-green-600 text-white rounded font-bold text-sm shadow-sm disabled:opacity-50">{aprovando === selectedPedido.id ? 'Aprovando...' : 'Aprovar agora'}</button>
                                        )}
                                    </div>
                                </div>
                            )}
                            {/* Bonificação: faturada */}
                            {selectedPedido.bonificacao && selectedPedido.statusEnvio === 'RECEBIDO' && podeReverterBonificacao && (
                                <div className="bg-orange-50 p-3 rounded border border-orange-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-orange-900">Bonificação faturada</span>
                                    <button
                                        onClick={() => handleReverterBonificacao(selectedPedido.id)}
                                        disabled={revertendo === selectedPedido.id}
                                        className="px-4 py-2 bg-orange-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1 hover:bg-orange-700 disabled:opacity-50"
                                    >
                                        <RotateCcw className="h-4 w-4" /> {revertendo === selectedPedido.id ? 'Revertendo...' : 'Reverter para Aberto'}
                                    </button>
                                </div>
                            )}
                            {/* Bonificação: em aberto */}
                            {selectedPedido.bonificacao && ['ABERTO', 'ERRO'].includes(selectedPedido.statusEnvio) && !(['APROVADO', 'FATURADO', 'EM_ABERTO'].includes(selectedPedido.situacaoCA)) && (
                                <div className="bg-green-50 p-3 rounded border border-green-200 flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-sm font-bold text-green-900">Bonificação em aberto</span>
                                    <div className="flex gap-2">
                                        <button onClick={() => { setSelectedPedido(null); navigate(`/pedidos/editar/${selectedPedido.id}`); }} className="px-4 py-2 bg-blue-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1">
                                            <Pencil className="h-4 w-4" /> Editar
                                        </button>
                                        {podeAprovarBonificacao && (
                                            <button onClick={() => handleAprovarBonificacao(selectedPedido.id)} disabled={aprovando === selectedPedido.id} className="px-4 py-2 bg-green-600 text-white rounded font-bold text-sm shadow-sm flex items-center gap-1 disabled:opacity-50">
                                                <CheckCircle className="h-4 w-4" /> Faturar
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}
                            
                            {/* Nota por e-mail: só NF-e AUTORIZADA do app (venda ou bonificação com nota). O servidor confere tudo de novo. */}
                            {!selectedPedido.especial && selectedPedido.notaApp?.id && selectedPedido.notaApp.status === 'AUTORIZADO' && podeBaixarDanfeNota && (
                                <div data-faixa-nfe-email className="bg-green-50 border border-green-200 rounded-lg px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2">
                                    <p className="flex items-center gap-2 text-sm font-bold text-green-900 min-w-0 flex-1">
                                        <FileCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                                        <span className="min-w-0 break-words">{selectedPedido.notaApp.numero != null ? `NF-e nº ${selectedPedido.notaApp.numero} autorizada` : 'NF-e autorizada'}</span>
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => setEmailNota({
                                            notaId: selectedPedido.notaApp.id,
                                            numero: selectedPedido.notaApp.numero ?? null,
                                            subtitulo: selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome || '',
                                        })}
                                        className="w-full sm:w-auto min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-sm flex items-center justify-center gap-2"
                                        data-enviar-nota-email
                                    >
                                        <Mail className="h-4 w-4" aria-hidden="true" /> Enviar nota por e-mail
                                    </button>
                                </div>
                            )}
                            {/* Nota antiga do Conta Azul: o app não tem o arquivo na Focus, então não envia */}
                            {/* Só quando o botão DANFE da linha existe e serve (FATURADO, não bonificação, nota não recusada/cancelada) — a rota /pedidos/:id/danfe só exige login */}
                            {!selectedPedido.especial && !selectedPedido.notaApp && selectedPedido.nfeChave
                                && selectedPedido.situacaoCA === 'FATURADO' && !selectedPedido.bonificacao && !semNotaValida(selectedPedido) && (
                                <p data-dica-nfe-ca className="flex items-start gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs text-gray-600">
                                    <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                                    <span className="min-w-0">Nota emitida no Conta Azul: baixe a DANFE e envie pelo seu e-mail.</span>
                                </p>
                            )}

                            {/* Vendedor + reatribuição */}
                            <div className="bg-indigo-50/60 p-3 rounded border border-indigo-100">
                                <p className="text-[10px] uppercase font-bold text-indigo-700 mb-1">Vendedor</p>
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-sm font-bold text-gray-800">{selectedPedido.vendedor?.nome || '—'}</p>
                                </div>
                                {podeReatribuirVendedor && (
                                    <div className="mt-2 flex flex-col sm:flex-row gap-2">
                                        <SelectBusca
                                            value={novoVendedorId}
                                            onChange={e => setNovoVendedorId(e.target.value)}
                                            className="flex-1"
                                        >
                                            <option value="">Selecionar novo vendedor…</option>
                                            {/* Reatribuir é atribuição: só vendedor na ativa */}
                                            {somenteAtivos(todosVendedores).filter(v => v.id !== selectedPedido.vendedorId).map(v => (
                                                <option key={v.id} value={v.id}>{v.nome}</option>
                                            ))}
                                        </SelectBusca>
                                        <button
                                            onClick={handleReatribuirVendedor}
                                            disabled={!novoVendedorId || reatribuindo}
                                            className="px-3 py-1.5 bg-indigo-600 text-white text-sm font-bold rounded shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                                        >
                                            {reatribuindo ? 'Salvando…' : 'Reatribuir'}
                                        </button>
                                    </div>
                                )}
                                <p className="text-[10px] text-gray-500 mt-1">Ajuste apenas no app.</p>
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                                <div><p className="text-[10px] uppercase font-bold text-gray-500">Entrega</p><p className="font-bold">{new Date(selectedPedido.dataVenda).toLocaleDateString('pt-BR')}{selectedPedido.horaEntrega ? ` ${selectedPedido.horaEntrega}` : ''}</p></div>
                                <div><p className="text-[10px] uppercase font-bold text-gray-500">Emissão</p><p className="font-medium">{new Date(selectedPedido.createdAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} {new Date(selectedPedido.createdAt).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}</p>{(detalheExtra?.usuarioLancamento || selectedPedido.usuarioLancamento)?.nome && <p className="text-[11px] text-gray-500 truncate">por {(detalheExtra?.usuarioLancamento || selectedPedido.usuarioLancamento).nome}</p>}</div>
                                <div className="col-span-2"><p className="text-[10px] uppercase font-bold text-gray-500">Pagamento</p><p className="font-medium">{selectedPedido.nomeCondicaoPagamento || 'N/D'}</p></div>
                            </div>

                            {/* Onde entregar: Kit Festa (endereço do pedido) ou endereço digitado pela equipe/Ana */}
                            {(() => {
                                const kf = detalheExtra?.kitFestaPedido ?? selectedPedido.kitFestaPedido;
                                const ep = detalheExtra ? detalheExtra.enderecoEntregaPedido : selectedPedido.enderecoEntregaPedido;
                                // Local de entrega fora do cadastro / faltando escolher (só existe com o recurso ligado e cliente com outra loja)
                                const leDetalhe = detalheExtra ? detalheExtra.localEntrega : selectedPedido.localEntrega;
                                const localExib = localParaExibir(leDetalhe, kf);
                                const temOutraLoja = (detalheExtra ? detalheExtra.clienteTemOutraLoja : selectedPedido.clienteTemOutraLoja) === true;
                                // Só dá para editar enquanto a entrega não saiu (o servidor confere de novo e explica o motivo)
                                const entregaPendente = !selectedPedido.statusEntrega || selectedPedido.statusEntrega === 'PENDENTE';
                                const editavel = entregaPendente && !selectedPedido.cancelado && !selectedPedido.devolucaoFinalizada
                                    && selectedPedido.statusEnvio !== 'EXCLUIDO' && kf?.modo !== 'retirada';
                                const abrirEdicao = () => setEditandoEndereco({
                                    pedidoId: selectedPedido.id,
                                    rotulo: `Pedido ${fmtNumero(selectedPedido)}${selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome ? ` · ${selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome}` : ''}`
                                });
                                // Cliente com outra loja e o Cadastro escolhido: botão discreto para corrigir uma escolha feita por engano
                                const botaoAlterarLocal = (editavel && temOutraLoja && !localExib) ? (
                                    <button type="button" onClick={() => abrirLocal(selectedPedido)} data-testid="botao-alterar-local-detalhe"
                                        className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-[32px] px-3 text-xs font-semibold text-primary border border-primary/40 rounded-full bg-white hover:bg-mint/40">
                                        <MapPin className="h-3.5 w-3.5" /> Alterar local
                                    </button>
                                ) : null;
                                if (kf || ep || localExib) {
                                    return (
                                        <>
                                        <EntregarEm
                                            localEntrega={localExib}
                                            onLocal={editavel ? () => abrirLocal(selectedPedido) : null}
                                            modo={kf?.modo ?? null}
                                            enderecoPedido={(ep ? ep.texto : kf?.enderecoEntrega) ?? null}
                                            divergeCadastro={(ep ? ep.divergeCadastro : kf?.divergeCadastro) ?? null}
                                            linkLocalizacao={(ep ? ep.link : kf?.linkLocalizacao) ?? null}
                                            enderecoCadastro={enderecoDoCadastro(detalheExtra?.cliente || selectedPedido.cliente)}
                                            onEditar={editavel ? abrirEdicao : null}
                                        />
                                        {botaoAlterarLocal && <div className="mt-2">{botaoAlterarLocal}</div>}
                                        </>
                                    );
                                }
                                // Pedido comum sem endereço digitado: só um botão discreto (a tela fica como era)
                                if (!editavel) return null;
                                return (
                                    <div className="flex flex-wrap gap-2">
                                        <button type="button" onClick={abrirEdicao}
                                            className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-[32px] px-3 text-xs font-semibold text-primary border border-primary/40 rounded-full bg-white hover:bg-mint/40">
                                            <MapPin className="h-3.5 w-3.5" /> Informar endereço/link de entrega
                                        </button>
                                        {botaoAlterarLocal}
                                    </div>
                                );
                            })()}

                            {/* Especial convertido — faixa de origem */}
                            {(detalheExtra?.avisosConversao || selectedPedido.avisosConversao || []).length > 0 && (() => {
                                const av = (detalheExtra?.avisosConversao || selectedPedido.avisosConversao)[0];
                                return (
                                    <div className="bg-amber-50 p-3 rounded border border-amber-200 text-sm text-amber-900">
                                        <p className="font-bold flex items-center gap-1"><Zap className="h-4 w-4" /> Especial convertido</p>
                                        <p className="text-xs mt-1">
                                            Nasceu como pedido especial <b>ZZ#{av.numeroAntigo ?? '?'}</b> e virou o pedido <b>#{av.numeroNovo ?? selectedPedido.numero}</b> em {fmtDataHora(av.createdAt)}.
                                            {av.valorPago != null ? <> Já recebido na conversão: <b>{fmtMoeda(av.valorPago)}</b>.</> : null}
                                        </p>
                                        <p className="text-[11px] text-amber-700 mt-0.5">Entrega, carga e pagamentos abaixo são deste mesmo pedido — nada foi apagado na conversão.</p>
                                    </div>
                                );
                            })()}

                            {/* Recebimento — parcela a parcela, sem precisar abrir Contas a Receber */}
                            <div className="bg-green-50/50 p-3 rounded border border-green-100 space-y-1.5">
                                <p className="text-[10px] uppercase font-bold text-green-700 flex items-center gap-1"><CircleDollarSign className="h-3.5 w-3.5" /> Recebimento</p>
                                {!detalheExtra ? <p className="text-xs text-gray-500">Carregando…</p> : (() => {
                                    const cr = detalheExtra.contaReceber;
                                    if (!cr) return (
                                        <p className="text-xs text-gray-500">
                                            {selectedPedido.bonificacao
                                                ? 'Bonificação — não gera conta a receber.'
                                                : 'Ainda sem conta a receber — ela é criada quando o pedido é finalizado/faturado.'}
                                        </p>
                                    );
                                    const parcelas = cr.parcelas || [];
                                    const hoje = new Date();
                                    const recebido = parcelas.reduce((s, p) => s + Number(p.valorPago || 0), 0);
                                    return (<>
                                        {parcelas.map(p => {
                                            const vencida = p.status === 'PENDENTE' && new Date(p.dataVencimento) < hoje;
                                            const [stLabel, stCls] = p.status === 'PAGO' ? ['Pago', 'bg-green-100 text-green-800']
                                                : p.status === 'PARCIAL' ? ['Parcial', 'bg-yellow-100 text-yellow-800']
                                                : p.status === 'CANCELADO' ? ['Cancelado', 'bg-gray-100 text-gray-500']
                                                : vencida ? ['Vencido', 'bg-red-100 text-red-700']
                                                : ['Em aberto', 'bg-gray-100 text-gray-700'];
                                            return (
                                                <div key={p.id} className="flex items-center justify-between gap-2 text-xs py-1 border-b border-green-100 last:border-0 flex-wrap">
                                                    <span className="text-gray-700">Parcela {p.numeroParcela}/{parcelas.length} · venc. {fmtData(p.dataVencimento)}</span>
                                                    <span className={`px-1.5 py-0.5 rounded-full font-semibold ${stCls}`}>{stLabel}</span>
                                                    <span className="font-bold text-gray-800">{fmtMoeda(p.valor)}</span>
                                                    {Number(p.valorPago) > 0 && (
                                                        <span className="text-gray-500 w-full text-right">
                                                            ↳ pago {fmtMoeda(p.valorPago)}{p.formaPagamento ? ` · ${p.formaPagamento}` : ''}{p.dataPagamento ? ` · ${fmtData(p.dataPagamento)}` : ''}
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                        <div className="flex justify-between text-xs font-bold pt-1 text-green-900">
                                            <span>Recebido até agora</span>
                                            <span>{fmtMoeda(recebido)} de {fmtMoeda(cr.valorTotal)}</span>
                                        </div>
                                    </>);
                                })()}
                            </div>

                            {/* Entrega — quem entregou, quando e onde (GPS) */}
                            <div data-secao-entrega tabIndex={-1} className="bg-sky-50/50 p-3 rounded border border-sky-100 space-y-1 text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                                <p className="text-[10px] uppercase font-bold text-sky-700 flex items-center gap-1"><Truck className="h-3.5 w-3.5" /> Entrega</p>
                                {(() => {
                                    const p = detalheExtra || selectedPedido;
                                    const st = p.statusEntrega;
                                    const noCaixa = detalheExtra?.entregaCaixa;
                                    if (noCaixa?.foraDoCaixa) return (<>
                                        <p className="text-gray-700">Entregue no quadro Delivery. Sem carga.</p>
                                        <SituacaoNoCaixa entrega={noCaixa} className="text-xs" />
                                    </>);
                                    if (!p.embarque && (!st || st === 'PENDENTE')) return <p className="text-gray-500">Ainda não saiu em carga.</p>;
                                    return (<>
                                        <SituacaoNoCaixa entrega={noCaixa} className="text-xs" />
                                        {noCaixa?.podeDesfazer && (
                                            <button
                                                type="button"
                                                onClick={() => setJanelaCaixa({ tipo: 'desfazer', pedidoId: p.id })}
                                                className="w-full sm:w-auto min-h-[44px] px-5 rounded-full border border-red-600 bg-white hover:bg-red-50 text-red-700 text-sm font-bold inline-flex items-center justify-center gap-1.5"
                                                data-desfazer-entrega
                                            >
                                                <RotateCcw className="h-4 w-4" /> Desfazer entrega
                                            </button>
                                        )}
                                        <div className="flex items-center gap-2 flex-wrap">
                                            {st && st !== 'PENDENTE' && (
                                                <span className={`px-1.5 py-0.5 rounded-full font-bold ${st === 'ENTREGUE' ? 'bg-green-100 text-green-700' : st === 'ENTREGUE_PARCIAL' ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'}`}>
                                                    {st === 'ENTREGUE' ? 'Entregue' : st === 'ENTREGUE_PARCIAL' ? 'Entregue parcial' : 'Devolvido'}
                                                </span>
                                            )}
                                            {/* Lançada depois: a data que vale é a da entrega antiga, não a do lançamento */}
                                            {p.dataEntrega && <span className="font-bold text-gray-800">{noCaixa?.entregaDireta?.origem === 'ACERTO' && noCaixa.entregaDireta.entregueEm ? fmtData(noCaixa.entregaDireta.entregueEm) : fmtDataHora(p.dataEntrega)}</span>}
                                            {!p.dataEntrega && st === 'PENDENTE' && <span className="text-gray-500">Entrega pendente</span>}
                                        </div>
                                        {p.embarque && (
                                            <p className="text-gray-600">
                                                Carga Emb. <b>#{p.embarque.numero}</b>
                                                {p.embarque.responsavel?.nome ? <> · motorista <b>{p.embarque.responsavel.nome}</b></> : null}
                                                {p.embarque.dataSaida ? ` · saiu em ${fmtData(p.embarque.dataSaida)}` : ''}
                                            </p>
                                        )}
                                        {p.gpsEntrega && (
                                            <a href={`https://www.google.com/maps?q=${encodeURIComponent(p.gpsEntrega)}`} target="_blank" rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline">
                                                <MapPin className="h-3 w-3" /> Ver GPS da entrega no mapa
                                            </a>
                                        )}
                                        {p.observacaoEntrega && <p className="text-gray-500 italic">{noCaixa?.entregaDireta ? 'Obs. da entrega' : 'Obs. do motorista'}: “{p.observacaoEntrega}”</p>}
                                        {p.motivoDevolucao && <p className="text-red-600">Motivo da devolução: {p.motivoDevolucao}</p>}
                                    </>);
                                })()}
                            </div>

                            {/* Linha do tempo — componente ÚNICO, igual ao da consulta do Painel de Atendimentos.
                                Financeiro vem do servidor (GET /pedidos/:id/historico); o resto, do detalhe. */}
                            {detalheExtra && (
                                <LinhaDoTempoPedido
                                    pedidoId={selectedPedido.id}
                                    pedido={detalheExtra}
                                    chaveAtualizacao={`${versaoEleg}:${versaoObs}:${versaoEmail}`}
                                    onVerQr={(cobrancaId) => {
                                        const total = (selectedPedido.itens?.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0) || 0) + Number(selectedPedido.valorFrete || 0);
                                        setPixModal({ id: selectedPedido.id, numero: selectedPedido.numero, especial: selectedPedido.especial, clienteNome: selectedPedido.cliente?.NomeFantasia || selectedPedido.cliente?.Nome, valorSugerido: total, cobrancaId });
                                    }}
                                />
                            )}

                            {/* Aviso INTERNO de preço (só a equipe vê; fora de qualquer impressão). O detalhe completo, quando chega, manda. */}
                            <TarjaAvisoPreco aviso={detalheExtra?.avisoPreco ?? selectedPedido.avisoPreco} />
                            {/* Aviso INTERNO de hábito de compra (produto novo / voltou / 1º pedido) */}
                            <TarjaAvisoCompra aviso={detalheExtra?.avisoCompra ?? selectedPedido.avisoCompra} />

                            <div className="bg-gray-50 p-3 rounded-lg border border-gray-100 space-y-2">
                                <p className="text-[10px] uppercase font-bold text-gray-500">Itens</p>
                                {selectedPedido.itens?.map(item => {
                                    const avisoItem = item.avisoPreco ?? detalheExtra?.itens?.find(x => x.id === item.id)?.avisoPreco ?? null;
                                    const avisoCompraItem = item.avisoCompra ?? detalheExtra?.itens?.find(x => x.id === item.id)?.avisoCompra ?? null;
                                    return (
                                    <div key={item.id} className="flex justify-between text-sm py-1 border-b border-gray-200 last:border-0">
                                        <div className="pr-4 min-w-0">
                                            <p className="font-bold text-gray-800">{item.produto?.nome || item.descricao}</p>
                                            <p className="text-[10px] text-gray-500">{Number(item.quantidade)} un x R$ {Number(item.valor).toFixed(2).replace('.', ',')}</p>
                                            {(avisoItem || avisoCompraItem) && (
                                                <div className="mt-0.5 flex flex-wrap gap-1 empty:hidden">
                                                    {avisoCompraItem && <SeloCompraItem aviso={avisoCompraItem} />}
                                                    {avisoItem && <SeloPrecoItem aviso={avisoItem} />}
                                                </div>
                                            )}
                                        </div>
                                        <span className="font-bold whitespace-nowrap">R$ {(Number(item.quantidade) * Number(item.valor)).toFixed(2).replace('.', ',')}</span>
                                    </div>
                                    );
                                })}
                                {Number(selectedPedido.valorFrete) > 0 && (
                                    <div className="flex justify-between text-sm py-1 border-t border-gray-200 mt-1 pt-2">
                                        <span className="font-bold text-gray-700">Frete</span>
                                        <span className="font-bold whitespace-nowrap text-gray-800">R$ {Number(selectedPedido.valorFrete).toFixed(2).replace('.', ',')}</span>
                                    </div>
                                )}
                            </div>

                            {selectedPedido.observacoes && (
                                <div className="bg-yellow-50/50 p-3 rounded border border-yellow-100">
                                    <p className="text-[10px] uppercase font-bold text-yellow-600 mb-1">Observações</p>
                                    <p className="text-sm italic text-gray-700">{selectedPedido.observacoes}</p>
                                </div>
                            )}
                            {/* Informações acrescentadas até a entrega — quem decide se aceita é o servidor.
                                A chave de atualização repergunta quando o pedido muda (entrega, cancelamento…) */}
                            <ObservacoesPedido
                                key={selectedPedido.id}
                                pedidoId={selectedPedido.id}
                                observacoes={selectedPedido.observacoesAdicionais}
                                chaveAtualizacao={`${versaoEleg}:${selectedPedido.statusEntrega}:${selectedPedido.statusEnvio}:${!!selectedPedido.cancelado}`}
                                onMudou={(lista, houveGravacao) => aoMudarObservacoes(selectedPedido.id, lista, houveGravacao)}
                            />
                            {/* Devoluções */}
                            {selectedPedido.devolucoes?.length > 0 && (
                                <div className="bg-red-50 p-3 rounded-lg border border-red-200 space-y-2">
                                    <p className="text-[10px] uppercase font-bold text-red-600">Devoluções</p>
                                    {selectedPedido.devolucoes.map(dev => (
                                        <div key={dev.id} className="text-sm space-y-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-xs font-bold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">DEV#{dev.numero}</span>
                                                <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${dev.tipo === 'CONTA_AZUL' ? 'bg-blue-100 text-blue-700' : 'bg-violet-100 text-violet-700'}`}>
                                                    {dev.tipo === 'CONTA_AZUL' ? 'NORMAL' : 'ESPECIAL'}
                                                </span>
                                                <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-gray-200 text-gray-600">{dev.escopo}</span>
                                                <span className="text-sm font-bold text-red-700">R$ {Number(dev.valorTotal).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                            </div>
                                            {dev.itens?.map((item, i) => (
                                                <div key={i} className="flex justify-between text-xs text-red-800 py-0.5 pl-2">
                                                    <span>{item.produto?.nome || 'Produto'}</span>
                                                    <span>{Number(item.quantidade)} x R$ {Number(item.valorUnitario).toFixed(2).replace('.', ',')} = <b>R$ {(Number(item.quantidade) * Number(item.valorUnitario)).toFixed(2).replace('.', ',')}</b></span>
                                                </div>
                                            ))}
                                            <div className="text-xs text-gray-600">
                                                <span className="font-medium">Motivo:</span> {dev.motivo}
                                            </div>
                                            {dev.tipo === 'CONTA_AZUL' && dev.notaDevolucaoCA && (
                                                <div className="flex items-center gap-2 flex-wrap text-xs">
                                                    <span className="font-medium text-blue-700">Nota: {dev.notaDevolucaoCA}</span>
                                                    {dev.pdfDevolucaoUrl && (
                                                        <a href={`${API_URL}${dev.pdfDevolucaoUrl}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-blue-600 hover:underline font-medium">
                                                            <FileText className="h-3 w-3" /> PDF Nota <ExternalLink className="h-3 w-3" />
                                                        </a>
                                                    )}
                                                    {dev.pdfBoletoUrl && (
                                                        <a href={`${API_URL}${dev.pdfBoletoUrl}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-green-600 hover:underline font-medium">
                                                            <FileText className="h-3 w-3" /> Boleto <ExternalLink className="h-3 w-3" />
                                                        </a>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                        <div className="p-3 sm:p-4 border-t bg-gray-50 flex flex-wrap items-center gap-2">
                            {/* Devolver: quando não dá, o botão fica apagado e o motivo aparece */}
                            {podeDevolver && pedidoNoAlcance(user, selectedPedido) && (() => {
                                const eleg = elegDetalhe?.id === selectedPedido.id ? elegDetalhe : null;
                                const excluido = selectedPedido.statusEnvio === 'EXCLUIDO';
                                const pode = !excluido && eleg?.dados?.pode === true;
                                return (<>
                                    {eleg && !pode && (
                                        <div className="order-1 w-full text-[13px] leading-snug text-amber-900 bg-amber-50 border border-amber-300 rounded-xl px-3 py-2 break-words" data-motivo-devolucao>
                                            {eleg.erro ? (
                                                <>
                                                    {eleg.erro}{' '}
                                                    <button type="button" onClick={() => setVersaoEleg(v => v + 1)} className="underline font-bold min-h-[44px] sm:min-h-0">Tentar de novo</button>
                                                </>
                                            ) : (
                                                <><b>Não dá para devolver agora.</b> {eleg.dados?.motivo || (excluido ? 'Pedido excluído não pode ser devolvido.' : '')}</>
                                            )}
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => abrirDevolucao(selectedPedido)}
                                        disabled={!pode}
                                        className={`order-2 sm:order-4 w-full sm:w-auto min-h-[44px] px-5 py-2 rounded-full text-sm font-bold flex items-center justify-center gap-2 ${pode ? 'bg-white border border-red-600 text-red-700 hover:bg-red-50' : 'bg-gray-200 text-gray-500 cursor-not-allowed'}`}
                                        data-devolver-detalhe
                                    >
                                        {eleg ? <Undo2 className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
                                        {eleg ? 'Devolver pedido' : 'Conferindo...'}
                                    </button>
                                </>);
                            })()}
                            {detalheExtra?.id === selectedPedido.id && detalheExtra.entregaCaixa?.podeLancarNoCaixa && (
                                <button
                                    type="button"
                                    onClick={() => setJanelaCaixa({ tipo: 'lancar', pedidoId: selectedPedido.id })}
                                    className="order-2 sm:order-1 w-full min-h-[44px] px-5 py-2 rounded-full text-sm font-bold bg-primary hover:bg-primaryDark text-white shadow-sm flex items-center justify-center gap-2"
                                    data-lancar-no-caixa
                                >
                                    <Wallet className="h-4 w-4" /> Lançar no caixa
                                </button>
                            )}
                            <div className="order-3 sm:order-2 min-w-0 mr-auto">
                                <p className="text-[10px] uppercase font-bold text-gray-500 leading-none">Total Geral</p>
                                <p className="text-xl sm:text-2xl font-black text-primary whitespace-nowrap">R$ {Number((selectedPedido.itens?.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0) || 0) + Number(selectedPedido.valorFrete || 0)).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>
                            </div>
                            <div className="order-3 flex gap-2">
                                <button
                                    onClick={() => handleEnviarWhatsapp(selectedPedido.id, 'pedido')}
                                    disabled={getWsStatus(selectedPedido.id) === 'enviando'}
                                    className={`p-2 rounded flex items-center gap-1.5 border ${getWsStatus(selectedPedido.id) === 'ok' ? 'border-green-300 bg-green-50 text-green-700' : getWsStatus(selectedPedido.id) === 'erro' ? 'border-red-300 bg-red-50 text-red-700' : 'border-green-300 bg-green-50 text-green-700 hover:bg-green-100'}`}
                                    title={getWsTitle(selectedPedido.id, selectedPedido)}
                                >
                                    {getWsStatus(selectedPedido.id) === 'enviando' ? <Loader2 className="h-5 w-5 animate-spin" /> : getWsStatus(selectedPedido.id) === 'ok' ? <CheckCircle className="h-5 w-5" /> : getWsStatus(selectedPedido.id) === 'erro' ? <XCircle className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
                                </button>
                                {podeEtiquetaPedido && (
                                    <button
                                        type="button"
                                        onClick={() => setEtiquetaPedido(selectedPedido)}
                                        className="p-2 min-h-[44px] min-w-[44px] rounded flex items-center justify-center gap-1.5 border border-gray-300 text-gray-700 hover:bg-gray-50"
                                        title="Etiqueta (100 × 120)"
                                        aria-label="Etiqueta (100 × 120)"
                                        data-etiqueta-pedido
                                    >
                                        <Tag className="h-5 w-5" />
                                        <span className="hidden sm:inline text-sm font-bold">Etiqueta</span>
                                    </button>
                                )}
                                <button onClick={() => setSelectedPedido(null)} className="px-6 py-2 bg-gray-900 text-white rounded font-bold text-sm">Fechar</button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {janelaCaixa?.tipo === 'lancar' && (
                <JanelaRecebimento
                    key={janelaCaixa.pedidoId}
                    pedidoId={janelaCaixa.pedidoId}
                    modo="ACERTO"
                    onFechar={() => setJanelaCaixa(null)}
                    onConcluido={() => { atualizarEntregaCaixa(); setJanelaCaixa(null); }}
                    onPedidoMudou={atualizarEntregaCaixa}
                />
            )}
            {janelaCaixa?.tipo === 'desfazer' && (
                <JanelaDesfazerEntrega
                    key={janelaCaixa.pedidoId}
                    pedidoId={janelaCaixa.pedidoId}
                    onFechar={() => setJanelaCaixa(null)}
                    onDesfeito={() => { atualizarEntregaCaixa(); setJanelaCaixa(null); }}
                    onPedidoMudou={atualizarEntregaCaixa}
                />
            )}

            {/* Devolução aberta pelo botão "Devolver" (cartão ou detalhe) */}
            {devolvendo && (
                <ModalDevolucao
                    peloPedido
                    entrega={devolvendo}
                    onClose={() => { setDevolvendo(null); setVersaoEleg(v => v + 1); }}
                    onSalvo={aoDevolver}
                />
            )}

            {/* Enviar nota por e-mail (acima do modal de detalhes) */}
            {emailNota && (
                <EnviarNotaEmailModal
                    key={emailNota.notaId}
                    notaId={emailNota.notaId}
                    numeroNota={emailNota.numero}
                    subtitulo={emailNota.subtitulo}
                    onFechar={() => setEmailNota(null)}
                    onEnviado={() => { setEmailNota(null); setVersaoEmail(v => v + 1); }}
                />
            )}

            {/* Modal de boletos Asaas do pedido */}
            {boletosModal && (
                <BoletosAsaasModal
                    conta={boletosModal}
                    onClose={() => setBoletosModal(null)}
                    onAtualizado={() => setPedidos(prev => prev.map(p => p.id === boletosModal.pedidoId ? { ...p, asaasBoleto: p.asaasBoleto || 'PENDENTE' } : p))}
                />
            )}

            {/* Modal de PIX (à vista / especial) */}
            {pixModal && (
                <PixAvulsoModal
                    pedido={pixModal}
                    cobrancaId={pixModal.cobrancaId || null}
                    onClose={() => setPixModal(null)}
                />
            )}

            {/* Reverter bonificação que JÁ TEM NF-e autorizada — ação de risco.
                Modal do app (não window.confirm) para funcionar no iPad/iPhone. */}
            {avisoNotaReversao && (
                <div
                    className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3"
                    onClick={() => { if (revertendo !== avisoNotaReversao.pedidoId) setAvisoNotaReversao(null); }}
                >
                    <div
                        className="bg-white w-full sm:max-w-md rounded-2xl shadow-xl overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-start gap-3 px-5 pt-5 pb-3">
                            <div className="bg-red-100 p-2 rounded-lg shrink-0">
                                <AlertCircle className="h-5 w-5 text-red-600" />
                            </div>
                            <div className="min-w-0">
                                <h2 className="text-base font-bold text-gray-900 leading-tight">
                                    Esta bonificação tem NF-e autorizada
                                </h2>
                                {avisoNotaReversao.numero != null && (
                                    <p className="text-xs text-gray-500 mt-0.5">BN#{avisoNotaReversao.numero}</p>
                                )}
                            </div>
                        </div>
                        <div className="px-5 pb-4 space-y-2.5">
                            <p className="text-sm text-gray-700">
                                A NF-e {avisoNotaReversao.numeroNota != null
                                    ? <b>nº {avisoNotaReversao.numeroNota}</b>
                                    : 'desta bonificação'} já foi <b>autorizada na SEFAZ</b>.
                            </p>
                            <div className="bg-red-50 border border-red-100 rounded-lg px-3 py-2.5">
                                <p className="text-sm text-red-700 font-semibold">
                                    Reverter NÃO cancela a nota — ela continua valendo.
                                </p>
                            </div>
                            <p className="text-sm text-gray-600">
                                Só continue depois de <b>avisar a contabilidade</b>. A reversão fica registrada com o número da nota.
                            </p>
                        </div>
                        <div className="px-5 py-4 border-t border-gray-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2">
                            <button
                                onClick={() => setAvisoNotaReversao(null)}
                                disabled={revertendo === avisoNotaReversao.pedidoId}
                                className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-semibold text-sm disabled:opacity-50"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={() => executarReversaoBonificacao(avisoNotaReversao.pedidoId, true)}
                                disabled={revertendo === avisoNotaReversao.pedidoId}
                                className="flex-1 min-h-[44px] px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
                            >
                                {revertendo === avisoNotaReversao.pedidoId && <Loader2 className="h-4 w-4 animate-spin" />}
                                Reverter mesmo assim
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Ficha rápida do cliente (reuso do componente da aba Rota) */}
            {clientePopup && (
                <ClientePopup cliente={clientePopup} onClose={() => setClientePopup(null)} />
            )}

            {/* Modal de impressão em lote */}
            {etiquetaAmostra && (
                <EtiquetaPedidoModal
                    amostra={etiquetaAmostra}
                    onClose={() => setEtiquetaAmostra(null)}
                    onStatus={(novo) => {
                        setAmostras(prev => prev.map(a => a.id === etiquetaAmostra.id ? { ...a, status: novo } : a));
                        carregarResumoAmostras();
                    }}
                />
            )}
            <ModalCadastroACorrigir dados={cadastroBloqueio} onFechar={() => setCadastroBloqueio(null)} textoExtra="A nota só pode ser emitida depois que o nome do cliente for corrigido." />
            {cancelandoAmostra && (
                <ModalCancelarAmostra
                    amostra={cancelandoAmostra}
                    onClose={() => setCancelandoAmostra(null)}
                    onCancelada={handleAmostraCancelada}
                />
            )}
            {etiquetaPedido && (
                <EtiquetaPedidoModal
                    pedido={etiquetaPedido}
                    onClose={() => setEtiquetaPedido(null)}
                />
            )}
            {modalLocal}
            <ModalEnderecoEntrega
                aberto={!!editandoEndereco}
                onFechar={() => setEditandoEndereco(null)}
                modo="pedido"
                pedidoId={editandoEndereco?.pedidoId}
                subtitulo={editandoEndereco?.rotulo || ''}
                onSalvo={aoSalvarEnderecoEntrega}
            />
            {loteModal && (
                <ImprimirLoteModal
                    pedidoIds={loteModal.pedidoIds || []}
                    pulados={loteModal.pulados || []}
                    amostraIds={loteModal.amostraIds || []}
                    onClose={() => setLoteModal(null)}
                />
            )}
        </div>

        </>
    );
};

export default ListaPedidos;
