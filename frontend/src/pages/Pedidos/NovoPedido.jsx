import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
    ArrowLeft, Save, User, ChevronDown, ChevronUp, Calendar,
    FileText, AlertCircle, X, CheckCircle, Minus, Plus, Clock,
    ShoppingBag, Search, Trash2, Package, Tag, Phone, Mic, MicOff, MapPin, MessageCircle, Loader2
} from 'lucide-react';
import toast from 'react-hot-toast';
import clienteService from '../../services/clienteService';
import produtoService from '../../services/produtoService';
import tabelaPrecoService from '../../services/tabelaPrecoService';
import pedidoService from '../../services/pedidoService';
import repetirPedidoService from '../../services/repetirPedidoService';
import configService from '../../services/configService';
import promocaoService from '../../services/promocaoService';
import vendedorService from '../../services/vendedorService';
import { API_URL } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import ClientePopup from '../Rota/ClientePopup';
import AlertaGpsFaltante from '../../components/AlertaGpsFaltante';
import ModalErroEstoque from '../../components/ModalErroEstoque';
import ModalPontoGps from '../../components/ModalPontoGps';
import ModalWhatsappCliente from '../../components/ModalWhatsappCliente';
import AvisoWhatsappFaltante from '../../components/AvisoWhatsappFaltante';
import ModalCadastroACorrigir from '../../components/ModalCadastroACorrigir';
import { erroCadastroACorrigir } from '../../utils/cadastroACorrigir';
import whatsappClientesService, { numeroWhatsappValido } from '../../services/whatsappClientesService';
import { somAviso } from '../../utils/sons';
import { rotuloFormaAConfirmar } from '../../components/SeloInadimplencia';
import { normalizarDoc } from '../../utils/documento'; // busca por CPF/CNPJ (inclui alfanumérico)
import { nomeVenda } from '../../utils/nomeCliente'; // fantasia em cima, razão embaixo (venda)
import { chaveBusca } from '../../utils/cidade'; // busca sem acento/caixa ("pao" acha "Pão")
import { fmtNumero } from '../../utils/numeroPedido';
import { temTecladoFisico } from '../../utils/dispositivo';
import CampoHorarioEntrega, { horaValida } from '../../components/CampoHorarioEntrega';
import CamposEnderecoEntrega, { validarLinkLocalizacao } from '../../components/CamposEnderecoEntrega'; // endereço de entrega + link (abaixo do horário)
import CampoNumero from '../../components/CampoNumero'; // só devolve foco à busca em dispositivo com mouse/teclado (toque abre teclado virtual e rola a tela)
import localEntregaService, { operacaoLigada, lojaVale, mensagemErroLocal, fimDeFrase } from '../../services/localEntregaService'; // "Entregar em" (outra loja do cliente)
import SeletorLocalEntrega from '../../components/LocalEntrega/SeletorLocalEntrega';
import { ESCOLHA_VAZIA, escolhaDoServidor, enderecoDoKit, mesmaEscolha, corpoDaEscolha, cadastroDoCliente, problemaDaEscolha } from '../../components/LocalEntrega/lojaUtils';

const DIA_SEMANA_MAP = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];

// Unidades de medida que aceitam fração em pedido ESPECIAL (interno; lista matéria-prima sem categoria comercial)
const UNIDADES_FRACIONAVEIS_ESPECIAL = ['KG', 'KILOGRAMA', 'QUILOGRAMA', 'G', 'GR', 'GRAMA', 'GRAMAS', 'L', 'LT', 'LITRO', 'LITROS', 'ML', 'MILILITRO', 'MILILITROS'];
// Categorias de ESTOQUE (texto em produto.categoria) que aceitam fração no pedido especial, já normalizadas.
// Necessário porque a unidade cadastrada veio bagunçada do Conta Azul (ex.: "BISTECA SUINA KG" está como "CX").
const CATEGORIAS_ESTOQUE_FRACIONAVEIS_ESPECIAL = ['MATERIA-PRIMA', 'MATERIAL DE USO E CONSUMO'];
const normalizarTexto = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
// Fração: pela categoria comercial; no pedido especial, também pela categoria de estoque ou pela unidade de medida
const produtoPermiteFracao = (produto, ehEspecial) => {
    if (produto?.categoriaProduto?.permiteFracao) return true;
    if (!ehEspecial) return false;
    if (CATEGORIAS_ESTOQUE_FRACIONAVEIS_ESPECIAL.includes(normalizarTexto(produto?.categoria))) return true;
    const un = String(produto?.unidade || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
    return UNIDADES_FRACIONAVEIS_ESPECIAL.includes(un);
};

// Envio pendente: criação de pedido que ficou sem resposta. Fica no aparelho por 10 minutos (a mesma
// janela do servidor) para a nova tentativa, mesmo depois de recarregar a tela, mandar as duplicatasVistas
// da 1ª vez. Assim, confirmar o aviso "Pedido duplicado" não transforma o próprio envio num 2º pedido.
// Armazenamento indisponível ou corrompido nunca pode impedir o envio.
const CHAVE_ENVIO_PENDENTE = '@CAHardt:NovoPedido_EnvioPendente';
const VALIDADE_ENVIO_PENDENTE_MS = 10 * 60 * 1000;
const lerEnviosPendentes = () => {
    try {
        const lista = JSON.parse(localStorage.getItem(CHAVE_ENVIO_PENDENTE));
        if (!Array.isArray(lista)) return [];
        return lista.filter(p => p && Array.isArray(p.duplicatasVistas)
            && Math.abs(Date.now() - p.quando) <= VALIDADE_ENVIO_PENDENTE_MS);
    } catch { return []; }
};
const gravarEnviosPendentes = (lista) => {
    try { localStorage.setItem(CHAVE_ENVIO_PENDENTE, JSON.stringify(lista)); } catch { /* segue sem a memória */ }
};
// Sem statusEnvio é Salvar (o que o servidor assume)
const mesmoEnvio = (p, clienteId, dataEntrega, statusEnvio) =>
    p.clienteId === clienteId && p.dataEntrega === dataEntrega && p.statusEnvio === (statusEnvio || 'ABERTO');

// Componente de input de quantidade que suporta frações (0,200 / 0.5 etc)
const QuantidadeInput = ({ value, permiteFracao, onChange, onEnterFoco }) => {
    const [text, setText] = useState(String(value));
    const [editing, setEditing] = useState(false);

    // Sync externo → interno quando NÃO está editando
    useEffect(() => {
        if (!editing) setText(String(value));
    }, [value, editing]);

    const commit = (raw) => {
        // aceita tanto vírgula quanto ponto
        const normalized = raw.replace(',', '.');
        const num = parseFloat(normalized);
        if (!isNaN(num) && num > 0) {
            onChange(permiteFracao ? Math.round(num * 1000) / 1000 : Math.round(num));
        } else if (raw === '' || num === 0) {
            onChange(0);
        }
        setEditing(false);
    };

    if (permiteFracao) {
        return (
            <input
                type="text"
                inputMode="decimal"
                className="w-14 text-center border border-gray-300 rounded bg-white text-gray-900 text-sm font-bold py-0.5"
                value={editing ? text : String(value)}
                onFocus={e => { setEditing(true); setText(String(value)); e.target.select(); }}
                onChange={e => {
                    // permite dígitos, vírgula e ponto durante digitação
                    const v = e.target.value.replace(/[^0-9.,]/g, '');
                    setText(v);
                }}
                onBlur={e => commit(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.target.blur(); onEnterFoco && onEnterFoco(); } }}
            />
        );
    }

    // Inteiro: input numérico simples
    return (
        <CampoNumero
 min="1"
            className="w-12 text-center border border-gray-300 rounded bg-white text-gray-900 text-sm font-bold py-0.5"
            value={value}
            onFocus={e => e.target.select()}
            onChange={e => {
                const v = Number(e.target.value);
                if (v >= 0) onChange(v);
            }}
            onKeyDown={e => { if (e.key === 'Enter') { e.target.blur(); onEnterFoco && onEnterFoco(); } }}
        />
    );
};

const calcularProximaData = (diasAbertosStr) => {
    if (!diasAbertosStr) return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

    const hojeApp = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const baseDate = new Date(hojeApp + 'T12:00:00Z');
    const diasPermitidos = diasAbertosStr.split(',').map(s => s.trim().toUpperCase());

    for (let i = 0; i <= 7; i++) {
        const d = new Date(baseDate.getTime());
        d.setUTCDate(baseDate.getUTCDate() + i);
        const dayOfWeekStr = DIA_SEMANA_MAP[d.getUTCDay()];

        if (diasPermitidos.includes(dayOfWeekStr)) {
            return d.toISOString().split('T')[0];
        }
    }
    return hojeApp;
};

const TIPOS_ATENDIMENTO = [
    { value: 'VISITA', label: 'Visita Presencial' },
    { value: 'LIGACAO', label: 'Ligação' },
    { value: 'WHATSAPP', label: 'WhatsApp' },
    { value: 'OUTROS', label: 'Outros' }
];

// Formata data para exibição dd/mm
const fmtData = (d) => {
    if (!d) return '-';
    const dt = new Date(d);
    return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
};

// Remove do INÍCIO da observação o marcador "ENCAIXE DE ENTREGA" (todas as ocorrências,
// qualquer caixa). Não mexe em "encaixe de entrega" no meio do texto do vendedor.
const semPrefixoEncaixe = (txt) => {
    let t = String(txt == null ? '' : txt).trim();
    const P = 'ENCAIXE DE ENTREGA';
    while (t.toUpperCase().startsWith(P)) t = t.slice(P.length).trim();
    return t;
};

const NovoPedido = () => {
    const navigate = useNavigate();
    const { id: editId } = useParams();
    const [searchParams] = useSearchParams();
    const { user } = useAuth();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    // Ref espelhando `saving`: o estado do React só atualiza no próximo render, e um clique duplo
    // muito rápido (ou o segundo toque no mobile) pode disparar handleSalvar de novo ANTES desse
    // re-render acontecer — criando pedido em dobro. O ref é síncrono e evita a corrida.
    const savingRef = useRef(false);
    // Aviso de criação sem confirmação. Fica no fluxo da página (não é toast: cobria o Salvar)
    const [avisoSemConfirmacao, setAvisoSemConfirmacao] = useState('');
    // Falso depois que a pessoa sai da tela durante um envio: aí a faixa não aparece, o aviso vira toast
    const telaMontadaRef = useRef(true);
    useEffect(() => {
        telaMontadaRef.current = true;
        return () => { telaMontadaRef.current = false; };
    }, []);
    const [especial, setEspecial] = useState(false);
    const [bonificacao, setBonificacao] = useState(false);
    // Bonificação COM ou SEM nota fiscal — resposta obrigatória de quem cria o pedido.
    // null = ainda não respondeu (trava o botão de fechar) | true = com nota | false = sem nota.
    const [nfBonificacao, setNfBonificacao] = useState(null);
    const [tipoPedido, setTipoPedido] = useState(null); // 'PEDIDO' | 'ESPECIAL' | 'BONIFICACAO' | null
    const [showClientePopup, setShowClientePopup] = useState(false);

    // Speech recognition para observações
    const [isListening, setIsListening] = useState(false);
    const recognitionRef = useRef(null);
    const originalTextRef = useRef('');

    // Core Data
    const [clientes, setClientes] = useState([]);
    const [produtos, setProdutos] = useState([]);
    // true enquanto o catálogo de produtos está sendo (re)carregado (troca de tipo/condição de
    // pedido). Usado para não deixar "Repetir último pedido" marcar tudo como indisponível
    // durante a janela em que `produtos` está vazio/desatualizado (condição de corrida real —
    // achado do revisor: Especial faz setProdutos([]) e o catálogo novo só chega depois, async).
    const [carregandoProdutos, setCarregandoProdutos] = useState(false);
    // Espelha `carregandoProdutos` de forma SÍNCRONA (ref, não state). O efeito que aplica o
    // "Repetir último pedido" pendente (~linha 970) roda no MESMO flush do efeito que troca a
    // condição de pagamento e dispara o recarregamento do catálogo — nesse instante o `setState`
    // de carregandoProdutos ainda não repintou, então ler o state aqui veria sempre o valor velho
    // (false) e aplicaria o carrinho antes do catálogo novo chegar. A ref é atualizada no mesmo
    // instante síncrono do setCarregandoProdutos, então reflete a realidade mesmo dentro do
    // mesmo flush de efeitos.
    const carregandoProdutosRef = useRef(false);
    // Guarda o clienteId da busca de "último pedido" mais recente em voo — troca rápida de
    // cliente não deixa a resposta de uma busca velha sobrescrever `ultimoPedido` com o pedido do
    // cliente errado (achado do revisor).
    const ultimoPedidoReqRef = useRef(null);
    const sugestaoTipoReqRef = useRef(null); // cliente da última sugestão de tipo pedida (descarta resposta em voo)
    const sugestaoTipoAplicadaRef = useRef(null); // cliente p/ o qual já avaliamos a sugestão (evita repetir toast)
    const tipoPedidoAtualRef = useRef(null); // espelho de tipoPedido (efeito do cliente não depende dele)
    tipoPedidoAtualRef.current = tipoPedido;
    const clienteDoRascunhoRef = useRef(null); // cliente restaurado DO rascunho (não recebe sugestão automática)
    const tipoAutoDoClienteRef = useRef(null); // cliente cuja sugestão marcou o tipo sozinha (clique manual zera)
    const [todasCondicoes, setTodasCondicoes] = useState([]);
    const [vendedores, setVendedores] = useState([]);

    // Form State
    const [clienteId, setClienteId] = useState('');
    const [vendedorId, setVendedorId] = useState(null);
    const [condicaoPagamentoId, setCondicaoPagamentoId] = useState('');
    const [dataEntrega, setDataEntrega] = useState('');
    const [horaEntrega, setHoraEntrega] = useState(''); // 'HH:MM' opcional
    // Endereço de entrega digitado + link da localização (opcionais; só a equipe vê — o motorista usa o cadastro)
    const [enderecoEntrega, setEnderecoEntrega] = useState('');
    const [linkLocalizacao, setLinkLocalizacao] = useState('');
    const enderecoOriginalRef = useRef({ texto: '', link: '' }); // edição: só regrava se mudou
    const clienteOriginalRef = useRef(null); // edição: cliente gravado no pedido (trocar de cliente apaga o endereço no servidor)
    // ── Local de entrega: só existe quando o cliente tem OUTRA LOJA e o recurso está ligado (senão a tela é a de sempre) ──
    const [localCfg, setLocalCfg] = useState(null);                 // flags (editor/exibir/operacao/mapa)
    // Flags para decidir "Carregando…"/espera do Salvar ENQUANTO a resposta não chega: último estado salvo no aparelho
    // (recurso desligado = tela idêntica à de antes desde o 1º quadro; 1º uso sem nada salvo = desligado)
    const [cfgInicial] = useState(() => localEntregaService.cfgProvisoria());
    const cfgParaEspera = localCfg || cfgInicial;
    const [lojaCli, setLojaCli] = useState(null);                   // outra loja do cliente escolhido
    const [lojaStatus, setLojaStatus] = useState('idle');           // 'idle' | 'carregando' | 'ok' | 'falhou'
    const [localEscolha, setLocalEscolha] = useState(ESCOLHA_VAZIA); // { modo, texto, cidade, link } — NADA marcado de fábrica
    const [localSalvo, setLocalSalvo] = useState(null);             // edição: { escolha, podeEditar, motivo, falta, falhou }
    const [localTentou, setLocalTentou] = useState(false);          // tentou salvar sem escolher → destaca em vermelho
    const prevClienteLocalRef = useRef('');
    const localBlocoRef = useRef(null);
    // Salvar antes da outra loja carregar: espera a resposta (teto de 8 s) e só então valida — nunca grava "sem escolha" por pressa
    const lojaPromessaRef = useRef(null);        // promessa da carga da loja do cliente atual
    const lojaStatusRef = useRef('idle');        // espelho síncrono de lojaStatus
    const esperandoLocalRef = useRef(false);     // já tem um "salvar" esperando a loja
    const bypassLojaRef = useRef(false);         // estourou o teto: o próximo salvar segue como antes
    const handleSalvarRef = useRef(null);        // sempre a versão mais nova de handleSalvar (a espera termina fora do render)
    const esperaGeracaoRef = useRef(0);          // identifica a espera em curso (sair da tela / trocar de cliente a invalida)
    const esperaTimerRef = useRef(0);            // teto de 8 s
    const assentaTimerRef = useRef(0);           // pausa de 80 ms antes de refazer o salvar
    const clienteIdAtualRef = useRef('');        // cliente da tela agora (espelho síncrono)
    const blocoVistoRef = useRef(false);
    const [localPreenchidoAntes, setLocalPreenchidoAntes] = useState(false); // endereço digitado ANTES do bloco aparecer foi para "Outro endereço" (sem marcar)
    const [valorFrete, setValorFrete] = useState('');
    const [dataSugerida, setDataSugerida] = useState('');
    const [isEncaixe, setIsEncaixe] = useState(false);
    const [observacoes, setObservacoes] = useState('');
    const [canalOrigem, setCanalOrigem] = useState('');

    // itens: Map produtoId → { quantidade, valorUnitario, valorBase, flexUnitario }
    const [itensMap, setItensMap] = useState(new Map());

    // Client/Product Search State
    const [clienteSearchText, setClienteSearchText] = useState('');
    const [showClienteModal, setShowClienteModal] = useState(false);
    const [mostrarCondicoesDropdown, setMostrarCondicoesDropdown] = useState(false);
    const [mostrarFormulario, setMostrarFormulario] = useState(true);
    const [produtoSearch, setProdutoSearch] = useState('');
    const [obsAberta, setObsAberta] = useState(false);
    const [expandidosProduto, setExpandidosProduto] = useState(new Set());

    // Histórico de compras do cliente por produto
    const [historicoMap, setHistoricoMap] = useState(new Map()); // produtoId → { ultimoPreco, ultimaCompra, compras[] }
    // Último pedido "de verdade" do cliente (pedido inteiro), para o botão "Repetir último pedido"
    const [ultimoPedido, setUltimoPedido] = useState(null);

    // Promoções ativas por produto (produtoId → promoção)
    const [promocoesMap, setPromocoesMap] = useState(new Map());

    // Computed/Derived
    const [condicoesPermitidas, setCondicoesPermitidas] = useState([]);
    const [clienteSelecionado, setClienteSelecionado] = useState(null);
    const [alertaGpsDismissed, setAlertaGpsDismissed] = useState(false);
    const [inadimplenciaCliente, setInadimplenciaCliente] = useState(null); // null | { inadimplente, totalVencido, parcelasVencidas }
    const [vendedorSelecionado, setVendedorSelecionado] = useState(null);
    const [condicaoSelecionada, setCondicaoSelecionada] = useState(null);
    const [flexTotal, setFlexTotal] = useState(0);

    // Detecção de pedido duplicado
    const [pedidosDuplicados, setPedidosDuplicados] = useState([]);
    const [showModalDuplicata, setShowModalDuplicata] = useState(false);
    const [duplicataConfirmada, setDuplicataConfirmada] = useState(false);
    const duplicataConfirmadaRef = useRef(false);
    const [duplicataAceitouResponsabilidade, setDuplicataAceitouResponsabilidade] = useState(false);
    const [pendingSalvarStatus, setPendingSalvarStatus] = useState(null);
    const [showConfirmacaoPedido, setShowConfirmacaoPedido] = useState(false);
    // Bloqueio de venda sem estoque (por usuário): popup de erro + avisos por item
    const [erroEstoqueMsg, setErroEstoqueMsg] = useState(null);
    const [gpsBloqueio, setGpsBloqueio] = useState(null);       // { clienteUuid, mensagem, statusEnvio }
    const [gpsMapaAberto, setGpsMapaAberto] = useState(false);  // mapa "Definir ponto agora"
    // Bloqueio de envio por cliente sem WhatsApp (decidido pelo servidor)
    const [whatsappBloqueio, setWhatsappBloqueio] = useState(null);   // { clienteUuid, clienteNome, mensagem, statusEnvio }
    const [whatsappModalAberto, setWhatsappModalAberto] = useState(false);
    const [avisoWhatsappDismissed, setAvisoWhatsappDismissed] = useState(false);
    const [cadastroBloqueio, setCadastroBloqueio] = useState(null);   // corpo do 403 CADASTRO_A_CORRIGIR (popup)
    // Interruptor do módulo (GET /whatsapp-clientes/config), lido UMA vez ao abrir a
    // tela. Enquanto estiver desligado, a tarja âmbar não aparece para ninguém.
    const [exigeWhatsapp, setExigeWhatsapp] = useState(false);
    const qtdOriginalRef = useRef(new Map());   // edição: qtd já reservada pelo próprio pedido
    const dataEntregaOriginalRef = useRef(null); // edição: manter a data antiga é permitido
    const avisadosEstoqueRef = useRef(new Set()); // produtos já avisados (evita toast repetido)

    const carregouDraftRef = useRef(false);
    const isRestoringDraftRef = useRef(false);
    const searchInputRef = useRef(null);
    const categoriasNormalRef = useRef([]);

    // Pré-selecionar cliente quando vindo da tela Rota (?clienteId=...)
    const clienteIdFromUrl = searchParams.get('clienteId');

    useEffect(() => { carregarDadosBase(); }, []);

    // Interruptor do WhatsApp obrigatório. Falha em silêncio de propósito: sem a
    // config, nenhuma tarja aparece — nunca uma tela de erro por causa de um aviso.
    useEffect(() => {
        let vivo = true;
        whatsappClientesService.config()
            .then(cfg => { if (vivo) setExigeWhatsapp(cfg?.ativo === true); })
            .catch(() => { });
        return () => { vivo = false; };
    }, []);

    // Categorias Comerciais permitidas ao vendedor (vazio/ausente = todas).
    // Aplicado a Pedido Normal, Especial, Bonificação e Catálogo — NÃO afeta Devolução.
    const categoriasComerciaisPermitidas = (() => {
        const arr = user?.permissoes?.categoriasComerciais;
        return Array.isArray(arr) && arr.length > 0 ? arr : null;
    })();

    const recarregarProdutos = async (cats) => {
        setCarregandoProdutos(true);
        carregandoProdutosRef.current = true;
        try {
            const paramsProd = { limit: 1000, ativo: true };
            if (Array.isArray(cats) && cats.length > 0) paramsProd.categorias = cats.join(',');
            if (categoriasComerciaisPermitidas) paramsProd.categoriaProdutoIds = categoriasComerciaisPermitidas.join(',');
            const produtosData = await produtoService.listar(paramsProd);
            const listaProdutos = produtosData.data || produtosData || [];
            setProdutos(listaProdutos);
        } finally {
            setCarregandoProdutos(false);
            carregandoProdutosRef.current = false;
        }
    };

    const carregarDadosBase = async () => {
        try {
            let cats = [];
            try { cats = await configService.get('categorias_vendas'); } catch (e) { }
            categoriasNormalRef.current = Array.isArray(cats) ? cats : [];

            const paramsProd = { limit: 1000, ativo: true };
            if (Array.isArray(cats) && cats.length > 0) paramsProd.categorias = cats.join(',');
            if (categoriasComerciaisPermitidas) paramsProd.categoriaProdutoIds = categoriasComerciaisPermitidas.join(',');

            const [clientesData, produtosData, condicoesData, vendedoresData] = await Promise.all([
                clienteService.listar({ limit: 2000 }),
                produtoService.listar(paramsProd),
                tabelaPrecoService.listar(true),
                vendedorService.listar()
            ]);

            const clientesList = clientesData.data?.filter(c => c.Ativo) || clientesData?.filter(c => c.Ativo) || [];
            setClientes(clientesList);

            const listaProdutos = produtosData.data || produtosData || [];
            setProdutos(listaProdutos);
            setTodasCondicoes(condicoesData);
            setVendedores(vendedoresData || []);

            // Carregar TODAS as promoções ativas em 1 única chamada (evita N requests por produto)
            try {
                const mapaPromos = await promocaoService.buscarAtivasLote();
                // mapaPromos = { produtoId: promocao, ... }
                const promoMap = new Map(Object.entries(mapaPromos));
                setPromocoesMap(promoMap);
            } catch (e) {
                // Falha silenciosa — promoções são opcionais, não devem travar o pedido
                console.warn('Não foi possível carregar promoções:', e.message);
            }

            if (editId) {
                try {
                    const pd = await pedidoService.detalhar(editId);
                    if (pd) {
                        // Restaurar flag especial/bonificacao — produtos serão carregados quando a condição for selecionada (via useEffect)
                        if (pd.especial) {
                            setEspecial(true);
                            setTipoPedido('ESPECIAL');
                        } else if (pd.bonificacao) {
                            setBonificacao(true);
                            setTipoPedido('BONIFICACAO');
                            // Bonificação antiga (antes desta função) não tem o campo: vale "sem nota"
                            setNfBonificacao(pd.nfBonificacao === true);
                        } else {
                            setTipoPedido('PEDIDO');
                        }

                        setClienteId(pd.clienteId);
                        clienteOriginalRef.current = pd.clienteId;
                        setObservacoes(semPrefixoEncaixe(pd.observacoes));
                        if (pd.dataVenda) {
                            setDataEntrega(pd.dataVenda.split('T')[0]);
                            dataEntregaOriginalRef.current = pd.dataVenda.split('T')[0];
                        }
                        if (pd.horaEntrega) setHoraEntrega(pd.horaEntrega);
                        // Endereço digitado: vem do pedido comum (enderecoEntregaPedido) ou do Kit Festa (kitFestaPedido)
                        {
                            const ed = pd.enderecoEntregaPedido;
                            const kf = pd.kitFestaPedido;
                            const tx = String((ed ? ed.texto : kf?.enderecoEntrega) || '');
                            const lk = String((ed ? ed.link : kf?.linkLocalizacao) || '');
                            setEnderecoEntrega(tx); setLinkLocalizacao(lk);
                            enderecoOriginalRef.current = { texto: tx.trim(), link: lk.trim() };
                        }
                        if (pd.valorFrete != null) setValorFrete(String(pd.valorFrete));
                        if (pd.canalOrigem) setCanalOrigem(pd.canalOrigem);
                        // Reencontrar a condição pelo NOME gravado (tipo+opção não são únicos:
                        // um pedido do site "Site" abria como "À vista - Funcionário", ambos DINHEIRO/1x)
                        const cond = condicoesData.find(c => c.nomeCondicao === pd.nomeCondicaoPagamento)
                            || condicoesData.find(c => c.tipoPagamento === pd.tipoPagamento && c.opcaoCondicao === pd.opcaoCondicaoPagamento);
                        if (cond) setTimeout(() => setCondicaoPagamentoId(cond.idCondicao), 500);

                        if (pd.itens && pd.itens.length > 0) {
                            const map = new Map();
                            const orig = new Map();
                            pd.itens.forEach(i => {
                                map.set(i.produtoId, {
                                    quantidade: i.quantidade,
                                    veioDeHistorico: true,
                                    valorUnitario: Number(i.valor),
                                    valorBase: Number(i.valorBase),
                                    flexUnitario: Number((Number(i.valor) - Number(i.valorBase)).toFixed(2))
                                });
                                orig.set(i.produtoId, (orig.get(i.produtoId) || 0) + Number(i.quantidade));
                            });
                            setItensMap(map);
                            // Qtd já reservada por este pedido: volta ao "disponível" na conta do aviso de estoque
                            qtdOriginalRef.current = orig;
                        }
                        carregouDraftRef.current = true;
                    }
                } catch (e) {
                    toast.error("Erro ao carregar o rascunho de pedido.", { duration: 6000, style: { maxWidth: "600px" } });
                    navigate('/pedidos');
                }
            } else {
                // Tenta carregar auto-save local (novo pedido)
                try {
                    const draft = localStorage.getItem('@CAHardt:NovoPedido_Draft');
                    if (draft) {
                        const pd = JSON.parse(draft);

                        // Se veio um clienteId pela URL, só restaura os itens se for o mesmo cliente do draft
                        // Caso contrário, começa limpo (apenas aplica o cliente da URL)
                        const clienteAlvo = clienteIdFromUrl || pd.clienteId;
                        const mesmoCLiente = !clienteIdFromUrl || (clienteIdFromUrl === pd.clienteId);

                        if (clienteAlvo) setTimeout(() => setClienteId(clienteAlvo), 100);
                        clienteDoRascunhoRef.current = (clienteAlvo && mesmoCLiente) ? clienteAlvo : null;
                        if (pd.clienteSearchText && mesmoCLiente) setClienteSearchText(pd.clienteSearchText);
                        // Rascunho antigo pode ter data já passada — nesse caso o vendedor escolhe de novo
                        const hojeLocal = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
                        const dataDescartada = !!pd.dataEntrega && pd.dataEntrega < hojeLocal;
                        if (pd.dataEntrega && !dataDescartada) setDataEntrega(pd.dataEntrega);
                        if (pd.isEncaixe !== undefined) setIsEncaixe(pd.isEncaixe);
                        if (pd.observacoes && mesmoCLiente) setObservacoes(semPrefixoEncaixe(pd.observacoes));
                        // Horário e frete também voltam: sem eles o reenvio sairia diferente e gravaria em dobro
                        // (o horário era daquela data: se ela foi descartada, ele não volta)
                        if (pd.horaEntrega && mesmoCLiente && !dataDescartada) setHoraEntrega(pd.horaEntrega);
                        if (pd.enderecoEntrega && mesmoCLiente) setEnderecoEntrega(String(pd.enderecoEntrega));
                        if (pd.linkLocalizacao && mesmoCLiente) setLinkLocalizacao(String(pd.linkLocalizacao));
                        // Escolha do local de entrega (outra loja): o rascunho NÃO pode perdê-la
                        if (pd.localEscolha && typeof pd.localEscolha === 'object' && mesmoCLiente) {
                            const m = ['LOJA', 'CADASTRO', 'AVULSO'].includes(pd.localEscolha.modo) ? pd.localEscolha.modo : null;
                            setLocalEscolha({
                                modo: m, texto: String(pd.localEscolha.texto || ''), cidade: String(pd.localEscolha.cidade || ''), link: String(pd.localEscolha.link || ''),
                            });
                        }
                        if (pd.valorFrete && mesmoCLiente) setValorFrete(String(pd.valorFrete));
                        if (pd.canalOrigem && mesmoCLiente) setCanalOrigem(pd.canalOrigem);
                        if (pd.tipoPedido && mesmoCLiente) {
                            setTipoPedido(pd.tipoPedido);
                            if (pd.tipoPedido === 'ESPECIAL') setEspecial(true);
                            else if (pd.tipoPedido === 'BONIFICACAO') {
                                setBonificacao(true);
                                // Só restaura se o rascunho já tinha resposta (true/false);
                                // rascunho antigo (undefined) volta como "não respondido".
                                if (pd.nfBonificacao === true || pd.nfBonificacao === false) setNfBonificacao(pd.nfBonificacao);
                            }
                        }

                        if (mesmoCLiente) {
                            isRestoringDraftRef.current = true;
                            // Mesmo cliente: restaura itens e condição de pagamento
                            if (pd.condicaoPagamentoId) setTimeout(() => setCondicaoPagamentoId(pd.condicaoPagamentoId), 600);
                            if (pd.itensMap && Array.isArray(pd.itensMap)) {
                                setItensMap(new Map(pd.itensMap));
                            }
                        }
                        // Cliente diferente: itens e condição ficam vazios (serão preenchidos pelo useEffect do cliente)
                    } else if (clienteIdFromUrl) {
                        // Sem draft nenhum mas tem clienteId na URL
                        setTimeout(() => setClienteId(clienteIdFromUrl), 100);
                        const pCliente = clientesList.find(c => c.UUID === clienteIdFromUrl);
                        if (pCliente && pCliente.Dia_de_entrega) {
                            setDataSugerida(calcularProximaData(pCliente.Dia_de_entrega));
                        }
                    }
                } catch (e) { }
            }
        } catch (error) {
            toast.error("Erro ao carregar dados básicos para o pedido.", { duration: 6000, style: { maxWidth: "600px" } });
        } finally {
            setLoading(false);
        }
    };

    // Auto-Save: Sincroniza o rascunho a cada alteração pertinente
    useEffect(() => {
        if (!loading && !editId) {
            const dataToSave = {
                clienteId,
                clienteSearchText,
                dataEntrega,
                horaEntrega,
                enderecoEntrega,
                linkLocalizacao,
                localEscolha,
                valorFrete,
                condicaoPagamentoId,
                isEncaixe,
                observacoes,
                canalOrigem,
                tipoPedido,
                nfBonificacao,
                itensMap: Array.from(itensMap.entries())
            };
            try {
                localStorage.setItem('@CAHardt:NovoPedido_Draft', JSON.stringify(dataToSave));
            } catch (e) { }
        }
    }, [clienteId, clienteSearchText, dataEntrega, horaEntrega, enderecoEntrega, linkLocalizacao, localEscolha, valorFrete, condicaoPagamentoId, isEncaixe, observacoes, canalOrigem, tipoPedido, nfBonificacao, itensMap, loading, editId]);

    // ── Local de entrega: ao trocar o cliente, zera a escolha e recarrega a outra loja / flags do novo cliente ──
    useEffect(() => {
        const anterior = prevClienteLocalRef.current;
        prevClienteLocalRef.current = clienteId || '';
        // Só zera quando ERA outro cliente (vazio → cliente é a abertura da tela / restauração do rascunho: mantém)
        if (anterior && anterior !== clienteId) { setLocalEscolha(ESCOLHA_VAZIA); setLocalTentou(false); setLocalSalvo(null); setLocalPreenchidoAntes(false); }
        setLojaCli(null);
        cancelarEsperaLocal(); // trocou o cliente: uma espera de "Salvar" do cliente anterior não vale mais
        if (!clienteId) { lojaPromessaRef.current = null; setLojaStatus('idle'); return undefined; }
        let vivo = true;
        let liberar = () => {};
        lojaPromessaRef.current = new Promise(r => { liberar = r; });
        setLojaStatus('carregando');
        (async () => {
            try {
                const cfg = await localEntregaService.config(); // falhou = tudo desligado (tela de sempre)
                if (!vivo) return;
                setLocalCfg(cfg);
                if (!operacaoLigada(cfg)) { setLojaStatus('ok'); return; }
                try {
                    const r = await localEntregaService.obterLoja(clienteId);
                    if (!vivo) return;
                    const loja = r && r.localEntrega ? r.localEntrega : null;
                    setLojaCli(loja);
                    // escolha "outra loja" vinda do rascunho, mas a loja não existe mais: descarta
                    if (!lojaVale(loja)) setLocalEscolha(e => (e.modo === 'LOJA' ? ESCOLHA_VAZIA : e));
                    setLojaStatus('ok');
                } catch {
                    if (vivo) setLojaStatus('falhou'); // NÃO bloqueia o pedido: volta aos campos de sempre
                }
            } finally {
                liberar(); // quem esperava para salvar segue (com a resposta, ou com a troca de cliente)
            }
        })();
        return () => { vivo = false; liberar(); };
    }, [clienteId]);

    // Sair da tela (ou trocar de cliente) durante a espera do "Salvar": cancela timers e invalida a espera — nada é gravado
    const cancelarEsperaLocal = () => {
        esperaGeracaoRef.current++;
        clearTimeout(esperaTimerRef.current); esperaTimerRef.current = 0;
        clearTimeout(assentaTimerRef.current); assentaTimerRef.current = 0;
        const havia = esperandoLocalRef.current;
        esperandoLocalRef.current = false;
        bypassLojaRef.current = false;
        if (havia) toast.dismiss('espera-local');
    };
    useEffect(() => cancelarEsperaLocal, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Edição: traz o local que está salvo no pedido (só enquanto o cliente é o do pedido; trocar de cliente apaga a linha no servidor)
    useEffect(() => {
        if (!editId || !clienteId) return undefined;
        if (!operacaoLigada(localCfg) || lojaStatus !== 'ok' || !lojaVale(lojaCli)) return undefined;
        if (String(clienteId) !== String(clienteOriginalRef.current)) { setLocalSalvo(null); return undefined; }
        let vivo = true;
        localEntregaService.obterDoPedido(editId).then(d => {
            if (!vivo) return;
            const escolha = escolhaDoServidor(d.localEntrega, d.faltaEscolher, d.kitFesta);
            setLocalSalvo({ escolha, podeEditar: d.podeEditar !== false, motivo: d.motivoBloqueio || '', falta: !!d.faltaEscolher, kit: enderecoDoKit(d.kitFesta), falhou: false });
            setLocalEscolha(escolha);
        }).catch(() => {
            if (vivo) setLocalSalvo({ escolha: ESCOLHA_VAZIA, podeEditar: true, motivo: '', falta: false, falhou: true });
        });
        return () => { vivo = false; };
    }, [editId, clienteId, localCfg, lojaStatus, lojaCli]);

    // Auto-recolher formulário quando todas as etapas estão preenchidas (edição / draft restaurado)
    useEffect(() => {
        if (!loading && tipoPedido && condicaoPagamentoId && dataEntrega && canalOrigem && clienteId) {
            setMostrarFormulario(false);
        }
    }, [loading]);

    // Recalcular flex sempre que itensMap mudar
    useEffect(() => {
        let total = 0;
        itensMap.forEach(item => { total += item.flexUnitario * item.quantidade; });
        setFlexTotal(total);
    }, [itensMap]);

    // Quando cliente muda
    useEffect(() => {
        if (!clienteId) {
            setClienteSelecionado(null);
            setVendedorId(null);
            setVendedorSelecionado(null);
            setCondicoesPermitidas([]);
            setCondicaoPagamentoId('');
            setIsEncaixe(false);
            setHistoricoMap(new Map());
            setUltimoPedido(null);
            ultimoPedidoReqRef.current = null; // nenhum cliente selecionado: qualquer resposta em voo é descartada
            sugestaoTipoReqRef.current = null;
            sugestaoTipoAplicadaRef.current = null;
            if (tipoAutoDoClienteRef.current && tipoAutoDoClienteRef.current !== '') {
                // O tipo veio da sugestão automática de OUTRO cliente e o vendedor não escolheu depois: desfaz
                tipoAutoDoClienteRef.current = null;
                tipoPedidoAtualRef.current = null;
                setTipoPedido(null); setEspecial(false); setBonificacao(false); setNfBonificacao(null);
                setCondicaoPagamentoId(''); setCondicaoSelecionada(null); setProdutos([]);
            }
            setInadimplenciaCliente(null);
            return;
        }
        const cliente = clientes.find(c => c.UUID === clienteId);
        if (cliente) {
            if (!cliente.idVendedor) {
                toast.error("Este cliente não tem um vendedor associado! Não é possível criar pedido.", { duration: 6000, style: { maxWidth: "600px" } });
                setClienteId(''); setClienteSearchText(''); return;
            }
            const vendedorDoCliente = vendedores.find(v => v.id === cliente.idVendedor);
            if (vendedorDoCliente && vendedorDoCliente.ativo === false) {
                toast.error(`O vendedor ${vendedorDoCliente.nome} está INATIVO. Atualize o vendedor no cadastro do cliente antes de emitir o pedido.`, { duration: 8000, style: { maxWidth: "600px" } });
                setClienteId(''); setClienteSearchText(''); return;
            }
            setClienteSelecionado(cliente);
            setAlertaGpsDismissed(false);
            setAvisoWhatsappDismissed(false);
            setVendedorId(cliente.idVendedor);
            setVendedorSelecionado(vendedorDoCliente || null);
            setClienteSearchText(cliente.NomeFantasia || cliente.Nome);

            // Calcular sugestão de data de entrega do cliente (apenas em novo pedido)
            if (!editId && !isRestoringDraftRef.current && cliente.Dia_de_entrega) {
                const proximaData = calcularProximaData(cliente.Dia_de_entrega);
                setDataSugerida(proximaData);
                // Não preenche dataEntrega — vendedor deve escolher obrigatoriamente
            } else if (dataEntrega) {
                verificarDataEntrega(dataEntrega, cliente);
            }

            let idsArray = [];
            if (Array.isArray(cliente.condicoes_pagamento_permitidas)) idsArray = cliente.condicoes_pagamento_permitidas;
            else if (typeof cliente.condicoes_pagamento_permitidas === 'string' && cliente.condicoes_pagamento_permitidas.trim().length > 0)
                idsArray = cliente.condicoes_pagamento_permitidas.split(',').map(s => s.trim());

            let permitidas;
            if (especial) {
                // Para especial: apenas condições marcadas como permiteEspecial E que o cliente tenha (padrão ou extras)
                const condicoesDoCliente = idsArray.length > 0
                    ? todasCondicoes.filter(c => idsArray.includes(c.idCondicao) || idsArray.includes(c.id))
                    : (cliente.Condicao_de_pagamento ? [todasCondicoes.find(c => c.idCondicao === cliente.Condicao_de_pagamento || c.id === cliente.Condicao_de_pagamento)].filter(Boolean) : []);
                permitidas = condicoesDoCliente.filter(c => c.ativo !== false && c.permiteEspecial === true);
            } else if (bonificacao) {
                // Para bonificação: apenas condições marcadas como permiteBonificacao E que o cliente tenha
                const condicoesDoCliente = idsArray.length > 0
                    ? todasCondicoes.filter(c => idsArray.includes(c.idCondicao) || idsArray.includes(c.id))
                    : (cliente.Condicao_de_pagamento ? [todasCondicoes.find(c => c.idCondicao === cliente.Condicao_de_pagamento || c.id === cliente.Condicao_de_pagamento)].filter(Boolean) : []);
                permitidas = condicoesDoCliente.filter(c => c.ativo !== false && c.permiteBonificacao === true);
            } else {
                const condicoesDoCliente = idsArray.length > 0
                    ? todasCondicoes.filter(c => idsArray.includes(c.idCondicao) || idsArray.includes(c.id))
                    : (cliente.Condicao_de_pagamento ? [todasCondicoes.find(c => c.idCondicao === cliente.Condicao_de_pagamento || c.id === cliente.Condicao_de_pagamento)].filter(Boolean) : []);
                permitidas = condicoesDoCliente.filter(c => c.ativo !== false && c.permitePedido !== false && c.permiteBonificacao !== true);
            }

            setCondicoesPermitidas(permitidas);

            if (!editId && !isRestoringDraftRef.current) {
                const padrao = todasCondicoes.find(c => c.idCondicao === cliente.Condicao_de_pagamento || c.id === cliente.Condicao_de_pagamento);
                if (permitidas.length === 1) setCondicaoPagamentoId(permitidas[0].idCondicao);
                else if (padrao && permitidas.some(c => c.idCondicao === padrao.idCondicao)) setCondicaoPagamentoId(padrao.idCondicao);
                else setCondicaoPagamentoId('');
            }

            // Verificar inadimplência do cliente
            setInadimplenciaCliente(null);
            clienteService.obterInadimplencia(clienteId).then(data => {
                setInadimplenciaCliente(data);
            }).catch(() => setInadimplenciaCliente(null));

            // Sugestão de tipo (especial) pelo histórico do cliente — só em pedido NOVO e
            // sem escolha manual do vendedor. Falha = ignora.
            if (tipoAutoDoClienteRef.current && tipoAutoDoClienteRef.current !== clienteId) {
                // O tipo veio da sugestão automática de OUTRO cliente e o vendedor não escolheu depois: desfaz
                tipoAutoDoClienteRef.current = null;
                tipoPedidoAtualRef.current = null;
                setTipoPedido(null); setEspecial(false); setBonificacao(false); setNfBonificacao(null);
                setCondicaoPagamentoId(''); setCondicaoSelecionada(null); setProdutos([]);
            }
            sugestaoTipoReqRef.current = clienteId;
            if (clienteDoRascunhoRef.current && clienteDoRascunhoRef.current !== clienteId) clienteDoRascunhoRef.current = null; // trocou de cliente: acabou a restauração
            if (!editId && clienteDoRascunhoRef.current !== clienteId && sugestaoTipoAplicadaRef.current !== clienteId) {
                clienteService.obterSugestaoTipoPedido(clienteId).then(res => {
                    if (sugestaoTipoReqRef.current !== clienteId) return; // cliente já trocou
                    if (sugestaoTipoAplicadaRef.current === clienteId) return;
                    sugestaoTipoAplicadaRef.current = clienteId;
                    const podeEsp = !!(user?.permissoes?.Pode_Criar_Especial || user?.permissoes?.admin);
                    if (res?.sugestaoTipo !== 'ESPECIAL' || !podeEsp) return;
                    if (tipoPedidoAtualRef.current) return; // vendedor já escolheu
                    tipoAutoDoClienteRef.current = clienteId;
                    setTipoPedido('ESPECIAL');
                    setEspecial(true);
                    setBonificacao(false);
                    setNfBonificacao(null);
                    setCondicaoPagamentoId('');
                    setCondicaoSelecionada(null);
                    setProdutos([]);
                    toast('Marcado como especial: a maioria dos últimos pedidos deste cliente foi especial. Você pode trocar.', { duration: 6000, icon: 'ℹ️' });
                }).catch(() => { });
            }

            // Carregar histórico de compras do cliente
            pedidoService.historicoComprasCliente(clienteId).then(historico => {
                const map = new Map();
                if (Array.isArray(historico)) {
                    historico.forEach(h => map.set(h.produtoId, h));
                }
                setHistoricoMap(map);
            }).catch(() => { });

            // Carregar o último pedido "de verdade" do cliente, para "Repetir último pedido"
            // Achado do revisor (IMPORTANTE): troca rápida de cliente — se o vendedor troca de
            // cliente de novo antes desta busca responder, a resposta do cliente ANTERIOR podia
            // chegar depois e sobrescrever `ultimoPedido` com o pedido do cliente errado. Guarda
            // com um ref o clienteId mais recente pedido e só aplica a resposta se ainda for ele.
            setUltimoPedido(null);
            ultimoPedidoReqRef.current = clienteId;
            repetirPedidoService.obterUltimoPedido(clienteId).then(res => {
                if (ultimoPedidoReqRef.current !== clienteId) return; // cliente já trocou de novo
                setUltimoPedido(res?.pedido || null);
            }).catch(() => {
                if (ultimoPedidoReqRef.current !== clienteId) return;
                setUltimoPedido(null);
            });

            // Abrir o formulário (Data/Condição) para o vendedor configurar
            setMostrarFormulario(true);

            if (isRestoringDraftRef.current) {
                setTimeout(() => { isRestoringDraftRef.current = false; }, 500);
            }
        }
    }, [clienteId, clientes, todasCondicoes, especial, bonificacao]);

    useEffect(() => {
        if (clienteSelecionado) verificarDataEntrega(dataEntrega, clienteSelecionado);
    }, [dataEntrega]);

    // "Com nota" só vale enquanto o cliente puder receber nota. Se a escolha veio de um
    // rascunho/edição e o cliente não está apto (ou o cadastro piorou), a pergunta volta.
    useEffect(() => {
        if (nfBonificacao === true && clienteSelecionado?.fiscalApto?.ok === false) {
            setNfBonificacao(null);
        }
    }, [clienteSelecionado, nfBonificacao]);

    // Verifica se já existe pedido para este cliente+data ao alterar data ou cliente
    useEffect(() => {
        if (!clienteId || !dataEntrega || editId) return;
        duplicataConfirmadaRef.current = false;
        setDuplicataConfirmada(false);
        setDuplicataAceitouResponsabilidade(false);
        pedidoService.verificarDuplicata(clienteId, dataEntrega).then(lista => {
            setPedidosDuplicados(lista || []);
        }).catch(() => setPedidosDuplicados([]));
    }, [clienteId, dataEntrega]);

    const verificarDataEntrega = (dataStr, cliente) => {
        if (!dataStr || !cliente) return;
        const d = new Date(dataStr + 'T12:00:00Z');
        const dayOfWeekStr = DIA_SEMANA_MAP[d.getUTCDay()];
        const diasVisita = cliente.Dia_de_entrega || '';
        if (diasVisita && !diasVisita.includes(dayOfWeekStr)) {
            if (!isEncaixe) toast.error(`Aviso de Encaixe: A data escolhida não cai em um dia da semana cadastrado para entrega p/ este cliente. Este pedido será marcado como Encaixe.`, { duration: 6000, style: { maxWidth: "600px" } });
            setIsEncaixe(true);
        } else {
            setIsEncaixe(false);
        }
    };

    useEffect(() => {
        // Marca um novo "ciclo" de resolução da condição — sempre, mesmo quando não recarrega o
        // catálogo (senão o "Repetir último pedido" não tem como saber se este efeito já rodou
        // para a condição nova; ver `cicloCargaRef`/pendingRepetirRef mais abaixo).
        cicloCargaRef.current += 1;
        // Resolver SÓ entre as condições liberadas para o cliente (a mesma lista do dropdown).
        // Resolver em todasCondicoes deixava o pedido assumir uma tabela não liberada
        // (ex.: "À vista - Funcionário") sem ninguém ter escolhido.
        const cond = condicoesPermitidas.find(c => c.idCondicao === condicaoPagamentoId);
        setCondicaoSelecionada(cond || null);
        if (cond) {
            const catsEspecial = Array.isArray(cond.categoriasEspecial) ? cond.categoriasEspecial : [];
            if (especial && catsEspecial.length > 0) {
                // Especial: usa exclusivamente as categorias definidas na condição
                const cats = catsEspecial;
                (async () => {
                    setCarregandoProdutos(true);
                    carregandoProdutosRef.current = true;
                    try {
                        const paramsProd = { limit: 1000, ativo: true, categorias: cats.join(',') };
                        if (categoriasComerciaisPermitidas) paramsProd.categoriaProdutoIds = categoriasComerciaisPermitidas.join(',');
                        const produtosData = await produtoService.listar(paramsProd);
                        const listaProdutos = produtosData.data || produtosData || [];
                        setProdutos(listaProdutos);
                        setItensMap(prev => reavaliarMapaItens(prev, cond, promocoesMap, listaProdutos));
                    } finally {
                        setCarregandoProdutos(false);
                        carregandoProdutosRef.current = false;
                    }
                })();
            } else if (!especial && !bonificacao && catsEspecial.length > 0) {
                // Pedido comum: expande categorias padrão com as extras definidas na condição
                const catsPadrao = categoriasNormalRef.current || [];
                const cats = Array.from(new Set([...catsPadrao, ...catsEspecial]));
                (async () => {
                    setCarregandoProdutos(true);
                    carregandoProdutosRef.current = true;
                    try {
                        const paramsProd = { limit: 1000, ativo: true };
                        if (cats.length > 0) paramsProd.categorias = cats.join(',');
                        if (categoriasComerciaisPermitidas) paramsProd.categoriaProdutoIds = categoriasComerciaisPermitidas.join(',');
                        const produtosData = await produtoService.listar(paramsProd);
                        const listaProdutos = produtosData.data || produtosData || [];
                        setProdutos(listaProdutos);
                        setItensMap(prev => reavaliarMapaItens(prev, cond, promocoesMap, listaProdutos));
                    } finally {
                        setCarregandoProdutos(false);
                        carregandoProdutosRef.current = false;
                    }
                })();
            } else {
                recalcularItens(cond);
            }
        }
    }, [condicaoPagamentoId, condicoesPermitidas]);

    const checkPromoLiberada = useCallback((promo, mapRef) => {
        if (!promo) return false;
        if (promo.tipo === 'SIMPLES') return true;

        const itensList = Array.from(mapRef.entries()).map(([pid, it]) => ({
            produtoId: pid,
            quantidade: it.quantidade
        }));
        const valorTotal = Array.from(mapRef.values()).reduce((s, it) => s + it.valorUnitario * it.quantidade, 0);

        return promo.grupos?.some(grupo =>
            grupo.condicoes?.every(cond => {
                if (cond.tipo === 'PRODUTO_QUANTIDADE') {
                    const found = itensList.find(i => i.produtoId === cond.produtoId);
                    return found && Number(found.quantidade) >= Number(cond.quantidadeMinima);
                }
                if (cond.tipo === 'VALOR_TOTAL') return valorTotal >= Number(cond.valorMinimo);
                return false;
            })
        ) || false;
    }, []);

    const reavaliarMapaItens = useCallback((mapAtual, condicaoSel, todasPromos, listaProdutos) => {
        const novoMapa = new Map();
        const catSemLimite = clienteSelecionado?.categoriaCliente?.semLimiteDesconto || false;
        const limitePerc = catSemLimite ? 100 : (vendedorSelecionado?.maxDescontoFlex !== undefined ? Number(vendedorSelecionado.maxDescontoFlex) : 100);
        const regras = (especial && condicaoSel?.regrasCategoria) || [];

        mapAtual.forEach((item, pid) => {
            const produto = listaProdutos.find(p => p.id === pid);
            if (!produto) return;
            // Pedidos que vieram do Kit Festa (canal KIT_FESTA ou item carimbado)
            // mantêm o preço unitário do catálogo do Kit Festa — a condição 4003
            // (Avista-Kit Festa) NÃO pode recalcular pela tabela.
            const precoFixoKitFesta = canalOrigem === 'KIT_FESTA'
                || item.descricao === 'KIT_FESTA_PRECO_FIXO'
                || item.precoTravadoKitFesta === true;
            if (precoFixoKitFesta) {
                novoMapa.set(pid, {
                    ...item,
                    precoTravadoKitFesta: true,
                    valorUnitario: Number(item.valorUnitario),
                    valorBase: Number(item.valorBase ?? item.valorUnitario),
                    flexUnitario: Number((Number(item.valorUnitario) - Number(item.valorBase ?? item.valorUnitario)).toFixed(2)),
                });
                return;
            }
            const promoAtiva = todasPromos.get(pid);
            const liberada = checkPromoLiberada(promoAtiva, mapAtual);

            // Verificar se há regra específica para a categoria CA do produto (somente em especiais)
            const regraCategoria = especial && produto.categoria
                ? regras.find(r => r.categoria === produto.categoria)
                : null;

            let acrescimo, precoBaseInicial;
            if (regraCategoria) {
                acrescimo = Number(regraCategoria.acrescimo) || 0;
                if (regraCategoria.precoBase === 'custoMedio') {
                    // custo do produto = custoManual (média das compras; CA não é mais usado)
                    precoBaseInicial = Number(produto.custoManual) || Number(produto.valorVenda) || 0;
                } else {
                    precoBaseInicial = Number(produto.valorVenda) || 0;
                }
                if (liberada) precoBaseInicial = Number(promoAtiva.precoPromocional);
            } else {
                acrescimo = condicaoSel ? Number(condicaoSel.acrescimoPreco) : 0;
                const precoTabela = Number(produto.valorVenda) || 0;
                precoBaseInicial = liberada ? Number(promoAtiva.precoPromocional) : precoTabela;
            }
            const novoValorBase = precoBaseInicial * (1 + acrescimo / 100);

            let novoValorUnitario = item.valorUnitario;

            // Auto-atualizar o valor unitário SE o usuário não tiver forçado um preço customizado
            // i.e., se o preço dele era exatamente igual ao valor base anterior
            if (Math.abs(Number(item.valorUnitario || 0) - Number(item.valorBase || 0)) < 0.01) {
                // garante que nao zere caso seja a 1a vez
                // REGRA HISTÓRICA DO USUÁRIO: Se tem PREÇO HISTÓRICO MANUAL, NUNCA AUTORESETE SE FOR MAIOR QUE A PROMO.
                // Usar a flag veioDeHistorico
                if (!item.veioDeHistorico) {
                    if (novoValorBase > 0) novoValorUnitario = novoValorBase;
                }
            }

            // NOVA REGRA CASCATA: Se a promo caiu (ou entrou), o limite base muda.
            // Precisamos garantir que o preço unitário atual do cara continue respeitando o novo base * (1 - limite)
            // REGRA EXTRA (PROMO_LIMIT): Se o item estiver com promo liberada, o desconto máximo passa a ser 0% sobre a Tabela Promocional!
            const limiteAplicado = liberada ? 0 : limitePerc;
            const valorMinimoPermitido = Number((novoValorBase * (1 - limiteAplicado / 100)).toFixed(2));
            if (novoValorUnitario < valorMinimoPermitido && valorMinimoPermitido > 0) {
                // Removemos o alerta daqui para não pipocar desespero durante carregamento mudo de promocoes de tela, o vendedor vê o chutar de volta
                novoValorUnitario = valorMinimoPermitido;
            }

            // Flag: preço abaixo do custo médio (para detecção de fraude em especiais)
            const custoMedio = Number(produto.custoManual) || 0;
            const abaixoCustoMedio = especial && custoMedio > 0 && novoValorUnitario < custoMedio;

            novoMapa.set(pid, {
                ...item,
                emPromocao: liberada,
                valorUnitario: Number(novoValorUnitario.toFixed(2)),
                valorBase: Number(novoValorBase.toFixed(2)),
                flexUnitario: Number((novoValorUnitario - novoValorBase).toFixed(2)),
                abaixoCustoMedio,
                regraCategoria: regraCategoria?.categoria || null
            });
        });
        return novoMapa;
    }, [checkPromoLiberada, vendedorSelecionado, especial, canalOrigem]);

    // Piso de preço permitido para um produto (mínimo entre "tabela × limite flex do vendedor"
    // e "preço promocional", quando aplicável). Usado só em `setQuantidade`, ao adicionar item
    // novo ao carrinho. O cálculo de divergência do "Repetir último pedido" usa `reavaliarMapaItens`
    // diretamente (mesma regra de preço, mas aplicada ao mapa inteiro de uma vez).
    const calcularValorMinimoPermitido = useCallback((valorBase, produtoId) => {
        const promoNova = promocoesMap.get(produtoId);
        const temporarioLiberado = (promoNova?.tipo === 'SIMPLES');
        const catSemLimite = clienteSelecionado?.categoriaCliente?.semLimiteDesconto || false;
        const limiteBasePerc = catSemLimite ? 100 : (vendedorSelecionado?.maxDescontoFlex !== undefined ? Number(vendedorSelecionado.maxDescontoFlex) : 100);
        const limitePerc = temporarioLiberado ? 0 : limiteBasePerc;
        const minDePromo = temporarioLiberado ? Number(promoNova.precoPromocional) : valorBase;
        return Number((minDePromo * (1 - limitePerc / 100)).toFixed(2));
    }, [promocoesMap, clienteSelecionado, vendedorSelecionado]);

    const recalcularItens = useCallback((condicao) => {
        if (!condicao) return;
        setItensMap(prev => reavaliarMapaItens(prev, condicao, promocoesMap, produtos));
    }, [reavaliarMapaItens, promocoesMap, produtos]);

    // Adicionar/atualizar quantidade de um produto
    const setQuantidade = useCallback(async (produtoId, novaQtd) => {
        if (novaQtd <= 0) {
            setItensMap(prev => {
                const m = new Map(prev);
                m.delete(produtoId);
                return reavaliarMapaItens(m, condicaoSelecionada, promocoesMap, produtos);
            });
            return;
        }
        setItensMap(prev => {
            const m = new Map(prev);
            const existente = m.get(produtoId);
            if (existente) {
                // Se existe e estamos SÓ mexendo na qtd
                const mCopia = new Map(m);
                mCopia.set(produtoId, { ...existente, quantidade: novaQtd });

                // Se mexeu na quantidade e a promo caiu, AVISA
                const antesTinhaPromo = existente.emPromocao;
                const depoisComPromo = checkPromoLiberada(promocoesMap.get(produtoId), mCopia);

                if (antesTinhaPromo && !depoisComPromo) {
                    toast.error(`⚠️ Promoção do Produto Perdida.\nSe o preço era promocional, será reajustado em cascata para Tabela Normal.`, { duration: 6000, style: { maxWidth: "600px" } });
                }

                m.set(produtoId, { ...existente, quantidade: novaQtd });
            } else {
                // Item novo no carrinho - chuta um valor inicial, depois reavaliarMapaItens ajusta perfeitamente
                const produto = produtos.find(p => p.id === produtoId);
                const precoTabela = Number(produto?.valorVenda || 0);
                const acrescimo = condicaoSelecionada ? Number(condicaoSelecionada.acrescimoPreco) : 0;
                let valorBase = precoTabela * (1 + acrescimo / 100);
                let valorUnitario = valorBase;

                const hist = historicoMap.get(produtoId);
                let usouHistorico = false;
                if (hist && hist.ultimoPreco && !hist.semReferencia) {
                    valorUnitario = hist.precoSugerido ?? hist.ultimoPreco; // puxa historico do cliente
                    usouHistorico = true;
                }

                // Restrição: Se o Vendedor atual sofreu redução de limite Flex e o histórico é muito velho, corrige para a Tabela.
                const valorMinimoRealPermitido = calcularValorMinimoPermitido(valorBase, produtoId);

                // Exemplo Cliente Comprou a 42. Promo pede mínimo 39. Histórico 42 prevalece e o auto-atualizar ignora.
                if (valorUnitario < valorMinimoRealPermitido && valorMinimoRealPermitido > 0) {
                    if (usouHistorico) {
                        toast.error(`⚠️ O ${hist.precoSugerido != null ? 'preço sugerido' : 'último preço pago'} (R$ ${valorUnitario.toFixed(2).replace('.', ',')}) excede o piso desta promoção/limite atual.\nO valor será ajustado para R$ ${valorMinimoRealPermitido.toFixed(2).replace('.', ',')}`, { duration: 6000, style: { maxWidth: "600px" } });
                    }
                    valorUnitario = valorMinimoRealPermitido; // Joga pro preço promo, ou pro limite normal.
                }

                m.set(produtoId, {
                    quantidade: novaQtd,
                    veioDeHistorico: usouHistorico,
                    valorUnitario: Number(valorUnitario.toFixed(2)),
                    valorBase: Number(valorBase.toFixed(2)),
                    flexUnitario: Number((valorUnitario - valorBase).toFixed(2))
                });

                // Buscar último preço real no backend silenciosamente se nao houver no historicoMap cacheado
                if (!usouHistorico && clienteId) {
                    pedidoService.obterUltimoPreco(clienteId, produtoId).then(res => {
                        if (res?.valor && !res.semReferencia) {
                            setItensMap(prev2 => {
                                const m2 = new Map(prev2);
                                const it = m2.get(produtoId);
                                if (it) {
                                    let vp = Number(res.precoSugerido ?? res.valor);

                                    const catSemLimite2 = clienteSelecionado?.categoriaCliente?.semLimiteDesconto || false;
                                    const limiteBasePerc = catSemLimite2 ? 100 : (vendedorSelecionado?.maxDescontoFlex !== undefined ? Number(vendedorSelecionado.maxDescontoFlex) : 100);
                                    const lPerc = it.emPromocao ? 0 : limiteBasePerc;
                                    const vMin = Number((it.valorBase * (1 - lPerc / 100)).toFixed(2));

                                    if (vp < vMin && vMin > 0) {
                                        toast.error(`⚠️ O ${res.precoSugerido != null ? 'preço sugerido' : 'último preço pago'} (R$ ${vp.toFixed(2).replace('.', ',')}) excede o limite de desconto atual.\nO valor foi ajustado para R$ ${vMin.toFixed(2).replace('.', ',')}`, { duration: 6000, style: { maxWidth: "600px" } });
                                        vp = vMin;
                                    }

                                    m2.set(produtoId, { ...it, valorUnitario: vp, flexUnitario: Number((vp - it.valorBase).toFixed(2)) });
                                }
                                return reavaliarMapaItens(m2, condicaoSelecionada, promocoesMap, produtos);
                            });
                        }
                    }).catch(() => { });
                }
            }
            return reavaliarMapaItens(m, condicaoSelecionada, promocoesMap, produtos);
        });
    }, [produtos, condicaoSelecionada, historicoMap, clienteId, reavaliarMapaItens, promocoesMap, calcularValorMinimoPermitido]);

    // ── "Repetir último pedido" ──
    // Repete o PEDIDO INTEIRO anterior (não a compra mais recente de cada produto, que é o que
    // `historicoMap` guarda). Se algo mudou desde então (tipo, condição, catálogo, estoque ou —
    // o ponto central — se o preço de hoje não bate com o preço do último pedido), a repetição é
    // BLOQUEADA: mostra a lista de divergências e pede pra montar manual. Sem meio-termo.
    const [modalRepetir, setModalRepetir] = useState(null); // { divergencias: [], itens: [], candidato, condicaoUltimo, substituir, total } | null
    const [aplicandoRepetir, setAplicandoRepetir] = useState(false);
    // Guarda o que falta aplicar quando repetir exige trocar a condição de pagamento: trocar a
    // condição dispara o useEffect (~linha 594) que recarrega o catálogo e reavalia o carrinho —
    // só populamos o carrinho DEPOIS que esse ciclo terminar (carregandoProdutos volta a false),
    // senão o carrinho é pisado pelo recálculo da troca de condição.
    const pendingRepetirRef = useRef(null); // { candidato, condicaoId, numero, n, cicloAntes } | null
    // Conta quantas vezes o efeito de `condicaoPagamentoId` (~linha 594) rodou. Incrementado de
    // forma SÍNCRONA no início desse efeito — serve para o efeito de aplicar o pending (abaixo)
    // saber se aquele efeito já rodou para a condição nova NESTE flush, mesmo em caminhos que não
    // disparam fetch (senão o pending seria aplicado antes do catálogo novo ser avaliado, ou —
    // no caminho síncrono sem fetch — nunca teria certeza de já ter rodado).
    const cicloCargaRef = useRef(0);

    // Calcula, na hora do clique, se dá pra repetir o último pedido tal como veio, e já monta
    // o Map candidato com os preços recalculados (mesma regra de `setQuantidade`/`reavaliarMapaItens`).
    const calcularDivergenciasRepetirPedido = useCallback(() => {
        if (!ultimoPedido) return null;
        const divergencias = [];

        // 1) Tipo do pedido (normal × especial × bonificação) — bonificação nunca repete (produto
        // vai de graça, não faz sentido herdar preço/condição de um pedido pago).
        if (tipoPedido === 'BONIFICACAO') {
            divergencias.push('Repetir não vale para bonificação.');
        } else {
            const criandoEspecial = tipoPedido === 'ESPECIAL';
            if (!!ultimoPedido.especial !== criandoEspecial) {
                divergencias.push(
                    ultimoPedido.especial
                        ? 'O último pedido era um pedido especial e este é normal.'
                        : 'O último pedido era um pedido normal e este é especial.'
                );
            }
        }

        // 2) Condição de pagamento — o Pedido não guarda o ID da condição, só o nome e o par
        // tipoPagamento+opcaoCondicaoPagamento gravados na hora. Reencontra do mesmo jeito que a
        // tela já faz ao restaurar rascunho (~linha 322): pelo nome primeiro, com fallback pelo par.
        const condicaoUltimo = condicoesPermitidas.find(c => c.nomeCondicao === ultimoPedido.nomeCondicaoPagamento)
            || condicoesPermitidas.find(c => c.tipoPagamento === ultimoPedido.tipoPagamento && c.opcaoCondicao === ultimoPedido.opcaoCondicaoPagamento);
        if (!condicaoUltimo) {
            divergencias.push(`Condição "${ultimoPedido.nomeCondicaoPagamento || '—'}" não está mais disponível para este cliente.`);
        }

        // 3) Produto no catálogo + 4) estoque — por item
        const candidato = new Map();
        // Preço de partida de cada linha. `precoSugerido`/`semReferencia`/`promoSite` só vêm do
        // servidor com a regra do reajuste ligada; sem eles, é o preço do último pedido. Brinde (0)
        // continua 0. Item comprado em promoção só mantém o preço antigo se a promoção de hoje
        // estiver LIBERADA para este carrinho (conferido depois de montá-lo).
        const partidas = new Map(); // linha do último pedido → { preco, sugerido }
        let promoAConferir = [];
        const precoReajuste = (item, valorBaseHoje) => {
            if (item.precoSugerido != null) return { preco: Number(item.precoSugerido), sugerido: true };
            if (item.semReferencia) return { preco: Number(valorBaseHoje.toFixed(2)), sugerido: false };
            return { preco: Number(item.valor), sugerido: false };
        };
        const colocarNoCarrinho = (item, partida, valorBaseHoje) => {
            partidas.set(item, partida);
            candidato.set(item.produtoId, {
                quantidade: Number(item.quantidade) || 0,
                valorUnitario: partida.preco,
                valorBase: Number(valorBaseHoje.toFixed(2)),
                flexUnitario: Number((partida.preco - valorBaseHoje).toFixed(2)),
                veioDeHistorico: true
            });
        };
        (ultimoPedido.itens || []).forEach(item => {
            const produto = produtos.find(p => p.id === item.produtoId);
            const nomeItem = item.nome || 'sem nome';
            if (!produto) {
                divergencias.push(`Produto ${nomeItem} não está mais no catálogo.`);
                return;
            }
            if (produto.controlaEstoqueEfetivo === true && Number(item.quantidade) > Number(produto.estoqueDisponivel || 0)) {
                divergencias.push(`Produto ${nomeItem}: sem estoque suficiente (disp. ${Number(produto.estoqueDisponivel || 0)} ${produto.unidade || 'un'}).`);
            }
            if (!condicaoUltimo) return; // sem condição não dá pra calcular preço de hoje
            const precoTabela = Number(produto.valorVenda || 0);
            const acrescimo = Number(condicaoUltimo.acrescimoPreco) || 0;
            const valorBaseHoje = precoTabela * (1 + acrescimo / 100);
            const brinde = Number(item.valor) <= 0;
            const mantemPromo = (item.emPromocao || item.promoSite) && promocoesMap.has(item.produtoId);
            if (!brinde && mantemPromo && (item.precoSugerido != null || item.semReferencia)) {
                promoAConferir.push({ item, valorBaseHoje });
            }
            colocarNoCarrinho(item, brinde || mantemPromo ? { preco: Number(item.valor), sugerido: false } : precoReajuste(item, valorBaseHoje), valorBaseHoje);
        });

        // Mesma avaliação de `liberada` do `reavaliarMapaItens`. Repete até estabilizar, porque
        // trocar um preço muda o total que libera as outras promoções.
        let trocou = true;
        while (trocou) {
            trocou = false;
            promoAConferir = promoAConferir.filter(({ item, valorBaseHoje }) => {
                if (checkPromoLiberada(promocoesMap.get(item.produtoId), candidato)) return true;
                colocarNoCarrinho(item, precoReajuste(item, valorBaseHoje), valorBaseHoje);
                trocou = true;
                return false;
            });
        }

        // 5) Preço — roda a MESMA reavaliação usada em qualquer alteração do carrinho, com a
        // condição do ÚLTIMO pedido (é ela que será aplicada), e compara item a item.
        let reavaliado = candidato;
        if (condicaoUltimo && candidato.size > 0) {
            reavaliado = reavaliarMapaItens(candidato, condicaoUltimo, promocoesMap, produtos);
            (ultimoPedido.itens || []).forEach(item => {
                if (!candidato.has(item.produtoId)) return; // já sinalizado (fora do catálogo)
                const recalculado = reavaliado.get(item.produtoId);
                if (!recalculado) return;
                const partida = partidas.get(item);
                const diff = Math.abs(Number(recalculado.valorUnitario) - partida.preco);
                // Preço sugerido x piso: até 1 centavo é só arredondamento (fica o valor do piso).
                if (diff > (partida.sugerido ? 0.015 : 0.005)) {
                    divergencias.push(`Produto ${item.nome || 'sem nome'}: no último pedido R$ ${Number(item.valor).toFixed(2).replace('.', ',')}, hoje só é possível R$ ${Number(recalculado.valorUnitario).toFixed(2).replace('.', ',')}.`);
                }
            });
        }

        return { divergencias, candidato: reavaliado, condicaoUltimo };
    }, [ultimoPedido, tipoPedido, condicoesPermitidas, produtos, promocoesMap, reavaliarMapaItens, checkPromoLiberada]);

    const abrirModalRepetirPedido = useCallback(() => {
        if (!ultimoPedido) return;
        // Guarda contra a condição de corrida: catálogo ainda carregando/vazio marcaria tudo como
        // "fora do catálogo" por engano — o botão já fica desabilitado nessa janela, isto é reforço.
        if (carregandoProdutos || produtos.length === 0) return;
        if (clienteSelecionado?.cadastroACorrigir?.bloqueia) return;

        const resultado = calcularDivergenciasRepetirPedido();
        if (!resultado) return;
        const { divergencias, candidato, condicaoUltimo } = resultado;

        if (divergencias.length > 0) {
            setModalRepetir({ divergencias, itens: [], candidato: null, condicaoUltimo: null, substituir: false, total: 0 });
            return;
        }

        const itens = (ultimoPedido.itens || []).map(item => {
            const produto = produtos.find(p => p.id === item.produtoId);
            const c = candidato.get(item.produtoId);
            return {
                produtoId: item.produtoId,
                nome: item.nome,
                unidade: produto?.unidade || 'un',
                quantidade: Number(item.quantidade) || 0,
                valorUnitario: c ? Number(c.valorUnitario) : Number(item.valor)
            };
        });
        const total = itens.reduce((s, l) => s + l.valorUnitario * l.quantidade, 0);
        setModalRepetir({ divergencias: [], itens, candidato, condicaoUltimo, substituir: itensMap.size > 0, total });
    }, [ultimoPedido, carregandoProdutos, produtos, calcularDivergenciasRepetirPedido, itensMap, clienteSelecionado]);

    const fecharModalRepetir = useCallback(() => {
        if (aplicandoRepetir) return;
        setModalRepetir(null);
    }, [aplicandoRepetir]);

    // Esc fecha o modal
    useEffect(() => {
        if (!modalRepetir) return;
        const aoTeclar = (e) => { if (e.key === 'Escape') fecharModalRepetir(); };
        window.addEventListener('keydown', aoTeclar);
        return () => window.removeEventListener('keydown', aoTeclar);
    }, [modalRepetir, fecharModalRepetir]);

    // Aplica o carrinho pendente assim que a troca de condição (e o recálculo que ela dispara)
    // terminar — é o gatilho do `pendingRepetirRef` acima.
    //
    // Achado do revisor (BLOQUEANTE): este efeito e o efeito de `condicaoPagamentoId` (~linha 594)
    // rodam no MESMO flush quando `confirmarRepetirPedido` chama `setCondicaoPagamentoId`. Ler
    // `carregandoProdutos` (state) aqui não bastava: o `setCarregandoProdutos(true)` do outro
    // efeito ainda não tinha repintado neste flush, então este efeito via sempre o valor velho
    // (false) e aplicava o carrinho ANTES do catálogo novo chegar — o `reavaliarMapaItens` do
    // fetch então descartava em silêncio itens fora do catálogo novo. Corrigido com:
    // 1) `cicloCargaRef` — incrementado de forma síncrona dentro do efeito de condição, prova que
    //    aquele efeito já rodou para a condição nova neste flush (cobre também o caminho SEM
    //    fetch, aplicando o pending na hora);
    // 2) `carregandoProdutosRef` — espelha `carregandoProdutos` de forma síncrona, sem esperar
    //    repintura;
    // 3) revalidação final contra o catálogo/condição ATUAIS antes de aplicar — se o fetch mudou
    //    o catálogo (categoriasEspecial) e algum item saiu ou o preço mudou, NÃO aplica: mostra o
    //    modal de divergência (reaproveita `calcularDivergenciasRepetirPedido`) e não dá o toast
    //    de sucesso.
    useEffect(() => {
        const pending = pendingRepetirRef.current;
        if (!pending) return;
        if (condicaoPagamentoId !== pending.condicaoId) return; // ainda não trocou
        if (cicloCargaRef.current <= pending.cicloAntes) return; // efeito da condição nova ainda não rodou neste flush
        if (carregandoProdutosRef.current) return; // catálogo da nova condição ainda carregando

        pendingRepetirRef.current = null;
        const resultado = calcularDivergenciasRepetirPedido();
        if (!resultado || resultado.divergencias.length > 0) {
            setAplicandoRepetir(false);
            setModalRepetir({
                divergencias: resultado?.divergencias?.length
                    ? resultado.divergencias
                    : ['O catálogo mudou durante a troca de condição de pagamento. Confira o pedido manualmente.'],
                itens: [], candidato: null, condicaoUltimo: null, substituir: false, total: 0
            });
            return;
        }
        setItensMap(resultado.candidato);
        setAplicandoRepetir(false);
        toast.success(`Pedido #${pending.numero} repetido: ${pending.n} ${pending.n === 1 ? 'item' : 'itens'}`, { duration: 6000 });
    }, [condicaoPagamentoId, carregandoProdutos, produtos, calcularDivergenciasRepetirPedido]);

    // Confirmar: sem checkbox nem quantidade editável — a repetição é fiel ao que já foi conferido
    // no modal. Troca a condição de pagamento para a do último pedido e substitui o carrinho pelos
    // mesmos itens/preços já validados.
    const confirmarRepetirPedido = useCallback(() => {
        if (!modalRepetir || modalRepetir.divergencias.length > 0 || aplicandoRepetir || !modalRepetir.condicaoUltimo) return;
        setAplicandoRepetir(true);
        const alvo = modalRepetir.condicaoUltimo.idCondicao;
        const numero = ultimoPedido?.numero;
        const n = modalRepetir.itens.length;
        if (condicaoPagamentoId === alvo) {
            // Já está na condição certa: aplica direto, sem esperar recálculo de troca.
            setItensMap(modalRepetir.candidato);
            setModalRepetir(null);
            setAplicandoRepetir(false);
            toast.success(`Pedido #${numero} repetido: ${n} ${n === 1 ? 'item' : 'itens'}`, { duration: 6000 });
        } else {
            // `cicloAntes` marca o "ciclo" atual do efeito de condição — o efeito de aplicação
            // acima só libera o pending quando `cicloCargaRef` passar deste valor, provando que o
            // efeito de condição já rodou (e, se disparou fetch, que ele já terminou) para o alvo.
            pendingRepetirRef.current = { candidato: modalRepetir.candidato, condicaoId: alvo, numero, n, cicloAntes: cicloCargaRef.current };
            setModalRepetir(null);
            setCondicaoPagamentoId(alvo);
        }
    }, [modalRepetir, aplicandoRepetir, condicaoPagamentoId, ultimoPedido]);

    const setValorUnitario = useCallback((produtoId, valor) => {
        setItensMap(prev => {
            const m = new Map(prev);
            const it = m.get(produtoId);
            if (!it) return prev;

            // Apenas atualiza o estado para não travar a digitação do usuário
            // A validação de limite será feita no onBlur (verificarTravaValorUnitario)
            let vp = Number(valor.toString().replace(',', '.')) || 0;
            // Permitir deixar zerado temporariamente durante a digitação para não pular casas indesejadas
            m.set(produtoId, { ...it, valorUnitario: valor === '' ? '' : vp, flexUnitario: Number((vp - it.valorBase).toFixed(2)) });
            return m;
        });
    }, []);

    const verificarTravaValorUnitario = useCallback((produtoId) => {
        setItensMap(prev => {
            const m = new Map(prev);
            const it = m.get(produtoId);
            if (!it) return prev;

            let vp = Number(it.valorUnitario) || 0;

            // Trava de Desconto Máximo Flex por Vendedor
            // SE O PRODUTO ESTOU EM PROMO, DESCONTO MAX = 0
            const catSemLimite = clienteSelecionado?.categoriaCliente?.semLimiteDesconto || false;
            const limiteBasePerc = catSemLimite ? 100 : (vendedorSelecionado?.maxDescontoFlex !== undefined ? Number(vendedorSelecionado.maxDescontoFlex) : 100);
            const limitePerc = it.emPromocao ? 0 : limiteBasePerc;
            const valorMinimoPermitido = Number((it.valorBase * (1 - limitePerc / 100)).toFixed(2));

            if (vp < valorMinimoPermitido && valorMinimoPermitido > 0) {
                toast.error(`⚠️ O limite máximo de desconto foi excedido.\nO menor valor permitido é R$ ${valorMinimoPermitido.toFixed(2).replace('.', ',')}`, { duration: 6000, style: { maxWidth: "600px" } });
                vp = valorMinimoPermitido;
            }

            m.set(produtoId, { ...it, valorUnitario: vp, flexUnitario: Number((vp - it.valorBase).toFixed(2)) });
            return m;
        });
    }, [vendedorSelecionado, clienteSelecionado]);

    const validarHorarioEntrega = (dataStr) => {
        if (!dataStr || !user) return null;
        const perms = user.permissoes || {};
        if (perms.admin) return null;

        const agora = new Date();
        const horaAtual = agora.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false, hour: '2-digit', minute: '2-digit' });
        const diaSemanaAtual = agora.toLocaleDateString('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
        const hojeStr = agora.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

        const d = new Date(dataStr + 'T12:00:00Z');
        const diaSemanaEntrega = d.getUTCDay();

        if ((diaSemanaEntrega === 0 || diaSemanaEntrega === 6) && !perms.Pode_Entregar_Fim_Semana) {
            return 'Você não tem permissão para criar pedidos com entrega no sábado ou domingo.';
        }

        const criadoNoFimDeSemana = diaSemanaAtual === 'Sat' || diaSemanaAtual === 'Sun';
        if (!criadoNoFimDeSemana) {
            const amanhaDate = new Date(agora.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
            amanhaDate.setDate(amanhaDate.getDate() + 1);
            const amanhaStr = amanhaDate.toLocaleDateString('en-CA');

            if (dataStr === hojeStr) {
                const limite = perms.horarioLimiteHoje || '12:00';
                if (horaAtual >= limite) return `Horário limite para pedidos com entrega hoje já passou (${limite}). Atual: ${horaAtual}.`;
            } else if (dataStr === amanhaStr) {
                const limite = perms.horarioLimiteAmanha || '18:00';
                if (horaAtual >= limite) return `Horário limite para pedidos com entrega amanhã já passou (${limite}). Atual: ${horaAtual}.`;
            }
        }
        return null;
    };

    // Data de entrega: nunca no passado (vale p/ todos, inclusive admin) + regras de horário.
    // Na edição, MANTER a data antiga do pedido é permitido (pedidos antigos têm datas antigas).
    const validarDataEntrega = (dataStr) => {
        if (!dataStr) return null;
        const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        if (dataStr < hojeSP && (!editId || dataStr !== dataEntregaOriginalRef.current)) {
            return `A data de entrega (${dataStr.split('-').reverse().join('/')}) está no passado. Escolha hoje ou uma data futura.`;
        }
        return validarHorarioEntrega(dataStr);
    };

    // ── Bloqueio de venda sem estoque (por usuário) ──
    const bloqueioEstoque = !!user?.permissoes?.Bloqueio_Venda_Sem_Estoque;

    // Itens do carrinho pedindo mais do que o estoque disponível (só produtos que controlam estoque).
    // Na edição, a qtd que o próprio pedido já reservou volta ao disponível antes da conta.
    const estourosEstoque = useMemo(() => {
        if (!bloqueioEstoque) return [];
        const lista = [];
        itensMap.forEach((it, pid) => {
            const p = produtos.find(x => x.id === pid);
            if (!p || p.controlaEstoqueEfetivo !== true) return;
            const extra = editId ? (qtdOriginalRef.current.get(pid) || 0) : 0;
            const disp = Number(p.estoqueDisponivel || 0) + extra;
            const qtd = Number(it.quantidade) || 0;
            if (qtd > disp) lista.push({ pid, nome: p.nome, unidade: p.unidade || 'un', pedida: qtd, disponivel: Math.max(0, disp) });
        });
        return lista;
    }, [itensMap, produtos, bloqueioEstoque, editId]);

    // Avisa na hora, item a item, quando a quantidade passa do estoque (1 aviso por produto)
    useEffect(() => {
        if (!bloqueioEstoque) return;
        const atuais = new Set(estourosEstoque.map(e => e.pid));
        estourosEstoque.forEach(e => {
            if (!avisadosEstoqueRef.current.has(e.pid)) {
                avisadosEstoqueRef.current.add(e.pid);
                somAviso();
                toast.error(`⚠️ ${e.nome}: só ${String(e.disponivel).replace('.', ',')} ${e.unidade} em estoque.\nVocê pode SALVAR o pedido, mas não vai conseguir ENVIAR assim.`, { duration: 6000, style: { maxWidth: '600px' } });
            }
        });
        avisadosEstoqueRef.current.forEach(pid => { if (!atuais.has(pid)) avisadosEstoqueRef.current.delete(pid); });
    }, [estourosEstoque, bloqueioEstoque]);

    const mensagemErroEstoque = () => {
        const fmt = (v) => String(v).replace('.', ',');
        const linhas = estourosEstoque.map(e => `• ${e.nome}: pedido ${fmt(e.pedida)} ${e.unidade}, disponível ${fmt(e.disponivel)} ${e.unidade}`).join('\n');
        return `Seu usuário não pode vender além do estoque disponível:\n${linhas}\n\nVocê pode SALVAR o pedido e enviá-lo quando o estoque for reposto — ou reduzir as quantidades agora.`;
    };

    // Envio sem resposta para este cliente + data: a nova tentativa passa pela trava de estoque DA TELA
    // (o estoque pode ter sido reservado pelo próprio 1º envio). O servidor reconhece a repetição antes
    // de conferir estoque e, se não for repetição, ele mesmo recusa.
    const temEnvioPendente = () => !editId
        && lerEnviosPendentes().some(p => mesmoEnvio(p, clienteId, dataEntrega, 'ENVIAR'));
    const travaEstoqueEnvio = estourosEstoque.length > 0 && !temEnvioPendente();

    // ── Local de entrega (outra loja): o que a tela decide a partir do estado ──
    const blocoLocal = operacaoLigada(localCfg) && lojaStatus === 'ok' && lojaVale(lojaCli);
    const clienteTrocadoLocal = !!editId && !!clienteOriginalRef.current && String(clienteId) !== String(clienteOriginalRef.current);
    // pedido em carga / sem permissão / já entregue: o servidor não deixa mexer — mostra só leitura e NÃO tenta gravar
    const localTravado = blocoLocal && !!editId && !clienteTrocadoLocal && !!localSalvo && localSalvo.podeEditar === false;
    const localOriginal = (editId && !clienteTrocadoLocal && localSalvo) ? localSalvo.escolha : ESCOLHA_VAZIA;
    // pedido NOVO (ou cliente trocado): nada marcado bloqueia o salvar; edição mantém o que já estava
    const localPrecisaEscolher = blocoLocal && (!editId || clienteTrocadoLocal);
    lojaStatusRef.current = lojaStatus;
    clienteIdAtualRef.current = clienteId;
    const localAEscrever = blocoLocal && !localTravado && !!localEscolha.modo && !mesmaEscolha(localEscolha, localOriginal);
    const irParaLocal = () => {
        setMostrarFormulario(true);
        setTimeout(() => { try { localBlocoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch { /* sem rolagem */ } }, 80);
    };

    // O bloco "Entregar em" acabou de aparecer (pedido novo): o que já estava digitado nos campos soltos NÃO se perde em
    // silêncio — vai para "Outro endereço", SEM marcar nada (a escolha continua sendo da pessoa).
    useEffect(() => {
        if (!blocoLocal) { blocoVistoRef.current = false; return; }
        if (blocoVistoRef.current) return;
        blocoVistoRef.current = true;
        if (editId) return;
        const t = (enderecoEntrega || '').trim();
        const l = (linkLocalizacao || '').trim();
        if (!t && !l) return;
        setLocalEscolha(e => ((e.modo || (e.texto || '').trim() || (e.link || '').trim()) ? e : { ...e, texto: t, link: l }));
        setLocalPreenchidoAntes(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [blocoLocal]);

    const handleSalvar = (statusEnvio) => {
        // Guarda contra clique duplo/duplo toque: se já tem um salvamento em andamento, ignora
        // silenciosamente a chamada extra (ref é síncrono, não espera o re-render do `saving`).
        if (savingRef.current) return;
        // Cliente que PODE ter outra loja ainda sendo conferida: não grava "sem escolha" por pressa.
        // Espera a resposta (teto de 8 s) e refaz o salvar já com o bloco "Entregar em" na tela; estourou o teto ou
        // falhou → segue como antes (o vendedor nunca fica travado).
        if (lojaStatusRef.current === 'carregando' && clienteId && operacaoLigada(cfgParaEspera) && !bypassLojaRef.current) {
            if (esperandoLocalRef.current) return;
            esperandoLocalRef.current = true;
            const clienteDoClique = clienteId;           // a espera só vale para o cliente que estava na tela no clique
            const geracao = ++esperaGeracaoRef.current;  // sair da tela / trocar de cliente invalida esta espera
            toast.loading('Conferindo o local de entrega…', { id: 'espera-local' });
            let seguiu = false;
            const seguir = () => {
                if (seguiu || geracao !== esperaGeracaoRef.current) return;
                seguiu = true;
                clearTimeout(esperaTimerRef.current);
                esperaTimerRef.current = 0;
                clearTimeout(assentaTimerRef.current);
                assentaTimerRef.current = setTimeout(() => { // deixa a tela assentar com a resposta
                    assentaTimerRef.current = 0;
                    if (geracao !== esperaGeracaoRef.current) return;
                    esperandoLocalRef.current = false;     // zera ANTES de mexer no toast
                    toast.dismiss('espera-local');
                    // saiu da tela ou trocou de cliente durante a espera: NÃO grava nada (a pessoa clica de novo se quiser)
                    if (!telaMontadaRef.current || clienteIdAtualRef.current !== clienteDoClique) return;
                    if (lojaStatusRef.current === 'carregando') bypassLojaRef.current = true;
                    // statusEnvio é o do 1º clique (Salvar/Enviar) — segue o mesmo caminho que a pessoa escolheu
                    if (handleSalvarRef.current) handleSalvarRef.current(statusEnvio);
                }, 80);
            };
            esperaTimerRef.current = setTimeout(seguir, 8000);
            Promise.resolve(lojaPromessaRef.current).then(seguir);
            return;
        }
        bypassLojaRef.current = false;
        // Cadastro a corrigir (CPF sem sobrenome com a chave ligada): o servidor recusa — avisa já, sem ir ao servidor
        // Só pedido NOVO ou ENVIAR: o servidor deixa salvar rascunho ABERTO de cliente bloqueado
        if (clienteSelecionado?.cadastroACorrigir?.bloqueia && (!editId || statusEnvio === 'ENVIAR')) {
            setCadastroBloqueio({
                clienteId: clienteSelecionado.UUID,
                clienteNome: clienteSelecionado.NomeFantasia || clienteSelecionado.Nome,
                error: clienteSelecionado.cadastroACorrigir.mensagem,
                motivos: [clienteSelecionado.cadastroACorrigir],
            });
            return;
        }
        // Bloqueio de estoque: ENVIAR não pode com item acima do disponível (salvar pode)
        if (statusEnvio === 'ENVIAR' && estourosEstoque.length > 0 && !temEnvioPendente()) {
            setErroEstoqueMsg(mensagemErroEstoque());
            return;
        }
        // Aviso de pedido duplicado — exige confirmação explícita
        if (pedidosDuplicados.length > 0 && !duplicataConfirmadaRef.current) {
            setPendingSalvarStatus(statusEnvio);
            setDuplicataAceitouResponsabilidade(false);
            setShowModalDuplicata(true);
            return;
        }

        // Bloquear venda para cliente em atraso sem permissão. Usa o MESMO campo do servidor
        // (bloqueiaVenda = carência + valor mínimo) e a mesma isenção: especial/bonificação não travam aqui
        // (a trava deles é na aprovação).
        if (inadimplenciaCliente?.bloqueiaVenda && !especial && !bonificacao) {
            const perms = user?.permissoes || {};
            if (!perms.admin && !perms.Pode_Vender_Inadimplente) {
                const selecionouAVista = condicaoSelecionada?.nomeCondicao?.toLowerCase().includes('vista');
                if (!selecionouAVista) {
                    toast.error('Venda bloqueada. Selecione a condição "à vista" para prosseguir com sua responsabilidade.', { duration: 7000, style: { maxWidth: "600px" } });
                    return;
                }
            }
        }

        if (!clienteId || itensMap.size === 0) { toast.error("Preencha cliente e adicione itens.", { duration: 6000, style: { maxWidth: "600px" } }); return; }
        if (!tipoPedido) { toast.error("Selecione o tipo de pedido (Pedido, Especial ou Bonificação).", { duration: 6000, style: { maxWidth: "600px" } }); return; }
        if (bonificacao && nfBonificacao === null) { toast.error("Responda se esta bonificação sai COM nota fiscal ou SEM nota fiscal.", { duration: 6000, style: { maxWidth: "600px" } }); return; }
        if (!condicaoPagamentoId || !condicaoSelecionada) { toast.error("Selecione uma condição de pagamento (entre as liberadas para este cliente).", { duration: 6000, style: { maxWidth: "600px" } }); return; }
        if (!dataEntrega) { toast.error("Selecione a data de entrega.", { duration: 6000, style: { maxWidth: "600px" } }); return; }

        const erroHorario = validarDataEntrega(dataEntrega);
        if (erroHorario) { toast.error(erroHorario, { duration: 6000, style: { maxWidth: "600px" } }); return; }
        // Com o bloco "Entregar em" os campos soltos de endereço não existem na tela: o link solto não pode travar o salvar
        const erroLinkEndereco = blocoLocal ? { ok: true } : validarLinkLocalizacao(linkLocalizacao);
        if (!erroLinkEndereco.ok) { toast.error(`Link da localização: ${erroLinkEndereco.erro}`, { duration: 6000, style: { maxWidth: "600px" } }); return; }
        if (blocoLocal && !localTravado) {
            if (localPrecisaEscolher && !localEscolha.modo) {
                setLocalTentou(true); irParaLocal();
                toast.error('Escolha onde entregar para salvar o pedido.', { duration: 6000, style: { maxWidth: "600px" } });
                return;
            }
            // Outro endereço sem cidade/endereço só trava quando a pessoa mexeu (um avulso antigo, intacto, não impede editar o pedido)
            if (localEscolha.modo === 'AVULSO' && localAEscrever) {
                const problemaLocal = problemaDaEscolha(localEscolha);
                if (problemaLocal) {
                    setLocalTentou(true); irParaLocal();
                    toast.error(problemaLocal, { duration: 6000, style: { maxWidth: "600px" } });
                    return;
                }
            }
        }
        if (statusEnvio === 'ENVIAR' && !canalOrigem) { toast.error("Informe o Tipo de Atendimento que resultou nesta venda.", { duration: 6000, style: { maxWidth: "600px" } }); return; }

        // Bloqueio de valor mínimo
        const valorMinimoReq = Number(condicaoSelecionada?.valorMinimo) || 0;
        const total = Array.from(itensMap.values()).reduce((acc, i) => acc + (Number(i.valorUnitario) * Number(i.quantidade)), 0);

        if (total < valorMinimoReq) {
            toast.error(`ATENÇÃO: Este pedido não atingiu o valor mínimo exigido para esta tabela/condição (R$ ${valorMinimoReq.toFixed(2).replace('.', ',')}). Adicione mais itens ou escolha outra condição.`, { duration: 6000, style: { maxWidth: "600px" } });
            return;
        }

        savingRef.current = true;
        setSaving(true);
        if (navigator.geolocation && statusEnvio === 'ENVIAR') {
            navigator.geolocation.getCurrentPosition(
                pos => salvarPedido(statusEnvio, `${pos.coords.latitude},${pos.coords.longitude}`),
                () => salvarPedido(statusEnvio, null),
                { enableHighAccuracy: true, timeout: 5000 }
            );
        } else {
            salvarPedido(statusEnvio, null);
        }
    };

    const salvarPedido = async (statusEnvio, latLng) => {
        let obsFinal = semPrefixoEncaixe(observacoes);
        if (isEncaixe) obsFinal = obsFinal ? `ENCAIXE DE ENTREGA\n${obsFinal}` : `ENCAIXE DE ENTREGA`;

        const itensLimpos = [];
        itensMap.forEach((item, pid) => {
            itensLimpos.push({
                produtoId: pid,
                quantidade: Number(item.quantidade.toString().replace(',', '.')),
                valor: Number(item.valorUnitario.toString().replace(',', '.')),
                valorBase: item.valorBase
            });
        });

        const payload = {
            clienteId, vendedorId,
            dataVenda: new Date(dataEntrega + 'T12:00:00Z').toISOString(),
            horaEntrega: horaValida(horaEntrega) ? horaEntrega : null,
            observacoes: obsFinal,
            tipoPagamento: condicaoSelecionada?.tipoPagamento,
            opcaoCondicaoPagamento: condicaoSelecionada?.opcaoCondicao,
            nomeCondicaoPagamento: condicaoSelecionada?.nomeCondicao || null,
            qtdParcelas: condicaoSelecionada?.qtdParcelas || 1,
            primeiroVencimento: null,
            intervaloDias: condicaoSelecionada?.parcelasDias || 0,
            idContaFinanceira: condicaoSelecionada?.bancoPadrao || null,
            idCategoria: null, latLng, statusEnvio,
            canalOrigem: canalOrigem || null,
            especial: !!especial,
            bonificacao: !!bonificacao,
            // Só a bonificação carrega a escolha; pedido normal e especial vão sempre false
            nfBonificacao: !!bonificacao && nfBonificacao === true,
            valorFrete: valorFrete !== '' && Number(valorFrete) > 0 ? Number(valorFrete) : null,
            itens: itensLimpos
        };

        // Só na criação: pedidos que a pessoa viu no aviso "Pedido duplicado" e confirmou.
        // O servidor usa a lista para separar repetição consciente (grava) de reenvio (não grava em dobro).
        let jaHaviaPendencia = false; // de uma tentativa anterior sem resposta
        if (!editId) {
            const vistasAgora = duplicataConfirmadaRef.current ? pedidosDuplicados.map(p => p.id) : [];
            const pendentes = lerEnviosPendentes();
            const pendente = pendentes.find(p => mesmoEnvio(p, clienteId, dataEntrega, statusEnvio));
            // Repetindo um envio sem resposta: vale o que a pessoa tinha visto ANTES da 1ª tentativa.
            // O que aparece agora no aviso pode ser o próprio pedido que chegou.
            payload.duplicatasVistas = pendente ? pendente.duplicatasVistas : vistasAgora;
            jaHaviaPendencia = !!pendente;
            // Gravado antes do envio: se o app fechar no meio, a memória já está no aparelho.
            // Nova tentativa renova o horário e mantém o que foi visto antes da 1ª.
            gravarEnviosPendentes(pendente
                ? pendentes.map(p => p === pendente ? { ...p, quando: Date.now() } : p)
                : [...pendentes, {
                    quando: Date.now(), clienteId, dataEntrega,
                    statusEnvio: statusEnvio || 'ABERTO', duplicatasVistas: vistasAgora
                }]);
        }
        // Este envio deixa de estar pendente
        const esquecerPendente = () => {
            if (editId) return;
            gravarEnviosPendentes(lerEnviosPendentes().filter(p => !mesmoEnvio(p, clienteId, dataEntrega, statusEnvio)));
        };

        setAvisoSemConfirmacao(''); // nova tentativa: some o aviso da falha anterior

        try {
            let pedidoResult;
            if (editId) pedidoResult = await pedidoService.atualizar(editId, payload);
            else pedidoResult = await pedidoService.criar(payload);
            esquecerPendente();

            // 2º passo (cliente com OUTRA LOJA): grava o local de entrega escolhido. O pedido JÁ está salvo; se isto falhar,
            // o pedido novo fica "Falta escolher o local" (aviso vermelho) e a edição mantém o local anterior.
            if (blocoLocal && localAEscrever) {
                const idLocal = pedidoResult?.id || (editId ? String(editId) : null);
                if (idLocal) {
                    try {
                        await localEntregaService.salvarDoPedido(idLocal, corpoDaEscolha(localEscolha, validarLinkLocalizacao(localEscolha.link).valor));
                    } catch (errLocal) {
                        const motivoLocal = fimDeFrase(mensagemErroLocal(errLocal, 'Erro ao gravar o local de entrega.', { pedidoSalvo: true }));
                        toast.error(editId
                            ? `O pedido JÁ está salvo; só o local de entrega não foi alterado: ${motivoLocal} O pedido continua com o local anterior.`
                            : `O pedido JÁ está salvo; só o local de entrega não foi gravado: ${motivoLocal} O pedido ficou como "Falta escolher o local". Abra o pedido em Pedidos e escolha onde entregar.`,
                        { duration: 15000, style: { maxWidth: "600px" } });
                    }
                }
            }

            // 2º passo: endereço de entrega + link. O pedido JÁ está salvo; se isto falhar, só avisa.
            // (Com o bloco "Entregar em" o endereço digitado vai pelo local de entrega, acima — estes campos soltos não existem.)
            if (!blocoLocal) try {
                const tx = enderecoEntrega.trim();
                const lk = validarLinkLocalizacao(linkLocalizacao).valor;
                const orig = enderecoOriginalRef.current;
                const idGravado = pedidoResult?.id || (editId ? String(editId) : null);
                // Trocou o cliente na edição: o servidor já apagou o endereço antigo, então o "original" não vale mais.
                // Qualquer texto/link digitado precisa ser enviado, mesmo que igual ao que havia antes.
                const clienteTrocado = !!editId && !!clienteOriginalRef.current && String(clienteId) !== String(clienteOriginalRef.current);
                const mudou = !editId || clienteTrocado ? !!(tx || lk) : (tx !== orig.texto || lk !== orig.link);
                if (mudou && idGravado) {
                    try {
                        await pedidoService.salvarEnderecoEntrega(idGravado, { enderecoEntrega: tx || null, linkLocalizacao: lk || null });
                    } catch (errEnd) {
                        const motivo = errEnd.response?.data?.error;
                        toast.error(`Pedido salvo, mas o endereço não foi gravado${motivo ? ` (${motivo})` : ''}. Abra o pedido e informe de novo.`, { duration: 10000, style: { maxWidth: "600px" } });
                    }
                }
            } catch { /* nunca derruba o fluxo do pedido já salvo */ }

            // Reenvio: o servidor reconheceu que este pedido já tinha chegado e devolveu o existente
            if (!editId && pedidoResult?.jaExistia) {
                const feito = pedidoResult.statusEnvio === 'ABERTO' ? 'salvo' : 'enviado';
                const numero = pedidoResult.numero != null ? ` (${fmtNumero(pedidoResult)})` : '';
                toast.success(`Esse pedido já tinha sido ${feito}${numero}. Nada foi gravado em dobro.`, { duration: 8000, style: { maxWidth: "600px" } });
            }

            // Falha do armazenamento aqui não pode virar "não recebemos a confirmação" de um pedido gravado
            try { localStorage.removeItem('@CAHardt:NovoPedido_Draft'); } catch { /* rascunho fica */ }
            const highlightId = pedidoResult?.id || (editId ? String(editId) : null);
            navigate('/pedidos', {
                state: {
                    highlightId,
                    especial: !!especial,
                    bonificacao: !!bonificacao,
                }
            });
        } catch (error) {
            const msg = error.response?.data?.error || "Erro ao salvar pedido.";
            const bloqueioCadastro = erroCadastroACorrigir(error);
            const httpStatus = error.response?.status;
            // 4xx só encerra a pendência criada por ESTA tentativa: numa repetição (ex.: 401 ou 400) ele nada
            // diz sobre a 1ª. Sem resposta ou 5xx, o pedido pode ter chegado: mantém.
            if (httpStatus >= 400 && httpStatus < 500 && !jaHaviaPendencia) esquecerPendente();
            // Criação sem resposta (sinal caiu) ou gateway sem retorno do servidor: o formulário e o
            // rascunho ficam como estão para a nova tentativa sair idêntica.
            if (!editId && (!error.response || [502, 503, 504].includes(httpStatus))) {
                // Quem tentou só Salvar precisa salvar de novo: "Enviar" depois de "Salvar" é outro pedido
                const enviando = statusEnvio === 'ENVIAR';
                if (telaMontadaRef.current) {
                    setAvisoSemConfirmacao(`Não recebemos a confirmação. ${enviando ? 'Envie' : 'Salve'} de novo sem alterar nada: se o pedido já chegou, não duplica.`);
                    window.scrollTo(0, 0); // o aviso fica no topo: quem enviou pelo rodapé precisa vê-lo
                } else {
                    toast.error(`O pedido pode não ter sido ${enviando ? 'enviado' : 'salvo'}. Confira a lista e ${enviando ? 'envie' : 'salve'} de novo sem alterar nada.`, { duration: 12000, style: { maxWidth: "600px" } });
                }
            } else if (bloqueioCadastro) {
                // Bloqueio de estoque vindo do servidor: popup do sistema com som de erro
                setCadastroBloqueio({ clienteNome: clienteSelecionado?.NomeFantasia || clienteSelecionado?.Nome || '', clienteId: clienteId, ...bloqueioCadastro });
            } else if (error.response?.status === 403 && msg.startsWith('Estoque insuficiente')) {
                setErroEstoqueMsg(msg);
            } else if (error.response?.status === 403 && error.response?.data?.codigo === 'SEM_GPS') {
                // Cliente sem ponto GPS: popup com atalho "Definir ponto agora"
                setGpsBloqueio({
                    clienteUuid: error.response.data.clienteId || clienteId,
                    mensagem: msg,
                    statusEnvio
                });
            } else if (error.response?.status === 403 && error.response?.data?.codigo === 'SEM_WHATSAPP') {
                // Cliente sem WhatsApp: popup com atalho "Pegar o WhatsApp agora"
                setWhatsappBloqueio({
                    clienteUuid: error.response.data.clienteId || clienteId,
                    clienteNome: error.response.data.clienteNome
                        || clienteSelecionado?.NomeFantasia || clienteSelecionado?.Nome || '',
                    mensagem: msg,
                    statusEnvio
                });
            } else {
                toast.error(msg, { duration: 6000, style: { maxWidth: "600px" } });
            }
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };
    handleSalvarRef.current = handleSalvar;

    const clientesBusca = useMemo(() => {
        if (!showClienteModal) return [];
        const raw = clienteSearchText.trim();
        const lowerSearch = chaveBusca(raw); // sem acento/caixa
        const docSearch = normalizarDoc(raw); // CPF/CNPJ digitado (com ou sem pontuação, inclui letras)
        return clientes.filter(c =>
            !raw ||
            chaveBusca(c.Nome).includes(lowerSearch) ||          // razão social
            chaveBusca(c.NomeFantasia).includes(lowerSearch) ||  // nome fantasia
            (docSearch && normalizarDoc(c.Documento).includes(docSearch))
        );
    }, [clientes, clienteSearchText, showClienteModal]);

    // Otimização: Cachear as listas de produtos (só recalcula quando necessário)
    const { produtosJaComprados, produtosComPromoNaoComprados, produtosOutros } = useMemo(() => {
        const termoBusca = chaveBusca(produtoSearch); // sem acento/caixa: "pao" acha "Pão"
        const filtrados = produtos.filter(p => {
            if (!termoBusca) return true;
            return (p.nome && chaveBusca(p.nome).includes(termoBusca))
                || (p.codigo && chaveBusca(p.codigo).includes(termoBusca));
        });

        const historicoPorData = Array.from(historicoMap.entries())
            .sort((a, b) => new Date(b[1].ultimaCompra) - new Date(a[1].ultimaCompra));

        // Apenas produtos do histórico de compras (sem incluir itensMap para evitar que itens pulem de seção)
        const jaCompradosIds = new Set(historicoPorData.map(([pid]) => pid));

        const jaC = [];
        const promoC = [];
        const outC = [];

        // Adiciona itens que estão no histórico ou no carrinho ativo (itensMap)
        jaCompradosIds.forEach(pid => {
            const prod = filtrados.find(p => p.id === pid);
            if (prod) {
                const hist = historicoMap.get(pid) || null;
                jaC.push({ ...prod, hist });
            }
        });

        filtrados
            .filter(p => !jaCompradosIds.has(p.id))
            .sort((a, b) => (a.nome || '').localeCompare(b.nome || ''))
            .forEach(p => {
                if (promocoesMap.has(p.id)) {
                    promoC.push({ ...p, hist: null });
                } else {
                    outC.push({ ...p, hist: null });
                }
            });

        return {
            produtosJaComprados: jaC,
            produtosComPromoNaoComprados: promoC,
            produtosOutros: outC
        };
    }, [produtos, produtoSearch, historicoMap, promocoesMap, itensMap]);

    const handleExcluir = async () => {
        if (!editId) return;
        if (!window.confirm("Tem certeza que deseja excluir permanentemente este rascunho?")) return;
        setSaving(true);
        try {
            await pedidoService.excluir(editId);
            localStorage.removeItem('@CAHardt:NovoPedido_Draft');
            navigate('/rotas');
        } catch (error) {
            toast.error(error.response?.data?.error || "Erro ao excluir o pedido.", { duration: 6000, style: { maxWidth: "600px" } });
        } finally {
            setSaving(false);
        }
    };

    if (loading) return (
        <div className="min-h-screen bg-gray-50 flex items-center justify-center gap-2">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
            <p className="text-sm text-gray-500">Carregando…</p>
        </div>
    );

    const vTotal = Array.from(itensMap.values()).reduce(
        (acc, i) => acc + (Number(i.valorUnitario) * Number(i.quantidade)), 0
    );

    // Speech recognition para observações
    const toggleMicrophone = () => {
        if (isListening) {
            if (recognitionRef.current) recognitionRef.current.stop();
            recognitionRef.current = null;
            setIsListening(false);
            return;
        }
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
            toast.error('Reconhecimento de voz não suportado neste navegador/dispositivo.');
            return;
        }
        const recognition = new SpeechRecognition();
        recognition.lang = 'pt-BR';
        recognition.continuous = true;
        recognition.interimResults = true;
        originalTextRef.current = observacoes;
        recognition.onstart = () => setIsListening(true);
        recognition.onresult = (event) => {
            let finalTranscript = '';
            let interimTranscript = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const transcript = event.results[i][0].transcript;
                if (event.results[i].isFinal) {
                    finalTranscript += transcript + ' ';
                } else {
                    interimTranscript += transcript;
                }
            }
            const updatedBase = (originalTextRef.current + ' ' + finalTranscript).replace(/\s+/g, ' ').trim();
            setObservacoes((updatedBase + ' ' + interimTranscript).trim());
            if (finalTranscript !== '') {
                originalTextRef.current = updatedBase;
            }
        };
        recognition.onerror = (event) => {
            if (event.error !== 'aborted') toast.error('Grave de mais perto ou verifique sua conexão.');
            setIsListening(false);
        };
        recognition.onend = () => { recognitionRef.current = null; setIsListening(false); };
        recognitionRef.current = recognition;
        try { recognition.start(); } catch (e) { console.error(e); }
    };

    const renderProdutoRow = (produto) => {
        const item = itensMap.get(produto.id);
        const qtd = item?.quantidade || 0;
        const valor = item?.valorUnitario;
        const hist = produto.hist;
        const promo = promocoesMap.get(produto.id);
        const expandido = expandidosProduto.has(produto.id);
        const temExpand = !!hist || !!promo; // expandível se tem histórico ou promoção

        // Imagem principal do produto
        const imgUrl = produto.imagens && produto.imagens.length > 0
            ? `${API_URL}${produto.imagens[0].url}`
            : null;

        const toggleExpand = () => {
            if (!temExpand) return;
            setExpandidosProduto(prev => {
                const n = new Set(prev);
                n.has(produto.id) ? n.delete(produto.id) : n.add(produto.id);
                return n;
            });
        };

        return (
            <div className={`border-b border-gray-100 ${qtd > 0 ? 'bg-blue-50/40' : 'bg-white'}`}>
                {/* Linha principal — clicável para expandir histórico nos Já Comprados */}
                <div
                    className={`flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2 ${temExpand ? 'cursor-pointer active:bg-gray-50' : ''}`}
                    onClick={toggleExpand}
                >
                    <div className="flex items-start sm:items-center gap-3 flex-1 min-w-0">
                        {/* Foto do produto */}
                        <div className="w-12 h-12 rounded overflow-hidden bg-gray-100 shrink-0 border border-gray-200">
                            {imgUrl ? (
                                <img src={imgUrl} alt={produto.nome} className="w-full h-full object-cover" />
                            ) : (
                                <div className="w-full h-full flex items-center justify-center">
                                    <Package className="h-5 w-5 text-gray-300" />
                                </div>
                            )}
                        </div>

                        {/* Info do produto */}
                        <div className="flex-1 min-w-0">
                            <div className="text-sm font-semibold text-gray-800 leading-tight line-clamp-2">{produto.nome}</div>
                            {hist && hist.compras && hist.compras.length > 0 && (
                                <div className="text-[11px] text-gray-500 mt-0.5">
                                    Última vez: {hist.compras[0].quantidade}{produto.unidade || 'un'} em {fmtData(hist.compras[0].data)}
                                </div>
                            )}
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                                {/* Tag de Promoção */}
                                {(() => {
                                    if (!promo) return null;

                                    const acrescimo = condicaoSelecionada ? Number(condicaoSelecionada.acrescimoPreco) : 0;
                                    const precoPromoComTabela = Number(promo.precoPromocional) * (1 + acrescimo / 100);

                                    if (promo.tipo === 'CONDICIONAL') {
                                        const liberada = checkPromoLiberada(promo, itensMap);
                                        if (!liberada) return (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 border border-dashed border-gray-300 flex items-center gap-1">
                                                <Tag className="h-3 w-3" /> P. Cond.
                                            </span>
                                        );
                                    }
                                    return (
                                        <span className="text-[10px] sm:text-xs px-1.5 py-0.5 rounded-full bg-green-100 text-green-700 border border-green-300 font-semibold flex items-center gap-1">
                                            <Tag className="h-3 w-3" /> R$ {precoPromoComTabela.toFixed(2).replace('.', ',')}
                                        </span>
                                    );
                                })()}

                                {/* Preço / input de preço */}
                                {qtd > 0 ? (
                                    <div className="flex items-center gap-1">
                                        {item && (Number(item.valorBase) > Number(item.valorUnitario) || promo) && (
                                            <span className="text-[10px] sm:text-xs text-gray-400 line-through mr-1">
                                                R$ {Number(item.valorBase).toFixed(2).replace('.', ',')}
                                            </span>
                                        )}
                                        <span className="text-xs font-bold text-blue-700" onClick={e => e.stopPropagation()}>
                                            <CampoNumero
                                                min="0" step="any"
                                                className="w-[60px] sm:w-[72px] border border-blue-300 bg-white text-blue-800 rounded px-1.5 py-0.5 text-xs font-bold text-center"
                                                value={valor}
                                                onFocus={e => e.target.select()}
                                                onChange={e => setValorUnitario(produto.id, e.target.value)}
                                                onBlur={() => verificarTravaValorUnitario(produto.id)}
                                                onKeyDown={e => { if (e.key === 'Enter') { e.target.blur(); } }}
                                            />
                                        </span>
                                    </div>
                                ) : (
                                    (() => {
                                        const acrescimoTabela = condicaoSelecionada ? Number(condicaoSelecionada.acrescimoPreco) : 0;
                                        const regras = (especial && condicaoSelecionada?.regrasCategoria) || [];
                                        const regraCategoria = especial && produto.categoria ? regras.find(r => r.categoria === produto.categoria) : null;
                                        let precoExibido;
                                        if (regraCategoria) {
                                            const base = regraCategoria.precoBase === 'custoMedio' ? (Number(produto.custoManual) || Number(produto.valorVenda) || 0) : (Number(produto.valorVenda) || 0);
                                            precoExibido = base * (1 + (Number(regraCategoria.acrescimo) || 0) / 100);
                                        } else {
                                            precoExibido = Number(produto.valorVenda || 0) * (1 + acrescimoTabela / 100);
                                        }
                                        return (
                                            <span className="text-xs font-bold text-orange-600 border border-orange-200 bg-orange-50 px-1 rounded">
                                                R$ {precoExibido.toFixed(2).replace('.', ',')}
                                            </span>
                                        );
                                    })()
                                )}
                                {/* Flex badge */}
                                {qtd > 0 && item && (
                                    <span className={`text-[10px] font-semibold px-1 py-0 rounded ${item.flexUnitario >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                        {item.flexUnitario >= 0 ? '+' : ''}{item.flexUnitario.toFixed(2)}
                                    </span>
                                )}
                                {/* Abaixo do custo médio */}
                                {qtd > 0 && item?.abaixoCustoMedio && (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-600 text-white animate-pulse">
                                        ABAIXO CM
                                    </span>
                                )}
                                {/* Peso */}
                                {produto.pesoLiquido > 0 && (
                                    <span className="text-[10px] sm:text-xs text-gray-400 font-medium">{Number(produto.pesoLiquido) < 1 ? `${Math.round(Number(produto.pesoLiquido) * 1000)}g` : `${Number(produto.pesoLiquido).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}kg`}</span>
                                )}
                                {/* Estoque */}
                                <span className={`text-[10px] sm:text-xs font-semibold ${Number(produto.estoqueDisponivel) > 0 ? 'text-green-600' : 'text-red-500'}`}>
                                    Est: {Number(produto.estoqueDisponivel || 0).toFixed(0)} {produto.unidade || 'un'}
                                </span>
                                {/* Bloqueio de venda sem estoque: item passou do disponível */}
                                {qtd > 0 && estourosEstoque.some(e => e.pid === produto.id) && (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-200 uppercase">
                                        Sem estoque p/ enviar
                                    </span>
                                )}
                            </div>
                        </div>
                        {/* Chevron (Desktop/Tablet) */}
                        <div className="hidden sm:flex text-gray-400 ml-auto shrink-0 self-center pl-2">
                            {temExpand && (expandido ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />)}
                        </div>
                    </div>

                    {/* Controles de quantidade (E Chevron Mobile) */}
                    <div className="flex items-center justify-between sm:justify-end gap-2 mt-1 sm:mt-0 pt-2 sm:pt-0 border-t sm:border-0 border-gray-100" onClick={e => e.stopPropagation()}>
                        <div className="flex sm:hidden text-gray-400 pl-1">
                            {temExpand && (expandido ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />)}
                        </div>
                        <div className="flex items-center gap-1 shrink-0 ml-auto">
                            {qtd > 0 && (
                                <button
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => {
                                        const step = produtoPermiteFracao(produto, especial) ? 0.1 : 1;
                                        const next = Math.round((qtd - step) * 1000) / 1000;
                                        setQuantidade(produto.id, next > 0 ? next : 0);
                                    }}
                                    className="w-8 h-8 flex items-center justify-center rounded-md bg-red-100 text-red-600 active:bg-red-200"
                                >
                                    <Minus className="h-4 w-4" />
                                </button>
                            )}
                            {qtd > 0 && (
                                <QuantidadeInput
                                    value={qtd}
                                    permiteFracao={produtoPermiteFracao(produto, especial)}
                                    onChange={v => setQuantidade(produto.id, v)}
                                    onEnterFoco={() => { if (temTecladoFisico()) searchInputRef.current?.focus(); }}
                                />
                            )}
                            <button
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => {
                                    const eraNovoNoCarrinho = qtd === 0;
                                    setQuantidade(produto.id, qtd + 1);
                                    // Item novo adicionado: devolve o foco pra busca, pro vendedor já procurar o próximo produto
                                    // (só em desktop/mouse — no celular/iPad isso abre o teclado e rola a tela pro topo)
                                    if (eraNovoNoCarrinho && temTecladoFisico()) searchInputRef.current?.focus();
                                }}
                                className="w-8 h-8 flex items-center justify-center rounded-md bg-blue-600 text-white active:bg-blue-700 shadow-sm"
                            >
                                <Plus className="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Painel de Promoção expansível */}
                {expandido && promo && (() => {
                    const acrescimo = condicaoSelecionada ? Number(condicaoSelecionada.acrescimoPreco) : 0;
                    const precoPromoComTabela = Number(promo.precoPromocional) * (1 + acrescimo / 100);
                    // Revaliar para mostrar status atual
                    let liberada = true;
                    if (promo.tipo === 'CONDICIONAL') {
                        const itensList = Array.from(itensMap.entries()).map(([pid, it]) => ({ produtoId: pid, quantidade: it.quantidade }));
                        const valorTotal = Array.from(itensMap.values()).reduce((s, it) => s + it.valorUnitario * it.quantidade, 0);
                        liberada = promo.grupos?.some(grupo =>
                            grupo.condicoes?.every(cond => {
                                if (cond.tipo === 'PRODUTO_QUANTIDADE') {
                                    const found = itensList.find(i => i.produtoId === cond.produtoId);
                                    return found && Number(found.quantidade) >= Number(cond.quantidadeMinima);
                                }
                                if (cond.tipo === 'VALOR_TOTAL') return valorTotal >= Number(cond.valorMinimo);
                                return false;
                            })
                        );
                    }
                    return (
                        <div className="pl-14 pr-3 pb-2 pt-1.5 bg-green-50/70 border-t border-green-100">
                            <div className="flex items-center gap-2 mb-1">
                                <Tag className="h-3.5 w-3.5 text-green-600" />
                                <span className="text-xs font-bold text-green-700">{promo.nome}</span>
                                <span className={`text-xs px-1.5 py-0 rounded-full font-medium ml-auto ${promo.tipo === 'SIMPLES' ? 'bg-blue-100 text-blue-700' : liberada ? 'bg-green-200 text-green-800' : 'bg-orange-100 text-orange-700'
                                    }`}>
                                    {promo.tipo === 'SIMPLES' ? 'SIMPLES' : liberada ? '✓ LIBERADA' : 'CONDICIONAL'}
                                </span>
                            </div>
                            <div className="flex items-center gap-3 text-xs">
                                <span className="text-gray-500">Preço promo:</span>
                                <span className="font-bold text-green-700">R$ {precoPromoComTabela.toFixed(2).replace('.', ',')}</span>
                                {acrescimo > 0 && <span className="text-gray-400">(base R$ {Number(promo.precoPromocional).toFixed(2)} + {acrescimo}%)</span>}
                                <span className="text-gray-400 ml-auto">{new Date(promo.dataInicio).toLocaleDateString('pt-BR')} → {new Date(promo.dataFim).toLocaleDateString('pt-BR')}</span>
                            </div>
                            {promo.tipo === 'CONDICIONAL' && promo.grupos?.map((g, gi) => (
                                <div key={g.id}>
                                    {/* OU entre grupos */}
                                    {gi > 0 && (
                                        <div className="text-center text-xs font-bold text-orange-500 my-0.5">— OU —</div>
                                    )}
                                    <div className="mt-1 text-xs bg-white/70 border border-green-100 rounded px-2 py-1.5 space-y-1">
                                        {g.condicoes?.map((c, ci) => {
                                            const nomeProd = c.tipo === 'PRODUTO_QUANTIDADE'
                                                ? (produtos.find(p => p.id === c.produtoId)?.nome || c.produtoId)
                                                : null;
                                            // Condição já atingida? (✓ verde / círculo cinza)
                                            const cumprida = c.tipo === 'PRODUTO_QUANTIDADE'
                                                ? Number(itensMap.get(c.produtoId)?.quantidade || 0) >= Number(c.quantidadeMinima)
                                                : vTotal >= Number(c.valorMinimo);
                                            const StatusIcon = cumprida
                                                ? <CheckCircle className="h-3.5 w-3.5 text-green-600 shrink-0" />
                                                : <span className="h-3.5 w-3.5 rounded-full border border-gray-300 shrink-0" />;
                                            return (
                                                <div key={c.id}>
                                                    {/* E entre condições do mesmo grupo */}
                                                    {ci > 0 && (
                                                        <div className="text-xs text-center text-gray-400 font-semibold py-0.5">E</div>
                                                    )}
                                                    {c.tipo === 'PRODUTO_QUANTIDADE' ? (
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="flex items-center gap-1.5 min-w-0">{StatusIcon}<span className="text-gray-700 font-medium truncate">{nomeProd}</span></span>
                                                            <span className={`font-bold shrink-0 ${cumprida ? 'text-green-700' : 'text-purple-700'}`}>≥ {c.quantidadeMinima} un</span>
                                                        </div>
                                                    ) : (
                                                        <div className="flex items-center justify-between gap-2">
                                                            <span className="flex items-center gap-1.5 min-w-0">{StatusIcon}<span className="text-gray-700 font-medium">Valor do pedido</span></span>
                                                            <span className={`font-bold shrink-0 ${cumprida ? 'text-green-700' : 'text-purple-700'}`}>≥ R$ {Number(c.valorMinimo).toFixed(2).replace('.', ',')}</span>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}

                        </div>
                    );
                })()}

                {/* Histórico de compras expansível */}
                {expandido && hist && hist.compras && hist.compras.length > 0 && (
                    <div className="pl-16 pr-3 pb-2 bg-amber-50/60 border-t border-amber-100">
                        <table className="w-full text-xs mt-1.5">
                            <thead>
                                <tr className="text-gray-500">
                                    <th className="text-left font-medium pb-1">Pedido</th>
                                    <th className="text-center font-medium pb-1">Qtde</th>
                                    <th className="text-right font-medium pb-1">R$ Un</th>
                                    <th className="text-right font-medium pb-1">Data</th>
                                </tr>
                            </thead>
                            <tbody>
                                {hist.compras.map((c, i) => (
                                    <tr key={i} className="border-t border-amber-100">
                                        <td className="py-0.5 text-gray-600">#{c.numero || '-'}</td>
                                        <td className="py-0.5 text-center font-semibold text-gray-800">{c.quantidade}</td>
                                        <td className="py-0.5 text-right font-semibold text-gray-800">{Number(c.valor).toFixed(2).replace('.', ',')}</td>
                                        <td className="py-0.5 text-right text-gray-500">{fmtData(c.data)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        );
    };

    // ── Bonificação com/sem nota fiscal ──
    // A aptidão fiscal do cliente vem PRONTA do backend (`cliente.fiscalApto`). A regra de
    // "o que falta no cadastro" NÃO é reimplementada aqui — a tela só lê e mostra.
    const fiscalApto = clienteSelecionado?.fiscalApto;
    // Backend antigo (sem o campo) não pode travar o vendedor: só bloqueia quando o
    // servidor diz explicitamente que este cliente NÃO está apto a receber nota.
    const clienteAptoNf = !(fiscalApto && fiscalApto.ok === false);
    const faltandoNf = (Array.isArray(fiscalApto?.faltando) && fiscalApto.faltando.length > 0)
        ? fiscalApto.faltando.join(', ')
        : 'CNPJ/CPF e endereço completo';
    // Pergunta obrigatória: enquanto não responder, o fechamento fica travado
    const faltaEscolherNf = bonificacao && nfBonificacao === null;
    const TITULO_TRAVA_NF = 'Responda antes: esta bonificação sai com nota fiscal ou sem nota fiscal?';

    // Há um envio sem resposta que combine com o aviso de duplicado aberto? (pelo botão laranja não há ação escolhida)
    const avisarPendenteNaDuplicata = showModalDuplicata && !editId && lerEnviosPendentes().some(p =>
        mesmoEnvio(p, clienteId, dataEntrega, pendingSalvarStatus || p.statusEnvio));

    return (
        <div className="bg-gray-50 min-h-screen flex flex-col">
            {/* ===== HEADER COMPACTO ===== */}
            <div className="bg-white border-b border-gray-200 shadow-sm sticky top-0 z-20">
                <div className="flex items-center justify-between px-3 py-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                        <button
                            onClick={() => {
                                localStorage.removeItem('@CAHardt:NovoPedido_Draft');
                                navigate(-1);
                            }}
                            className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100 flex-shrink-0"
                        >
                            <ArrowLeft className="h-5 w-5" />
                        </button>
                        <h1 className="text-sm font-bold text-gray-900 truncate">
                            {editId ? 'Editar Pedido' : bonificacao ? 'Nova Bonificação' : especial ? 'Novo Especial' : 'Novo Pedido'}
                        </h1>
                        {isEncaixe && (
                            <span className="bg-amber-100 text-amber-700 text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0">ENCAIXE</span>
                        )}
                        {bonificacao && (
                            <span className="bg-green-100 text-green-700 text-xs font-bold px-2 py-0.5 rounded-full flex-shrink-0">BONIFICAÇÃO</span>
                        )}
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                        {editId && (
                            <button onClick={handleExcluir} className="p-1.5 text-red-400 hover:text-red-600 rounded-lg hover:bg-red-50">
                                <Trash2 className="h-4 w-4" />
                            </button>
                        )}
                        <button onClick={() => handleSalvar('ABERTO')}
                            disabled={saving}
                            className={`px-3 py-1.5 font-bold text-xs border rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${travaEstoqueEnvio ? 'animate-pulse bg-amber-100 border-amber-400 text-amber-800' : 'text-primary border-primary/30 hover:bg-blue-50'}`}
                            title={travaEstoqueEnvio ? 'Há itens sem estoque — salve o pedido para enviar depois' : undefined}>
                            {saving ? 'Salvando...' : 'Salvar'}
                        </button>
                    </div>
                </div>

                {/* Barra flex */}
                <div className={`px-4 py-1 flex justify-between items-center text-xs font-bold text-white ${bonificacao ? 'bg-green-700' : flexTotal >= 0 ? 'bg-green-600' : 'bg-red-600'}`}>
                    <span>{bonificacao ? 'Bonificação' : `Flex: ${flexTotal > 0 ? '+' : ''}${flexTotal.toFixed(2).replace('.', ',')}`}</span>
                    <span className="font-normal opacity-80">
                        {itensMap.size} {itensMap.size === 1 ? 'item' : 'itens'} · Total: R$ {bonificacao ? '0,00' : vTotal.toFixed(2).replace('.', ',')}
                    </span>
                </div>
            </div>

            {/* Criação sem confirmação: no fluxo da página, abaixo do topo. Não cobre "Salvar" nem
                "Fechar pedido" e não fica atrás do Luke, que mora no canto de baixo */}
            {avisoSemConfirmacao && (
                <div role="alert" data-aviso="sem-confirmacao" className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-md pl-3 mx-3 mt-3 lg:mx-4 lg:mb-0">
                    <AlertCircle className="h-5 w-5 shrink-0 mt-3" />
                    <span className="flex-1 min-w-0 py-3 text-sm font-semibold leading-snug">{avisoSemConfirmacao}</span>
                    <button type="button" onClick={() => setAvisoSemConfirmacao('')} aria-label="Fechar aviso"
                        className="shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center">
                        <X className="h-4 w-4" />
                    </button>
                </div>
            )}

            {/* ===== CORPO: 2 colunas no desktop (formulário+produtos | carrinho) ===== */}
            <div className="flex-1 flex flex-col min-h-0 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-4 lg:px-4 lg:py-4 lg:items-start">
            {/* COLUNA ESQUERDA — display:contents no mobile (não muda nada); vira coluna no desktop */}
            <div className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0">
            {/* ===== FORMULÁRIO (cliente + etapas sequenciais) ===== */}
            <div className="bg-white shadow-sm lg:rounded-xl lg:border lg:border-gray-200">
                {/* Campo cliente — abre info (read-only) se já selecionado, busca se não */}
                <div className="px-3 py-3 border-b border-gray-100 bg-white">
                    <button
                        className="w-full relative flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 active:bg-gray-100 transition-colors text-left"
                        onClick={() => {
                            if (clienteId && clienteSelecionado) {
                                setShowClientePopup(true);
                            } else {
                                setShowClienteModal(true);
                            }
                        }}
                    >
                        <div className="flex items-center gap-2 overflow-hidden">
                            <User className="h-5 w-5 text-gray-500 shrink-0" />
                            {clienteId && clienteSelecionado ? (
                                <>
                                    <div className="min-w-0 flex flex-col">
                                        <span className="text-[14px] font-bold text-gray-900 truncate tracking-tight leading-tight pt-0.5">
                                            {clienteSelecionado.Documento ? `${normalizarDoc(clienteSelecionado.Documento).slice(-6)} ` : ''}
                                            {nomeVenda(clienteSelecionado, clienteSearchText).principal}
                                        </span>
                                        {nomeVenda(clienteSelecionado).secundario && (
                                            <span className="text-[11px] text-gray-600 truncate leading-tight">{nomeVenda(clienteSelecionado).secundario}</span>
                                        )}
                                    </div>
                                </>
                            ) : (
                                <span className="text-[14px] font-semibold text-gray-400 tracking-tight leading-tight pt-0.5">
                                    Toque p/ buscar cliente...
                                </span>
                            )}
                        </div>
                    </button>
                </div>

                {clienteId && inadimplenciaCliente?.bloqueiaVenda && (especial || bonificacao) && (
                    <div className="mx-3 mt-1 mb-1 px-3 py-2.5 rounded-lg border flex items-start gap-2.5 text-sm bg-amber-50 border-amber-300 text-amber-900">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <div>
                            <p className="font-semibold leading-tight">
                                Cliente com {Number(inadimplenciaCliente.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em atraso
                            </p>
                            <p className="text-xs mt-0.5 opacity-80">O pedido pode ser lançado, mas só um responsável consegue aprová-lo</p>
                        </div>
                    </div>
                )}

                {/* Em atraso, mas dentro da carência / abaixo do mínimo: só informa (não trava) */}
                {clienteId && inadimplenciaCliente?.inadimplente && !inadimplenciaCliente?.bloqueiaVenda && (
                    <div className="mx-3 mt-1 mb-1 px-3 py-2.5 rounded-lg border flex items-start gap-2.5 text-sm bg-amber-50 border-amber-300 text-amber-900">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <div>
                            <p className="font-semibold leading-tight">
                                Cliente com {Number(inadimplenciaCliente.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em atraso
                            </p>
                            <p className="text-xs mt-0.5 opacity-80">Dentro da carência ou abaixo do valor mínimo · Não bloqueia a venda</p>
                        </div>
                    </div>
                )}

                {/* A confirmar: Pix/cartão apontado na entrega, escritório conferindo (não bloqueia) */}
                {clienteId && inadimplenciaCliente?.aConfirmar && (
                    <div className="mx-3 mt-1 mb-1 px-3 py-2.5 rounded-lg border flex items-start gap-2.5 text-sm bg-amber-50 border-amber-300 text-amber-900">
                        <Clock className="h-4 w-4 shrink-0 mt-0.5" />
                        <div>
                            <p className="font-semibold leading-tight">
                                Cliente com {Number(inadimplenciaCliente.aConfirmar.valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} a confirmar
                                {' '}— {rotuloFormaAConfirmar(inadimplenciaCliente.aConfirmar.forma) || 'Pagamento'} apontado na entrega{inadimplenciaCliente.aConfirmar.dias != null ? ` há ${inadimplenciaCliente.aConfirmar.dias} dias` : ''}
                            </p>
                            <p className="text-xs mt-0.5 opacity-80">Não bloqueia a venda · o escritório está conferindo a conciliação</p>
                        </div>
                    </div>
                )}

                {/* Banner de inadimplência (venda bloqueada para quem não tem permissão) */}
                {clienteId && inadimplenciaCliente?.bloqueiaVenda && !especial && !bonificacao && (() => {
                    const perms = user?.permissoes || {};
                    const podeVender = perms.admin || perms.Pode_Vender_Inadimplente;
                    const totalFormatado = Number(inadimplenciaCliente.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                    const temAVista = condicoesPermitidas.some(c => c.nomeCondicao?.toLowerCase().includes('vista'));
                    const selecionouAVista = condicaoSelecionada?.nomeCondicao?.toLowerCase().includes('vista');

                    let cor, titulo, subtitulo;
                    if (podeVender) {
                        cor = 'bg-orange-50 border-orange-300 text-orange-800';
                        titulo = `Cliente com ${totalFormatado} em atraso — você será registrado como responsável`;
                        subtitulo = `${inadimplenciaCliente.parcelasVencidas} parcela${inadimplenciaCliente.parcelasVencidas !== 1 ? 's' : ''} vencida${inadimplenciaCliente.parcelasVencidas !== 1 ? 's' : ''} sem pagamento`;
                    } else if (!temAVista) {
                        cor = 'bg-red-50 border-red-300 text-red-800';
                        titulo = `Venda bloqueada — cliente com ${totalFormatado} em atraso`;
                        subtitulo = `${inadimplenciaCliente.parcelasVencidas} parcela${inadimplenciaCliente.parcelasVencidas !== 1 ? 's' : ''} vencida${inadimplenciaCliente.parcelasVencidas !== 1 ? 's' : ''} sem pagamento · Contate um administrador para obter permissão`;
                    } else if (selecionouAVista) {
                        cor = 'bg-orange-50 border-orange-300 text-orange-800';
                        titulo = `Cliente com ${totalFormatado} em atraso — você será registrado como responsável`;
                        subtitulo = `Venda à vista autorizada com sua responsabilidade`;
                    } else {
                        cor = 'bg-red-50 border-red-300 text-red-800';
                        titulo = `Venda bloqueada — cliente com ${totalFormatado} em atraso`;
                        subtitulo = `Selecione a condição "à vista" para prosseguir com sua responsabilidade`;
                    }

                    return (
                        <div className={`mx-3 mt-1 mb-1 px-3 py-2.5 rounded-lg border flex items-start gap-2.5 text-sm ${cor}`}>
                            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                            <div>
                                <p className="font-semibold leading-tight">{titulo}</p>
                                <p className="text-xs mt-0.5 opacity-80">{subtitulo}</p>
                            </div>
                        </div>
                    );
                })()}

                {/* Cadastro a corrigir: vermelho = bloqueia pedido; âmbar = só aviso discreto */}
                {clienteId && clienteSelecionado?.cadastroACorrigir && (
                    clienteSelecionado.cadastroACorrigir.bloqueia ? (
                        <div data-aviso-cadastro="vermelho" className="mx-3 mt-1 mb-1 px-3 py-2.5 rounded-lg border bg-red-50 border-red-300 text-red-800 flex flex-col sm:flex-row sm:items-center gap-2 text-sm">
                            <div className="flex items-start gap-2.5 flex-1 min-w-0">
                                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                                <div>
                                    <p className="font-semibold leading-tight">Corrigir cadastro: este cliente está bloqueado para novos pedidos</p>
                                    <p className="text-xs mt-0.5 opacity-90">{clienteSelecionado.cadastroACorrigir.mensagem || 'O nome precisa ter nome e sobrenome.'}</p>
                                </div>
                            </div>
                            <button type="button" onClick={() => navigate(`/clientes/${clienteSelecionado.UUID}`)}
                                className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-full bg-white border border-current text-sm font-semibold shrink-0">
                                Corrigir cadastro
                            </button>
                        </div>
                    ) : (
                        <div data-aviso-cadastro="ambar" className="mx-3 mt-1 mb-1 px-3 py-1.5 rounded-lg border bg-amber-50 border-amber-200 text-amber-800 flex items-start gap-2 text-xs">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{clienteSelecionado.cadastroACorrigir.mensagem || 'Cadastro com nome a corrigir.'} <button type="button" onClick={() => navigate(`/clientes/${clienteSelecionado.UUID}`)} className="underline font-semibold">Abrir ficha</button></span>
                        </div>
                    )
                )}

                {/* Aviso amigável: cliente sem WhatsApp. NÃO bloqueia — quem bloqueia é o
                    servidor no ENVIAR. Só aparece com a exigência LIGADA (o módulo nasce
                    desligado; o dono liga quando quiser, sem deploy). O número já vem na
                    listagem: nenhuma chamada extra por cliente. */}
                {exigeWhatsapp && clienteId && clienteSelecionado && !numeroWhatsappValido(clienteSelecionado.Telefone_Celular) && !avisoWhatsappDismissed && (
                    <AvisoWhatsappFaltante
                        nomeCliente={clienteSelecionado.NomeFantasia || clienteSelecionado.Nome}
                        onPegarAgora={() => setWhatsappModalAberto(true)}
                        onDispensar={() => setAvisoWhatsappDismissed(true)}
                    />
                )}

                {/* Etapas sequenciais — cada uma só aparece após a anterior estar preenchida */}
                {clienteId && (
                    <>
                        {/* Resumo compacto (quando formulário recolhido e tudo preenchido) */}
                        {!mostrarFormulario && tipoPedido && condicaoPagamentoId && canalOrigem && (
                            <button
                                className="w-full flex items-center justify-between px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-50"
                                onClick={() => setMostrarFormulario(true)}
                            >
                                <span className="flex items-center gap-2">
                                    <Calendar className="h-3.5 w-3.5" />
                                    <span>{dataEntrega.split('-').reverse().join('/')}</span>
                                    <span className="text-gray-300">·</span>
                                    <span className="font-semibold text-gray-700 truncate max-w-[150px]">
                                        {condicaoSelecionada?.nomeCondicao || 'Sem condição'}
                                    </span>
                                    {condicaoSelecionada && <span className="text-gray-400">({condicaoSelecionada.acrescimoPreco}%)</span>}
                                    <span className="text-gray-300">·</span>
                                    <span className="text-gray-600">{TIPOS_ATENDIMENTO.find(t => t.value === canalOrigem)?.label}</span>
                                </span>
                                <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                        )}

                        {/* Formulário expandido com etapas */}
                        {mostrarFormulario && (
                            <div className={`px-3 pt-1 space-y-3 border-t border-gray-100 lg:pb-4 ${itensMap.size > 0 ? 'pb-36' : 'pb-3'}`}>

                                {/* ── ETAPA 1: Tipo de Pedido ── */}
                                <div className="pt-2">
                                    <label className="text-xs text-gray-500 font-medium mb-1.5 block">Tipo de Pedido *</label>
                                    <div className="flex gap-2">
                                        {/* Pedido Normal — sempre visível */}
                                        <button
                                            type="button"
                                            className={`flex-1 px-3 py-2.5 rounded-md text-xs font-bold border transition-colors ${tipoPedido === 'PEDIDO' ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'}`}
                                            onClick={async () => {
                                                tipoAutoDoClienteRef.current = null;
                                                setTipoPedido('PEDIDO');
                                                setEspecial(false);
                                                setBonificacao(false);
                                                setNfBonificacao(null);
                                                setCondicaoPagamentoId('');
                                                setCondicaoSelecionada(null);
                                                await recarregarProdutos(categoriasNormalRef.current);
                                            }}
                                        >
                                            Pedido
                                        </button>

                                        {/* Especial — só se tem permissão */}
                                        {(user?.permissoes?.Pode_Criar_Especial || user?.permissoes?.admin) && (
                                            <button
                                                type="button"
                                                className={`flex-1 px-3 py-2.5 rounded-md text-xs font-bold border transition-colors ${tipoPedido === 'ESPECIAL' ? 'bg-purple-600 text-white border-purple-600 shadow-sm' : 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'}`}
                                                onClick={async () => {
                                                    tipoAutoDoClienteRef.current = null;
                                                setTipoPedido('ESPECIAL');
                                                    setEspecial(true);
                                                    setBonificacao(false);
                                                    setNfBonificacao(null);
                                                    setCondicaoPagamentoId('');
                                                    setCondicaoSelecionada(null);
                                                    setProdutos([]);
                                                }}
                                            >
                                                Especial
                                            </button>
                                        )}

                                        {/* Bonificação — só se tem permissão */}
                                        {(user?.permissoes?.Pode_Criar_Bonificacao || user?.permissoes?.admin) && (
                                            <button
                                                type="button"
                                                className={`flex-1 px-3 py-2.5 rounded-md text-xs font-bold border transition-colors ${tipoPedido === 'BONIFICACAO' ? 'bg-green-600 text-white border-green-600 shadow-sm' : 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'}`}
                                                onClick={async () => {
                                                    tipoAutoDoClienteRef.current = null;
                                                setTipoPedido('BONIFICACAO');
                                                    setBonificacao(true);
                                                    setEspecial(false);
                                                    setNfBonificacao(null);
                                                    setCondicaoPagamentoId('');
                                                    setCondicaoSelecionada(null);
                                                    await recarregarProdutos(categoriasNormalRef.current);
                                                }}
                                            >
                                                Bonificação
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* ── ETAPA 2 (SÓ BONIFICAÇÃO): sai com nota fiscal? ──
                                    Pergunta obrigatória, sem nada pré-marcado: se uma das
                                    opções viesse marcada, com o tempo todo mundo fecharia
                                    no automático sem pensar. */}
                                {bonificacao && (
                                    <div className="pt-2 border-t border-gray-100">
                                        <label className="text-xs text-gray-500 font-medium mb-1.5 block">
                                            Esta bonificação sai com nota fiscal? *
                                        </label>
                                        <div className="grid grid-cols-2 gap-2">
                                            {/* Com nota */}
                                            <button
                                                type="button"
                                                disabled={!clienteAptoNf}
                                                onClick={() => setNfBonificacao(true)}
                                                title={clienteAptoNf
                                                    ? 'O escritório emite a NF-e desta bonificação'
                                                    : `Cadastro fiscal incompleto: falta ${faltandoNf}`}
                                                className={`min-h-[64px] px-3 py-2.5 rounded-xl border-2 text-left transition-colors ${!clienteAptoNf
                                                    ? 'bg-gray-50 border-gray-200 cursor-not-allowed opacity-70'
                                                    : nfBonificacao === true
                                                        ? 'bg-mint border-primary shadow-sm'
                                                        : 'bg-white border-gray-200 hover:bg-gray-50 active:bg-gray-100'}`}
                                            >
                                                <span className={`block text-[13px] font-bold leading-tight ${!clienteAptoNf ? 'text-gray-400' : nfBonificacao === true ? 'text-primaryDark' : 'text-gray-800'}`}>
                                                    📄 Com nota
                                                </span>
                                                <span className={`block text-[11px] leading-snug mt-1 ${!clienteAptoNf ? 'text-gray-400' : 'text-gray-500'}`}>
                                                    {clienteAptoNf ? 'O escritório emite a NF-e de bonificação' : 'Indisponível para este cliente'}
                                                </span>
                                            </button>

                                            {/* Sem nota */}
                                            <button
                                                type="button"
                                                onClick={() => setNfBonificacao(false)}
                                                title="Sai só com o romaneio, como hoje"
                                                className={`min-h-[64px] px-3 py-2.5 rounded-xl border-2 text-left transition-colors ${nfBonificacao === false
                                                    ? 'bg-gray-100 border-gray-500 shadow-sm'
                                                    : 'bg-white border-gray-200 hover:bg-gray-50 active:bg-gray-100'}`}
                                            >
                                                <span className={`block text-[13px] font-bold leading-tight ${nfBonificacao === false ? 'text-gray-900' : 'text-gray-800'}`}>
                                                    Sem nota
                                                </span>
                                                <span className="block text-[11px] leading-snug mt-1 text-gray-500">
                                                    Sai só com o romaneio, como hoje
                                                </span>
                                            </button>
                                        </div>

                                        {/* Confirmação na hora do que foi escolhido */}
                                        {nfBonificacao === true && (
                                            <div className="mt-2 bg-mint text-primaryDark rounded-lg px-3 py-2 text-[11.5px] font-semibold leading-snug">
                                                ✓ Vai para o Financeiro → Notas Fiscais assim que você fechar a bonificação.
                                            </div>
                                        )}
                                        {nfBonificacao === false && (
                                            <div className="mt-2 bg-gray-100 text-gray-700 rounded-lg px-3 py-2 text-[11.5px] font-semibold leading-snug">
                                                Sai só com o romaneio — nenhuma nota será emitida.
                                            </div>
                                        )}

                                        {/* Cliente sem cadastro fiscal: explica na HORA o que falta */}
                                        {!clienteAptoNf && (
                                            <div className="mt-2 bg-amber-100 text-amber-800 rounded-lg px-3 py-2 text-[11.5px] font-semibold leading-snug">
                                                ⚠️ Para sair com nota, este cliente precisa de {faltandoNf} no cadastro. Corrija o cadastro e a opção libera.
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* ── ETAPA 3: Condição de Pagamento (só após tipo escolhido) ── */}
                                {tipoPedido && (
                                    <div className="relative pt-2 border-t border-gray-100">
                                        <label className="text-xs text-gray-500 font-medium">
                                            Condição de Pagamento *
                                            {especial && <span className="text-purple-600 ml-1">(Especial)</span>}
                                            {bonificacao && <span className="text-green-600 ml-1">(Bonificação)</span>}
                                        </label>
                                        <div
                                            className="mt-0.5 w-full border border-gray-300 rounded-md p-2 bg-white text-gray-900 text-sm font-semibold flex justify-between items-center cursor-pointer"
                                            onClick={() => setMostrarCondicoesDropdown(!mostrarCondicoesDropdown)}
                                        >
                                            <span className={condicaoSelecionada ? 'text-gray-900' : 'text-gray-400 font-normal'}>
                                                {condicaoSelecionada ? condicaoSelecionada.nomeCondicao : 'Selecione...'}
                                            </span>
                                            <ChevronDown className="h-4 w-4 text-gray-400" />
                                        </div>
                                        {mostrarCondicoesDropdown && (
                                            <ul className="absolute z-30 left-0 right-0 mt-1 bg-white border border-gray-200 shadow-xl max-h-52 rounded-md overflow-auto">
                                                {condicoesPermitidas.map(c => (
                                                    <li key={c.idCondicao}
                                                        className={`py-2.5 px-3 text-sm font-semibold cursor-pointer hover:bg-gray-50 border-b border-gray-50 flex justify-between ${condicaoPagamentoId === c.idCondicao ? 'bg-blue-50 text-blue-800' : 'text-gray-900'}`}
                                                        onClick={() => { pendingRepetirRef.current = null; setCondicaoPagamentoId(c.idCondicao); setMostrarCondicoesDropdown(false); }}>
                                                        {c.nomeCondicao}
                                                        {condicaoPagamentoId === c.idCondicao && <CheckCircle className="h-4 w-4 text-blue-600" />}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                        {condicoesPermitidas.length === 0 && (
                                            <p className="text-red-500 text-xs mt-1">
                                                {especial
                                                    ? 'Este cliente não possui condição de pagamento habilitada para pedido especial. Solicite ao administrador.'
                                                    : bonificacao
                                                    ? 'Este cliente não está autorizado para bonificação. Solicite a liberação ao administrador.'
                                                    : 'Nenhuma tabela de preço habilitada para este cliente.'}
                                            </p>
                                        )}
                                    </div>
                                )}

                                {/* ── ETAPA 3: Data de Entrega (só após condição selecionada) ── */}
                                {tipoPedido && condicaoPagamentoId && (
                                    <div className="pt-2 border-t border-gray-100">
                                        <label className="text-xs text-gray-500 font-medium">Data de Entrega *</label>
                                        {dataSugerida && !dataEntrega && (
                                            <p className="text-xs text-blue-500 mt-0.5 font-medium">
                                                Sugestão: <b>{dataSugerida.split('-').reverse().join('/')}</b>
                                                <button
                                                    type="button"
                                                    className="ml-2 text-blue-600 underline font-bold"
                                                    onClick={() => setDataEntrega(dataSugerida)}
                                                >
                                                    Usar esta data
                                                </button>
                                            </p>
                                        )}
<div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
<div>
                                        <div className="relative mt-0.5">
                                            <input
                                                type="date"
                                                min={new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })}
                                                className={`w-full border rounded-md p-2 bg-white text-sm focus:ring-blue-500 focus:border-blue-500 ${validarDataEntrega(dataEntrega) ? 'border-red-400 bg-red-50 text-red-700' : dataEntrega ? 'border-gray-300 text-gray-900' : 'border-blue-300 text-gray-400'}`}
                                                value={dataEntrega}
                                                onChange={e => setDataEntrega(e.target.value)}
                                                onClick={e => { try { if (e.target.showPicker) e.target.showPicker(); } catch (err) { } }}
                                            />
                                        </div>
</div>
<div>
<label className="text-xs text-gray-500 font-medium">Horário <span className="text-gray-500">(opcional)</span></label>
<CampoHorarioEntrega value={horaEntrega} onChange={setHoraEntrega} className="mt-1" />
</div>
</div>
<p className="text-xs text-gray-500 mt-1">Sem horário, a entrega vale o dia todo.</p>
                                        {blocoLocal ? (
                                            /* Cliente com OUTRA LOJA: "Entregar em" no lugar dos campos soltos (nada vem marcado) */
                                            <div ref={localBlocoRef} className="mt-3 pt-3 border-t border-gray-100" data-testid="bloco-entregar-em">
                                                {editId && !clienteTrocadoLocal && !localSalvo && (
                                                    <p className="flex items-center gap-2 text-xs text-gray-600 mb-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Carregando o local de entrega salvo…</p>
                                                )}
                                                {localSalvo?.falhou && (
                                                    <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 mb-2">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
                                                        <span>Não consegui carregar o local de entrega que está salvo neste pedido. Se você não escolher nada aqui, o local atual continua.</span>
                                                    </p>
                                                )}
                                                {localSalvo?.falta && !clienteTrocadoLocal && !localEscolha.modo && (
                                                    <p className="flex items-start gap-2 text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2 mb-2">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
                                                        <span>Este pedido está com "Falta escolher o local". Escolha abaixo para ele poder entrar na carga.</span>
                                                    </p>
                                                )}
                                                {localTravado && (
                                                    <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 mb-2">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
                                                        <span>{localSalvo.motivo || 'O local de entrega deste pedido não pode mais ser alterado.'}</span>
                                                    </p>
                                                )}
                                                {localPreenchidoAntes && localEscolha.modo !== 'AVULSO' && (localEscolha.texto || localEscolha.link) && (
                                                    <p className="flex items-start gap-2 text-xs text-gray-800 bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-2 mb-2" data-testid="aviso-endereco-digitado">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px text-gray-500" />
                                                        <span>Você já tinha digitado um endereço de entrega. Ele está guardado em "Outro endereço" — toque nessa opção para usá-lo. Nada foi marcado por você.</span>
                                                    </p>
                                                )}
                                                <SeletorLocalEntrega
                                                    idBase="novo-pedido-local"
                                                    loja={lojaCli}
                                                    cadastro={cadastroDoCliente(clienteSelecionado)}
                                                    modo={localEscolha.modo}
                                                    onModo={(modo) => { setLocalEscolha(e => ({ ...e, modo })); }}
                                                    texto={localEscolha.texto} onTexto={(texto) => setLocalEscolha(e => ({ ...e, texto }))}
                                                    cidade={localEscolha.cidade} onCidade={(cidade) => setLocalEscolha(e => ({ ...e, cidade }))}
                                                    link={localEscolha.link} onLink={(link) => setLocalEscolha(e => ({ ...e, link }))}
                                                    enderecoKit={localSalvo?.kit || ''}
                                                    erro={localTentou && localPrecisaEscolher && !localEscolha.modo}
                                                    erroCidade={localTentou && localEscolha.modo === 'AVULSO' && !String(localEscolha.cidade || '').trim()}
                                                    disabled={localTravado || (!!editId && !clienteTrocadoLocal && !localSalvo)}
                                                />
                                            </div>
                                        ) : (lojaStatus === 'carregando' && !!clienteId && operacaoLigada(cfgParaEspera)) ? (
                                            /* Conferindo se o cliente tem outra loja: NÃO mostra os campos soltos (o texto digitado ali se perderia) */
                                            <div className="mt-3 pt-3 border-t border-gray-100 flex items-center gap-2 text-sm text-gray-600 min-h-[44px]" data-testid="local-carregando" role="status">
                                                <Loader2 className="h-4 w-4 animate-spin shrink-0" /> Carregando local de entrega…
                                            </div>
                                        ) : (
                                            <>
                                                <CamposEnderecoEntrega
                                                    compacto
                                                    idBase="novo-pedido-endereco"
                                                    texto={enderecoEntrega} link={linkLocalizacao}
                                                    onTexto={setEnderecoEntrega} onLink={setLinkLocalizacao}
                                                    className="mt-3"
                                                />
                                                {lojaStatus === 'falhou' && (
                                                    <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 mt-2">
                                                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-px" />
                                                        <span>Não consegui conferir se este cliente tem outra loja para entrega. Você pode salvar o pedido normalmente; depois confira o local de entrega na lista de Pedidos.</span>
                                                    </p>
                                                )}
                                            </>
                                        )}
                                        {dataEntrega && validarDataEntrega(dataEntrega) && (
                                            <p className="text-xs text-red-600 font-semibold mt-1 bg-red-50 rounded px-2 py-1 border border-red-200">
                                                {validarDataEntrega(dataEntrega)}
                                            </p>
                                        )}
                                        {isEncaixe && (
                                            <div className="mt-1 flex">
                                                <span className="text-xs text-amber-600 font-bold bg-amber-50 rounded px-2 py-1 border border-amber-200 shadow-sm uppercase tracking-wide">
                                                    Encaixe
                                                </span>
                                            </div>
                                        )}
                                        {clienteSelecionado?.Dia_de_entrega && (
                                            <p className="text-xs text-gray-400 mt-1">Dias do cliente: <b>{clienteSelecionado.Dia_de_entrega}</b></p>
                                        )}

                                        {/* Aviso inline de pedido duplicado */}
                                        {pedidosDuplicados.length > 0 && !duplicataConfirmada && (
                                            <button
                                                type="button"
                                                onClick={() => { setDuplicataAceitouResponsabilidade(false); setShowModalDuplicata(true); }}
                                                className="w-full mt-2 flex items-start gap-2 bg-orange-50 border border-orange-300 rounded-lg px-3 py-2.5 text-left active:bg-orange-100"
                                            >
                                                <AlertCircle className="h-4 w-4 text-orange-500 shrink-0 mt-0.5" />
                                                <div>
                                                    <p className="text-xs font-bold text-orange-700">
                                                        {pedidosDuplicados.length === 1
                                                            ? 'Já existe 1 pedido para esta data!'
                                                            : `Já existem ${pedidosDuplicados.length} pedidos para esta data!`}
                                                    </p>
                                                    <p className="text-[11px] text-orange-600 mt-0.5">Toque para ver o resumo e confirmar sua responsabilidade.</p>
                                                </div>
                                            </button>
                                        )}
                                        {pedidosDuplicados.length > 0 && duplicataConfirmada && (
                                            <div className="w-full mt-2 flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                                                <CheckCircle className="h-4 w-4 text-green-500 shrink-0" />
                                                <p className="text-xs font-semibold text-green-700">Duplicata reconhecida — responsabilidade aceita.</p>
                                            </div>
                                        )}

                                        <div className="mt-3">
                                            <label className="text-xs text-gray-500 font-medium">Frete <span className="text-gray-400">(opcional)</span></label>
                                            <div className="relative mt-0.5">
                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-gray-400">R$</span>
                                                <CampoNumero
                                                    step="0.01"
                                                    min="0"
                                                    placeholder="0,00"
                                                    className="w-full border border-gray-300 rounded-md p-2 pl-9 bg-white text-sm focus:ring-blue-500 focus:border-blue-500"
                                                    value={valorFrete}
                                                    onChange={e => setValorFrete(e.target.value)}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* ── ETAPA 4: Qualidade do Atendimento (só após data) ── */}
                                {tipoPedido && condicaoPagamentoId && dataEntrega && (
                                    <div className="pt-2 border-t border-gray-100">
                                        <label className="text-xs text-gray-500 font-medium mb-1.5 flex items-center gap-1.5">
                                            <Phone className="h-3.5 w-3.5" />
                                            Qualidade do Atendimento *
                                        </label>
                                        <div className="flex flex-wrap gap-1.5 mt-1">
                                            {TIPOS_ATENDIMENTO.map(t => (
                                                <button
                                                    key={t.value}
                                                    onClick={() => {
                                                        setCanalOrigem(t.value);
                                                    }}
                                                    className={`px-2.5 py-1.5 rounded text-[12px] font-semibold border transition-colors ${canalOrigem === t.value ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                                                >
                                                    {t.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* ── ETAPA 5: Observações (só após qualidade, NÃO obrigatória) ── */}
                                {tipoPedido && condicaoPagamentoId && dataEntrega && canalOrigem && (
                                    <div className="pt-2 border-t border-gray-100">
                                        <div className="flex items-center justify-between mb-1.5">
                                            <label className="text-xs text-gray-500 font-medium flex items-center gap-1">
                                                <FileText className="h-3.5 w-3.5" />
                                                Observações <span className="text-gray-400">(opcional)</span>
                                            </label>
                                            <button
                                                type="button"
                                                onClick={toggleMicrophone}
                                                className={`flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${isListening
                                                    ? 'bg-red-50 text-red-600 border-red-200 animate-pulse'
                                                    : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                                                }`}
                                            >
                                                {isListening ? (
                                                    <><MicOff className="h-3 w-3" /> Ouvindo...</>
                                                ) : (
                                                    <><Mic className="h-3 w-3" /> Ditar</>
                                                )}
                                            </button>
                                        </div>
                                        <textarea
                                            className="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-blue-500 focus:border-blue-500 bg-white text-gray-900"
                                            rows="3"
                                            placeholder="Restrições de doca, horários, observações gerais..."
                                            value={observacoes}
                                            onChange={e => setObservacoes(e.target.value)}
                                        />

                                        {/* Botão para recolher e ir para itens */}
                                        <button
                                            onClick={() => setMostrarFormulario(false)}
                                            className="w-full mt-3 py-2.5 bg-blue-600 text-white text-sm font-bold rounded-md active:bg-blue-700 transition-colors flex items-center justify-center gap-2"
                                        >
                                            <ShoppingBag className="h-4 w-4" />
                                            Escolher Itens
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* ===== LISTA DE PRODUTOS ===== */}
            {clienteId && tipoPedido && condicaoPagamentoId && canalOrigem && (
                <div className={`flex-1 pb-40 lg:pb-2 ${mostrarFormulario ? 'hidden lg:block' : ''}`}>
                    {/* Campo de busca de produto fixo */}
                    <div className="bg-gray-100 px-3 py-2 sticky top-[72px] z-10 border-b border-gray-200">
                        <div className="flex items-center bg-white border border-gray-300 rounded-lg px-2.5 py-1.5 gap-2 shadow-sm">
                            <Search className="h-4 w-4 text-gray-400 shrink-0" />
                            <input
                                ref={searchInputRef}
                                type="text"
                                className="flex-1 text-sm text-gray-900 bg-transparent outline-none placeholder-gray-400"
                                placeholder="Buscar produto por nome ou código..."
                                value={produtoSearch}
                                onChange={e => setProdutoSearch(e.target.value)}
                            />
                            {produtoSearch && (
                                <button onClick={() => setProdutoSearch('')} className="text-gray-400">
                                    <X className="h-4 w-4" />
                                </button>
                            )}
                        </div>
                    </div>

                    {/* "Repetir último pedido": faixa no topo da lista de produtos, só quando há um
                        último pedido de verdade do cliente e o catálogo já carregou (evita marcar
                        tudo como "fora do catálogo" durante a troca de tipo de pedido, ex. Especial). */}
                    {ultimoPedido && (() => {
                        const cadastroBloqueado = !!clienteSelecionado?.cadastroACorrigir?.bloqueia;
                        const catalogoIndisponivel = carregandoProdutos || produtos.length === 0 || cadastroBloqueado;
                        const nItens = (ultimoPedido.itens || []).length;
                        return (
                            <button
                                type="button"
                                disabled={catalogoIndisponivel}
                                onClick={abrirModalRepetirPedido}
                                className={`w-full flex items-center justify-center gap-2 px-3 py-2.5 min-h-[44px] border-b text-center transition-colors ${catalogoIndisponivel ? 'bg-gray-100 border-gray-200 text-gray-400 cursor-not-allowed' : 'bg-mint/40 border-primary/20 text-primaryDark hover:bg-mint/70'}`}
                            >
                                <Clock className="h-3.5 w-3.5 shrink-0" />
                                <span className="text-xs font-bold">
                                    {cadastroBloqueado
                                        ? 'Repetir último pedido indisponível: corrija o cadastro do cliente'
                                        : catalogoIndisponivel
                                        ? 'Carregando catálogo…'
                                        : <>Repetir último pedido <span className="font-medium text-primaryDark/70">(#{ultimoPedido.numero} · {fmtData(ultimoPedido.dataVenda || ultimoPedido.createdAt)} · {nItens} {nItens === 1 ? 'item' : 'itens'})</span></>
                                    }
                                </span>
                            </button>
                        );
                    })()}

                    {/* Produtos já comprados */}
                    {produtosJaComprados.length > 0 && (
                        <div>
                            <div className="px-3 py-1.5 bg-amber-50 border-b border-amber-100 flex items-center gap-1.5">
                                <Clock className="h-3.5 w-3.5 text-amber-600" />
                                <span className="text-xs font-bold text-amber-700 uppercase tracking-wide">Já Comprados</span>
                            </div>
                            {produtosJaComprados.map(p => <React.Fragment key={p.id}>{renderProdutoRow(p)}</React.Fragment>)}
                        </div>
                    )}

                    {/* Produtos em promoção (não comprados antes) */}
                    {produtosComPromoNaoComprados.length > 0 && (
                        <div>
                            <div className="px-3 py-1.5 bg-green-50 border-b border-green-100 flex items-center gap-1.5">
                                <Tag className="h-3.5 w-3.5 text-green-600" />
                                <span className="text-xs font-bold text-green-700 uppercase tracking-wide">Em Promoção</span>
                            </div>
                            {produtosComPromoNaoComprados.map(p => <React.Fragment key={p.id}>{renderProdutoRow(p)}</React.Fragment>)}
                        </div>
                    )}

                    {/* Outros produtos */}
                    {produtosOutros.length > 0 && (
                        <div>
                            <div className="px-3 py-1.5 bg-gray-100 border-b border-gray-200 flex items-center gap-1.5">
                                <ShoppingBag className="h-3.5 w-3.5 text-gray-500" />
                                <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">
                                    {produtosJaComprados.length > 0 ? 'Outros Produtos' : 'Produtos'}
                                </span>
                            </div>
                            {produtosOutros.map(p => <React.Fragment key={p.id}>{renderProdutoRow(p)}</React.Fragment>)}
                        </div>
                    )}

                    {produtosJaComprados.length === 0 && produtosComPromoNaoComprados.length === 0 && produtosOutros.length === 0 && (
                        <div className="text-center py-12 text-gray-400">
                            <Search className="h-10 w-10 mx-auto mb-2 opacity-50" />
                            <p className="text-sm">Nenhum produto encontrado</p>
                        </div>
                    )}
                </div>
            )}

            {/* Placeholder quando etapas incompletas */}
            {clienteId && mostrarFormulario && (!tipoPedido || !condicaoPagamentoId || !canalOrigem) && (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-gray-50 bg-opacity-70">
                    <div className="max-w-xs space-y-6">
                        {!tipoPedido ? (
                            <div>
                                <Package className="h-10 w-10 text-blue-400 mx-auto mb-3" />
                                <p className="text-sm text-gray-900 font-bold">Escolha o Tipo de Pedido</p>
                                <p className="text-xs text-gray-500 mt-1 font-medium">Selecione acima se é Pedido, Especial ou Bonificação.</p>
                            </div>
                        ) : !condicaoPagamentoId ? (
                            <div>
                                <AlertCircle className="h-10 w-10 text-amber-400 mx-auto mb-3" />
                                <p className="text-sm text-gray-900 font-bold">Selecione a Condição de Pagamento</p>
                                <p className="text-xs text-gray-500 mt-1 font-medium">{especial ? 'As categorias de produtos serão definidas pela condição selecionada.' : bonificacao ? 'Selecione a condição de pagamento para o pedido bonificação.' : 'Você precisa definir a tabela e juros base.'}</p>
                            </div>
                        ) : (
                            <div>
                                <Phone className="h-10 w-10 text-blue-500 mx-auto mb-3" />
                                <p className="text-sm text-gray-900 font-bold">Qualidade do Atendimento Pendente</p>
                                <p className="text-xs text-gray-500 mt-1 font-medium">Escolha acima se foi visita, WhatsApp, ligação, etc para liberar os produtos.</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Placeholder sem cliente */}
            {!clienteId && (
                <div className="flex-1 flex items-center justify-center p-8 text-center">
                    <div>
                        <User className="h-10 w-10 text-gray-300 mx-auto mb-3" />
                        <p className="text-sm text-gray-500 font-medium">Busque um cliente para começar</p>
                    </div>
                </div>
            )}
            {/* /COLUNA ESQUERDA */}
            </div>

            {/* ===== COLUNA DIREITA — CARRINHO (somente desktop) ===== */}
            {clienteId && tipoPedido && condicaoPagamentoId && canalOrigem && (
                <aside className="hidden lg:flex lg:flex-col lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                    {/* Cabeçalho do cliente */}
                    <div className="px-4 py-3 border-b border-gray-100">
                        <div className="flex items-center gap-2">
                            <div className="w-9 h-9 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center text-xs font-bold shrink-0">
                                {(clienteSelecionado?.NomeFantasia || clienteSelecionado?.Nome || '?').slice(0, 2).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-gray-900 truncate">{nomeVenda(clienteSelecionado, '').principal}</p>
                                {nomeVenda(clienteSelecionado).secundario && (
                                    <p className="text-[11px] text-gray-600 truncate">Razão: {nomeVenda(clienteSelecionado).secundario}</p>
                                )}
                                {clienteSelecionado?.Documento && (
                                    <p className="text-[11px] text-gray-400">Cód. {normalizarDoc(clienteSelecionado.Documento).slice(-6)}</p>
                                )}
                            </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mt-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 bg-gray-50 border border-gray-200 rounded-md px-2 py-0.5 text-gray-600">
                                <Calendar className="h-3 w-3" />{dataEntrega ? dataEntrega.split('-').reverse().join('/') : '—'}
                            </span>
                            {condicaoSelecionada && (
                                <span className="bg-gray-50 border border-gray-200 rounded-md px-2 py-0.5 text-gray-600">
                                    {condicaoSelecionada.nomeCondicao} ({condicaoSelecionada.acrescimoPreco}%)
                                </span>
                            )}
                            {canalOrigem && (
                                <span className="bg-gray-50 border border-gray-200 rounded-md px-2 py-0.5 text-gray-600">
                                    {TIPOS_ATENDIMENTO.find(t => t.value === canalOrigem)?.label}
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Título itens */}
                    <div className="px-4 py-2 flex items-center justify-between border-b border-gray-100">
                        <span className="text-xs font-bold text-gray-500 uppercase tracking-wide">Itens do Pedido</span>
                        <span className="text-xs font-bold text-white bg-blue-600 rounded-full px-2 py-0.5">{itensMap.size}</span>
                    </div>

                    {/* Lista de itens */}
                    <div className="flex-1 overflow-y-auto divide-y divide-gray-100">
                        {itensMap.size === 0 ? (
                            <div className="px-4 py-10 text-center text-gray-400">
                                <ShoppingBag className="h-8 w-8 mx-auto mb-2 opacity-40" />
                                <p className="text-xs">Nenhum item ainda.<br />Adicione produtos à esquerda.</p>
                            </div>
                        ) : Array.from(itensMap.entries()).map(([pid, it]) => {
                            const prod = produtos.find(p => p.id === pid);
                            const nome = prod?.nome || pid;
                            const linha = Number(it.valorUnitario) * Number(it.quantidade);
                            const permiteFracao = produtoPermiteFracao(prod, especial);
                            return (
                                <div key={pid} className="px-4 py-2.5">
                                    <div className="flex items-start justify-between gap-2">
                                        <p className="text-[13px] font-semibold text-gray-800 leading-tight line-clamp-2">{nome}</p>
                                        <span className="text-sm font-bold text-gray-900 shrink-0">R$ {linha.toFixed(2).replace('.', ',')}</span>
                                    </div>
                                    <p className="text-[11px] text-gray-400 mt-0.5">{it.quantidade} × R$ {Number(it.valorUnitario).toFixed(2).replace('.', ',')}</p>
                                    {(() => {
                                        const est = estourosEstoque.find(e => e.pid === pid);
                                        return est ? (
                                            <p className="text-[11px] font-bold text-red-600 mt-0.5 flex items-center gap-1">
                                                <AlertCircle className="h-3 w-3" /> Sem estoque p/ enviar — disponível {String(est.disponivel).replace('.', ',')} {est.unidade}
                                            </p>
                                        ) : null;
                                    })()}
                                    <div className="flex items-center justify-between mt-1.5">
                                        <div className="flex items-center gap-1">
                                            <button
                                                onClick={() => {
                                                    const step = permiteFracao ? 0.1 : 1;
                                                    const next = Math.round((it.quantidade - step) * 1000) / 1000;
                                                    setQuantidade(pid, next > 0 ? next : 0);
                                                }}
                                                className="w-7 h-7 flex items-center justify-center rounded-md bg-gray-100 text-gray-600 hover:bg-gray-200"
                                            >
                                                <Minus className="h-3.5 w-3.5" />
                                            </button>
                                            <QuantidadeInput value={it.quantidade} permiteFracao={permiteFracao} onChange={v => setQuantidade(pid, v)} />
                                            <button
                                                onClick={() => setQuantidade(pid, it.quantidade + 1)}
                                                className="w-7 h-7 flex items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-700"
                                            >
                                                <Plus className="h-3.5 w-3.5" />
                                            </button>
                                        </div>
                                        <button
                                            onClick={() => setQuantidade(pid, 0)}
                                            className="flex items-center gap-1 text-[11px] text-gray-400 hover:text-red-500"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" /> Remover
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Totais + Fechar pedido */}
                    <div className="border-t border-gray-200 px-4 py-3 space-y-1.5">
                        <div className="flex justify-between text-xs text-gray-500">
                            <span>Subtotal</span>
                            <span>R$ {(bonificacao ? 0 : vTotal).toFixed(2).replace('.', ',')}</span>
                        </div>
                        {Number(valorFrete) > 0 && (
                            <div className="flex justify-between text-xs text-gray-500">
                                <span>Frete</span>
                                <span>R$ {Number(valorFrete).toFixed(2).replace('.', ',')}</span>
                            </div>
                        )}
                        {!bonificacao && (
                            <div className="flex justify-between text-xs">
                                <span className="text-gray-500">Flex</span>
                                <span className={`font-semibold ${flexTotal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                    {flexTotal > 0 ? '+' : ''}{flexTotal.toFixed(2).replace('.', ',')}
                                </span>
                            </div>
                        )}
                        <div className="flex justify-between items-center pt-1.5 border-t border-gray-100">
                            <span className="text-sm font-bold text-gray-900">Total</span>
                            <span className="text-lg font-extrabold text-gray-900">R$ {(bonificacao ? 0 : vTotal).toFixed(2).replace('.', ',')}</span>
                        </div>
                        {itensMap.size > 0 && (() => {
                            const min = Number(condicaoSelecionada?.valorMinimo) || 0;
                            const bloqueado = min > 0 && vTotal < min;
                            if (bloqueado) {
                                return (
                                    <div className="space-y-2 pt-1">
                                        <div className="bg-red-50 text-red-700 px-2.5 py-1.5 rounded-md text-[11px] font-semibold flex items-center gap-1.5 border border-red-100">
                                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                            <span>Faltam R$ {(min - vTotal).toFixed(2).replace('.', ',')} para o mínimo (R$ {min.toFixed(2).replace('.', ',')})</span>
                                        </div>
                                        <button disabled className="w-full bg-gray-300 text-gray-500 font-bold py-2.5 rounded-lg text-xs cursor-not-allowed uppercase tracking-wide">
                                            Valor mínimo não atingido
                                        </button>
                                    </div>
                                );
                            }
                            // Bonificação sem a pergunta respondida: fechamento travado de verdade
                            if (faltaEscolherNf) {
                                return (
                                    <div className="flex flex-col gap-2">
                                        <button
                                            type="button"
                                            onClick={() => { setMostrarFormulario(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                                            className="w-full text-left bg-amber-50 text-amber-700 px-3 py-2 min-h-[44px] rounded-md text-xs font-semibold flex items-center gap-2 border border-amber-100 hover:bg-amber-100"
                                        >
                                            <AlertCircle className="h-4 w-4 shrink-0" />
                                            <span>Escolha "Com nota" ou "Sem nota" para poder fechar. <u>Responder agora</u></span>
                                        </button>
                                        <button
                                            disabled
                                            title={TITULO_TRAVA_NF}
                                            className="w-full bg-gray-300 text-gray-500 font-bold py-2.5 rounded-lg text-xs cursor-not-allowed uppercase tracking-wide"
                                        >
                                            Responda: com nota ou sem nota?
                                        </button>
                                    </div>
                                );
                            }
                            if (travaEstoqueEnvio) {
                                return (
                                    <button
                                        onClick={() => setErroEstoqueMsg(mensagemErroEstoque())}
                                        className="w-full mt-1 bg-red-600 text-white font-bold py-2.5 rounded-lg shadow-sm text-sm animate-pulse flex items-center justify-center gap-2"
                                    >
                                        <AlertCircle className="h-4 w-4" />
                                        Sem estoque p/ enviar — só salvar
                                    </button>
                                );
                            }
                            return (
                                <button
                                    onClick={() => setShowConfirmacaoPedido(true)}
                                    disabled={saving}
                                    className="w-full mt-1 bg-green-600 hover:bg-green-700 text-white font-bold py-2.5 rounded-lg shadow-sm text-sm disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                                >
                                    <CheckCircle className="h-4 w-4" />
                                    {saving ? 'Enviando...' : bonificacao ? 'Fechar bonificação' : 'Fechar pedido'}
                                </button>
                            );
                        })()}
                    </div>
                </aside>
            )}
            {/* /CORPO 2 colunas */}
            </div>

            {/* ===== FOOTER FECHAR PEDIDO (somente mobile) ===== */}
            {itensMap.size > 0 && (
                <div className="fixed bottom-0 left-0 right-0 p-3 bg-white border-t border-gray-200 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)] z-20 lg:hidden">
                    {(() => {
                        const min = Number(condicaoSelecionada?.valorMinimo) || 0;
                        const bloqueado = min > 0 && vTotal < min;

                        if (bloqueado) {
                            return (
                                <div className="flex flex-col gap-2">
                                    <div className="bg-red-50 text-red-700 px-3 py-2 rounded-md text-xs font-semibold flex items-center gap-2 border border-red-100">
                                        <AlertCircle className="h-4 w-4 shrink-0" />
                                        <span>Faltam R$ {(min - vTotal).toFixed(2).replace('.', ',')} para atingir o mínimo desta tabela (R$ {min.toFixed(2).replace('.', ',')})</span>
                                    </div>
                                    <button
                                        disabled
                                        className="w-full bg-gray-300 text-gray-500 font-bold py-3.5 rounded-lg text-[15px] cursor-not-allowed uppercase tracking-wide"
                                    >
                                        VALOR MÍNIMO NÃO ATINGIDO
                                    </button>
                                </div>
                            );
                        }

                        // Bonificação sem a pergunta respondida: fechamento travado de verdade
                        if (faltaEscolherNf) {
                            return (
                                <div className="flex flex-col gap-2">
                                    <button
                                        type="button"
                                        onClick={() => { setMostrarFormulario(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                                        className="w-full text-left bg-amber-50 text-amber-700 px-3 py-2 min-h-[44px] rounded-md text-xs font-semibold flex items-center gap-2 border border-amber-100 active:bg-amber-100"
                                    >
                                        <AlertCircle className="h-4 w-4 shrink-0" />
                                        <span>Escolha "Com nota" ou "Sem nota" para poder fechar. <u>Responder agora</u></span>
                                    </button>
                                    <button
                                        disabled
                                        title={TITULO_TRAVA_NF}
                                        className="w-full bg-gray-300 text-gray-500 font-bold py-3.5 rounded-lg text-[15px] cursor-not-allowed uppercase tracking-wide"
                                    >
                                        RESPONDA: COM NOTA OU SEM NOTA?
                                    </button>
                                </div>
                            );
                        }
                        if (travaEstoqueEnvio) {
                            return (
                                <button
                                    onClick={() => setErroEstoqueMsg(mensagemErroEstoque())}
                                    className="w-full bg-red-600 text-white font-bold py-3.5 rounded-lg shadow-sm text-[15px] animate-pulse flex items-center justify-center gap-2 tracking-wide"
                                >
                                    <AlertCircle className="h-5 w-5" />
                                    SEM ESTOQUE P/ ENVIAR — SÓ SALVAR
                                </button>
                            );
                        }

                        return (
                            <button
                                onClick={() => setShowConfirmacaoPedido(true)}
                                disabled={saving}
                                className="w-full bg-green-600 active:bg-green-700 text-white font-bold py-3.5 rounded-lg shadow-sm text-[15px] disabled:opacity-50 transition-colors flex items-center justify-center gap-2 tracking-wide"
                            >
                                <CheckCircle className="h-5 w-5" />
                                {saving ? 'ENVIANDO...' : bonificacao ? `FECHAR BONIFICAÇÃO · R$ 0,00` : `FECHAR PEDIDO · R$ ${vTotal.toFixed(2).replace('.', ',')}`}
                            </button>
                        );
                    })()}
                </div>
            )}
            {/* Modal de Confirmação do Pedido */}
            {showConfirmacaoPedido && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50">
                    <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-xl flex flex-col max-h-[90vh]">
                        {/* Header */}
                        <div className="flex items-start justify-between px-5 pt-5 pb-3 border-b border-gray-100">
                            <div>
                                <h2 className="text-lg font-bold text-gray-900">
                                    {bonificacao ? 'Confirmar Bonificação' : 'Confirmar Pedido'}
                                </h2>
                                <p className="text-sm text-gray-500 mt-0.5">
                                    {nomeVenda(clienteSelecionado, '').principal}
                                </p>
                                {nomeVenda(clienteSelecionado).secundario && (
                                    <p className="text-xs text-gray-500 mt-0.5">Razão: {nomeVenda(clienteSelecionado).secundario}</p>
                                )}
                            </div>
                            <button
                                onClick={() => setShowConfirmacaoPedido(false)}
                                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 active:bg-gray-200 mt-0.5"
                            >
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        {/* Body */}
                        <div className="overflow-y-auto flex-1 px-5 py-4">
                            {/* Datas e pagamento */}
                            <div className="grid grid-cols-3 gap-3 mb-5">
                                <div>
                                    <p className="text-[10px] text-gray-400 uppercase font-semibold tracking-wide mb-1">Entrega</p>
                                    <p className="text-sm font-semibold text-gray-900">
                                        {dataEntrega ? new Date(dataEntrega + 'T12:00:00').toLocaleDateString('pt-BR') : '—'}{dataEntrega && horaValida(horaEntrega) ? ` ${horaEntrega}` : ''}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-[10px] text-gray-400 uppercase font-semibold tracking-wide mb-1">Emissão</p>
                                    <p className="text-sm font-semibold text-gray-900">{new Date().toLocaleDateString('pt-BR')}</p>
                                </div>
                                <div>
                                    <p className="text-[10px] text-gray-400 uppercase font-semibold tracking-wide mb-1">Pagamento</p>
                                    <p className="text-sm font-semibold text-gray-900 leading-tight">{condicaoSelecionada?.nomeCondicao || '—'}</p>
                                </div>
                            </div>

                            {/* Bonificação: a escolha da nota por extenso — última chance de ver o engano */}
                            {bonificacao && nfBonificacao === true && (
                                <div className="bg-mint text-primaryDark rounded-lg px-3 py-2.5 mb-4 text-[12.5px] font-semibold leading-snug">
                                    📄 COM NOTA FISCAL — a NF-e de bonificação será emitida pelo escritório. O cliente não paga nada.
                                </div>
                            )}
                            {bonificacao && nfBonificacao === false && (
                                <div className="bg-gray-100 text-gray-700 rounded-lg px-3 py-2.5 mb-4 text-[12.5px] font-semibold leading-snug">
                                    SEM NOTA FISCAL — a mercadoria sai só com o romaneio.
                                </div>
                            )}

                            {/* Itens */}
                            <div className="border border-gray-100 rounded-lg overflow-hidden mb-4">
                                <p className="text-[10px] text-gray-400 uppercase font-semibold tracking-wide px-3 pt-3 pb-2">Itens</p>
                                <div className="divide-y divide-gray-50">
                                    {Array.from(itensMap.entries()).map(([produtoId, item]) => {
                                        const produto = produtos.find(p => p.id === produtoId);
                                        const subtotal = Number(item.valorUnitario) * Number(item.quantidade);
                                        return (
                                            <div key={produtoId} className="flex items-center justify-between px-3 py-2.5">
                                                <div className="flex-1 min-w-0 pr-3">
                                                    <p className="text-sm font-semibold text-gray-800 leading-tight">{produto?.nome || produtoId}</p>
                                                    <p className="text-xs text-gray-400 mt-0.5">{Number(item.quantidade)} un × R$ {Number(item.valorUnitario).toFixed(2).replace('.', ',')}</p>
                                                </div>
                                                <p className="text-sm font-bold text-gray-900 shrink-0">R$ {subtotal.toFixed(2).replace('.', ',')}</p>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Frete */}
                            {valorFrete !== '' && Number(valorFrete) > 0 && (
                                <div className="flex justify-between items-center text-sm px-1 mb-3">
                                    <span className="text-gray-500">Frete</span>
                                    <span className="font-semibold text-gray-700">R$ {Number(valorFrete).toFixed(2).replace('.', ',')}</span>
                                </div>
                            )}

                            {/* Observações */}
                            {(observacoes || isEncaixe) && (
                                <div className="bg-amber-50 border border-amber-100 rounded-lg px-3 py-2.5 mb-4">
                                    <p className="text-[10px] text-amber-700 uppercase font-semibold tracking-wide mb-1">Observações</p>
                                    <p className="text-sm text-gray-700 italic whitespace-pre-line">
                                        {isEncaixe ? `ENCAIXE DE ENTREGA${observacoes ? `\n${observacoes}` : ''}` : observacoes}
                                    </p>
                                </div>
                            )}

                            {/* Total */}
                            <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                                <p className="text-xs text-gray-500 uppercase font-semibold tracking-wide">Total Geral</p>
                                <p className="text-2xl font-extrabold text-blue-700">
                                    R$ {bonificacao ? '0,00' : vTotal.toFixed(2).replace('.', ',')}
                                </p>
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="px-5 py-4 border-t border-gray-100 flex items-center gap-2">
                            <button
                                onClick={() => setShowConfirmacaoPedido(false)}
                                className="flex-1 border border-gray-300 text-gray-700 font-bold py-3 rounded-lg hover:bg-gray-50 active:bg-gray-100 transition-colors"
                            >
                                Não
                            </button>
                            <button
                                onClick={() => { setShowConfirmacaoPedido(false); handleSalvar('ENVIAR'); }}
                                disabled={saving}
                                className="flex-1 bg-green-600 text-white font-bold py-3 rounded-lg hover:bg-green-700 active:bg-green-800 disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                            >
                                <CheckCircle className="h-4 w-4" />
                                {saving ? 'Enviando...' : 'Sim, Enviar'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Popup de erro do bloqueio de estoque (som de erro + estilo do sistema) */}
            {erroEstoqueMsg && (
                <ModalErroEstoque
                    titulo="Estoque insuficiente"
                    mensagem={erroEstoqueMsg}
                    onClose={() => setErroEstoqueMsg(null)}
                />
            )}

            {/* Bloqueio do servidor: cliente sem ponto GPS não envia (resolve na hora pelo mapa) */}
            {gpsBloqueio && !gpsMapaAberto && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
                        <div className="bg-red-600 px-5 py-4 flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <div className="bg-white/20 rounded-full p-2">
                                    <MapPin className="h-6 w-6 text-white" />
                                </div>
                                <h2 className="text-white font-bold text-lg leading-tight">Cliente sem ponto GPS</h2>
                            </div>
                            <button onClick={() => setGpsBloqueio(null)} className="text-white/80 hover:text-white p-1">
                                <X className="h-5 w-5" />
                            </button>
                        </div>
                        <div className="px-5 py-4">
                            <p className="text-sm text-gray-700 leading-relaxed">{gpsBloqueio.mensagem}</p>
                        </div>
                        <div className="px-5 py-3 bg-gray-50 border-t flex flex-col md:flex-row gap-2 md:justify-end">
                            <button onClick={() => setGpsBloqueio(null)}
                                className="px-5 py-2 bg-white border border-gray-300 text-gray-600 text-sm font-medium rounded-full">
                                Fechar
                            </button>
                            <button onClick={() => setGpsMapaAberto(true)}
                                className="px-5 py-2 bg-primary hover:bg-primaryDark text-white text-sm font-semibold rounded-full shadow-sm flex items-center justify-center gap-2">
                                <MapPin className="h-4 w-4" /> Definir ponto agora
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <ModalPontoGps
                aberto={gpsMapaAberto}
                onFechar={() => setGpsMapaAberto(false)}
                clienteUuid={gpsBloqueio?.clienteUuid || null}
                clienteNome={clienteSelecionado?.NomeFantasia || clienteSelecionado?.Nome || ''}
                pontoAtual={clienteSelecionado?.Ponto_GPS || null}
                origem="PEDIDO"
                onSalvo={(ponto, r) => {
                    const statusRetry = gpsBloqueio?.statusEnvio || 'ENVIAR';
                    setGpsMapaAberto(false);
                    setGpsBloqueio(null);
                    if (ponto && !r?.offline && !r?.pendente) {
                        if (clienteSelecionado) clienteSelecionado.Ponto_GPS = ponto;
                        toast.success('Ponto GPS salvo! Enviando o pedido…');
                        setTimeout(() => handleSalvar(statusRetry), 400);
                    } else if (r?.offline) {
                        toast('Sem internet: o ponto será enviado quando o sinal voltar. Tente enviar o pedido novamente mais tarde.', { icon: '📵' });
                    }
                }}
            />

            <ModalCadastroACorrigir dados={cadastroBloqueio} onFechar={() => setCadastroBloqueio(null)} />

            {/* Bloqueio do servidor: cliente sem WhatsApp não envia (resolve na hora, com o cliente na frente) */}
            {whatsappBloqueio && !whatsappModalAberto && (
                <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
                        <div className="bg-red-600 px-5 py-4 flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <div className="bg-white/20 rounded-full p-2">
                                    <MessageCircle className="h-6 w-6 text-white" />
                                </div>
                                <h2 className="text-white font-bold text-lg leading-tight">Cliente sem WhatsApp</h2>
                            </div>
                            <button onClick={() => setWhatsappBloqueio(null)} aria-label="Fechar" className="text-white/80 hover:text-white p-1">
                                <X className="h-5 w-5" />
                            </button>
                        </div>
                        <div className="px-5 py-4">
                            <p className="text-sm text-gray-700 leading-relaxed">{whatsappBloqueio.mensagem}</p>
                        </div>
                        <div className="px-5 py-3 bg-gray-50 border-t flex flex-col md:flex-row gap-2 md:justify-end">
                            <button onClick={() => setWhatsappBloqueio(null)}
                                className="px-5 py-2.5 bg-white border border-gray-300 text-gray-600 text-sm font-medium rounded-full min-h-[44px]">
                                Fechar
                            </button>
                            <button onClick={() => setWhatsappModalAberto(true)}
                                className="px-5 py-2.5 bg-primary hover:bg-primaryDark text-white text-sm font-semibold rounded-full shadow-sm flex items-center justify-center gap-2 min-h-[44px]">
                                <MessageCircle className="h-4 w-4" /> Pegar o WhatsApp agora
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <ModalWhatsappCliente
                aberto={whatsappModalAberto}
                onFechar={() => setWhatsappModalAberto(false)}
                clienteUuid={whatsappBloqueio?.clienteUuid || clienteId || null}
                clienteNome={whatsappBloqueio?.clienteNome || clienteSelecionado?.NomeFantasia || clienteSelecionado?.Nome || ''}
                numeroAtual={clienteSelecionado?.Telefone_Celular || ''}
                rotuloSalvar={whatsappBloqueio ? 'Salvar e enviar o pedido' : 'Salvar WhatsApp'}
                onSalvo={(r) => {
                    const bloqueio = whatsappBloqueio;
                    setWhatsappModalAberto(false);
                    setWhatsappBloqueio(null);
                    setAvisoWhatsappDismissed(true);
                    // Reflete na lista já carregada (evita o aviso reaparecer e o bloqueio repetir)
                    if (r?.numero && clienteSelecionado) clienteSelecionado.Telefone_Celular = r.numero;
                    if (!bloqueio) {
                        if (r?.numero) toast.success('WhatsApp salvo no cadastro do cliente.');
                        return;
                    }
                    // Veio de um envio recusado: reenvia sozinho — o vendedor não clica "Enviar" de novo
                    if (r?.numero) toast.success('WhatsApp salvo! Enviando o pedido…');
                    else toast('Motivo registrado. Enviando o pedido…', { icon: '📝' });
                    setTimeout(() => handleSalvar(bloqueio.statusEnvio || 'ENVIAR'), 400);
                }}
            />

            {/* Popup de info do cliente (read-only) */}
            {showClientePopup && clienteSelecionado && (
                <ClientePopup
                    cliente={clienteSelecionado}
                    onClose={() => setShowClientePopup(false)}
                />
            )}

            {/* Alerta de GPS faltante no cliente */}
            {clienteSelecionado && !clienteSelecionado.Ponto_GPS && !alertaGpsDismissed && (
                <AlertaGpsFaltante
                    nomeCliente={clienteSelecionado.NomeFantasia || clienteSelecionado.Nome}
                    onAbrirClientePopup={() => { setAlertaGpsDismissed(true); setShowClientePopup(true); }}
                    onContinuar={() => setAlertaGpsDismissed(true)}
                />
            )}

            {/* Modal de Busca de Cliente (Tela Cheia) */}
            {showClienteModal && (
                <div className="fixed inset-0 z-50 bg-gray-50 flex flex-col">
                    <div className="flex items-center gap-3 px-3 py-3 border-b border-gray-200 bg-white shadow-sm">
                        <button onClick={() => setShowClienteModal(false)} className="text-gray-600 p-1.5 rounded-full hover:bg-gray-100 active:bg-gray-200 transition-colors">
                            <ArrowLeft className="h-6 w-6" />
                        </button>
                        <div className="flex-1 relative">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
                            <input
                                autoFocus
                                type="text"
                                className="w-full pl-10 pr-10 py-2.5 text-base font-semibold text-gray-900 bg-gray-50 border border-transparent rounded outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 focus:bg-white placeholder-gray-400 transition-colors"
                                placeholder="Razão, fantasia ou CNPJ/CPF..."
                                value={clienteSearchText}
                                onChange={e => setClienteSearchText(e.target.value)}
                            />
                            {clienteSearchText && (
                                <button onClick={() => setClienteSearchText('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 p-1.5 hover:text-gray-600 bg-white rounded-full">
                                    <X className="h-4 w-4" />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto bg-gray-50 px-3 pb-6 pt-3">
                        <div className="space-y-2">
                            {clientesBusca.slice(0, 50).map(c => (
                                <div
                                    key={c.UUID}
                                    className="bg-white p-4 rounded shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-gray-100 cursor-pointer active:bg-blue-50 active:border-blue-100 transition-colors"
                                    onClick={() => {
                                        if (clienteId !== c.UUID) {
                                            // Cadastro fiscal é por cliente: a resposta "com nota" tem de ser dada de novo
                                            setNfBonificacao(null);
                                            // Horário e frete também são daquele cliente (vale mesmo se o anterior
                                            // foi recusado e o campo ficou vazio). Só aqui: edição e rascunho não passam por este clique
                                            setHoraEntrega('');
                                            setValorFrete('');
                                            // Endereço digitado e link da localização também são daquele cliente
                                            setEnderecoEntrega('');
                                            setLinkLocalizacao('');
                                        }
                                        if (clienteId && clienteId !== c.UUID) {
                                            setAvisoSemConfirmacao('');
                                            setItensMap(new Map());
                                            setCondicaoPagamentoId('');
                                            setObservacoes('');
                                            setCanalOrigem('');
                                            setIsEncaixe(false);
                                        }
                                        setClienteId(c.UUID);
                                        setShowClienteModal(false);
                                        setClienteSearchText(c.NomeFantasia || c.Nome);
                                        // A data e a condição de pagamento padrão serão atualizadas pelo useEffect de clienteId
                                    }}
                                >
                                    <div className="font-bold text-[15px] text-gray-900 mb-1 leading-tight tracking-tight break-words">{nomeVenda(c).principal}</div>
                                    {nomeVenda(c).secundario && (
                                        <div className="text-[12px] text-gray-600 mb-1 leading-tight break-words">Razão: {nomeVenda(c).secundario}</div>
                                    )}
                                    <div className="text-[13px] text-gray-500 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-medium">
                                        <span>{c.Documento || 'S/ Documento'}</span>
                                        {c.End_Cidade && (
                                            <>
                                                <span className="text-gray-300">•</span>
                                                <span>{c.End_Cidade}</span>
                                            </>
                                        )}
                                    </div>
                                    {c.Dia_de_entrega && (
                                        <div className="mt-2.5 inline-block bg-blue-50/70 text-blue-700 text-[11px] font-bold tracking-tight px-1.5 py-0.5 rounded border border-blue-100">
                                            Rota: {c.Dia_de_entrega}
                                        </div>
                                    )}
                                </div>
                            ))}
                            {clientesBusca.length === 0 && (
                                <div className="p-10 text-center text-gray-500 flex flex-col items-center">
                                    <Search className="h-10 w-10 text-gray-300 mb-2" />
                                    <p className="text-[15px] font-bold text-gray-700">Nenhum cliente com esse nome</p>
                                    <p className="text-[13px] mt-1 text-gray-400">Tente buscar de outra forma ou pelo CNPJ.</p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* ===== MODAL: AVISO DE PEDIDO DUPLICADO ===== */}
            {showModalDuplicata && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 px-0 sm:px-4">
                    <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[90vh] flex flex-col">
                        {/* Header */}
                        <div className="bg-orange-500 rounded-t-2xl sm:rounded-t-2xl px-4 py-3 flex items-start gap-3">
                            <AlertCircle className="h-6 w-6 text-white shrink-0 mt-0.5" />
                            <div>
                                <p className="text-white font-bold text-base leading-tight">Pedido duplicado detectado!</p>
                                <p className="text-orange-100 text-xs mt-0.5">
                                    Já existe {pedidosDuplicados.length === 1 ? 'um pedido' : `${pedidosDuplicados.length} pedidos`} para este cliente nesta data de entrega.
                                </p>
                            </div>
                        </div>

                        {/* Corpo — lista de pedidos existentes */}
                        <div className="overflow-y-auto flex-1 px-4 py-3 space-y-3">
                            {avisarPendenteNaDuplicata && (
                                <p data-aviso="envio-pendente" className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm font-semibold leading-snug">
                                    Um destes pode ser o pedido que você acabou de tentar enviar.
                                </p>
                            )}
                            {pedidosDuplicados.map((ped, idx) => (
                                <div key={ped.id} className="border border-orange-200 rounded-lg bg-orange-50 p-3">
                                    <div className="flex items-center justify-between mb-1.5">
                                        <span className="font-bold text-orange-800 text-sm">
                                            {ped.especial ? 'Especial' : ped.bonificacao ? 'Bonificação' : 'Pedido'}
                                            {ped.numero ? ` #${ped.numero}` : ' (rascunho)'}
                                        </span>
                                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                                            ped.statusEnvio === 'ENVIAR' || ped.statusEnvio === 'RECEBIDO' ? 'bg-green-100 text-green-700' :
                                            ped.statusEnvio === 'SINCRONIZANDO' ? 'bg-blue-100 text-blue-700' :
                                            'bg-gray-100 text-gray-600'
                                        }`}>
                                            {ped.statusEnvio === 'ABERTO' ? 'Rascunho' :
                                             ped.statusEnvio === 'ENVIAR' ? 'Enviado' :
                                             ped.statusEnvio === 'SINCRONIZANDO' ? 'Sincronizando' :
                                             ped.statusEnvio === 'RECEBIDO' ? 'Recebido' :
                                             ped.statusEnvio}
                                        </span>
                                    </div>
                                    {ped.vendedorNome && (
                                        <p className="text-xs text-gray-500 mb-1.5">Vendedor: <b>{ped.vendedorNome}</b></p>
                                    )}
                                    {ped.nomeCondicaoPagamento && (
                                        <p className="text-xs text-gray-500 mb-1.5">Condição: <b>{ped.nomeCondicaoPagamento}</b></p>
                                    )}
                                    <div className="space-y-0.5">
                                        {ped.itens.map((item, i) => (
                                            <div key={i} className="flex justify-between text-xs text-gray-700">
                                                <span className="truncate mr-2 flex-1">{item.nome}</span>
                                                <span className="shrink-0 text-gray-500">{item.quantidade} × R$ {item.valor.toFixed(2).replace('.', ',')}</span>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="mt-2 pt-2 border-t border-orange-200 flex justify-between text-sm font-bold text-orange-800">
                                        <span>Total</span>
                                        <span>R$ {ped.total.toFixed(2).replace('.', ',')}</span>
                                    </div>
                                </div>
                            ))}

                            {/* Checkbox de responsabilidade */}
                            <label className="flex items-start gap-3 cursor-pointer bg-red-50 border border-red-200 rounded-lg p-3 mt-1">
                                <input
                                    type="checkbox"
                                    className="mt-0.5 w-5 h-5 accent-red-600 shrink-0"
                                    checked={duplicataAceitouResponsabilidade}
                                    onChange={e => setDuplicataAceitouResponsabilidade(e.target.checked)}
                                />
                                <span className="text-sm text-red-800 font-semibold leading-snug">
                                    Estou ciente que este é um pedido duplicado e assumo total responsabilidade por pedidos e devoluções decorrentes desta ação.
                                </span>
                            </label>
                        </div>

                        {/* Botões */}
                        <div className="px-4 py-3 border-t border-gray-100 flex gap-2">
                            <button
                                onClick={() => { setShowModalDuplicata(false); setPendingSalvarStatus(null); }}
                                className="flex-1 py-2.5 rounded-lg border border-gray-300 text-gray-700 font-semibold text-sm"
                            >
                                Voltar e corrigir
                            </button>
                            <button
                                disabled={!duplicataAceitouResponsabilidade || saving}
                                onClick={() => {
                                    duplicataConfirmadaRef.current = true;
                                    setDuplicataConfirmada(true);
                                    setShowModalDuplicata(false);
                                    const status = pendingSalvarStatus;
                                    setPendingSalvarStatus(null);
                                    // Chama handleSalvar diretamente — ref já está true, sem problema de closure
                                    handleSalvar(status);
                                }}
                                className={`flex-1 py-2.5 rounded-lg font-bold text-sm transition-colors ${
                                    duplicataAceitouResponsabilidade && !saving
                                        ? 'bg-orange-500 text-white'
                                        : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                                }`}
                            >
                                Confirmar e continuar
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal do "Repetir último pedido". Dois modos, sem meio-termo:
                - SEM divergência: lista somente leitura (fiel ao último pedido), confirma e substitui o carrinho.
                - COM divergência: lista os motivos em vermelho, bloqueado, nada entra no carrinho. */}
            {modalRepetir && (
                <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 px-0 sm:px-4">
                    <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] sm:max-h-[85vh] flex flex-col">
                        {modalRepetir.divergencias.length > 0 ? (
                            <>
                                {/* Header — bloqueado */}
                                <div className="px-4 py-3.5 border-b border-gray-100 flex items-start gap-3">
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-gray-900 text-base leading-tight">Não é possível repetir o pedido #{ultimoPedido?.numero}</p>
                                    </div>
                                    <button onClick={fecharModalRepetir} className="text-gray-400 hover:text-gray-600 p-1 -mr-1 shrink-0">
                                        <X className="h-5 w-5" />
                                    </button>
                                </div>

                                <div className="overflow-y-auto flex-1 px-4 py-3 space-y-2">
                                    {modalRepetir.divergencias.map((d, i) => (
                                        <div key={i} className="flex items-start gap-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                                            <span>{d}</span>
                                        </div>
                                    ))}
                                    <p className="text-sm text-gray-600 pt-1">Para não errar o pedido, monte-o manualmente.</p>
                                </div>

                                <div className="px-4 py-3 border-t border-gray-100">
                                    <button
                                        type="button"
                                        onClick={fecharModalRepetir}
                                        className="w-full min-h-[44px] py-2.5 rounded-full bg-primary hover:bg-primaryDark text-white font-bold text-sm shadow-sm"
                                    >
                                        Entendi
                                    </button>
                                </div>
                            </>
                        ) : (
                            <>
                                {/* Header — sem divergência */}
                                <div className="px-4 py-3.5 border-b border-gray-100 flex items-start gap-3">
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-gray-900 text-base leading-tight">Repetir pedido #{ultimoPedido?.numero} de {fmtData(ultimoPedido?.dataVenda || ultimoPedido?.createdAt)}</p>
                                        <p className="text-xs text-gray-500 mt-0.5">{modalRepetir.condicaoUltimo?.nomeCondicao}</p>
                                    </div>
                                    <button onClick={fecharModalRepetir} disabled={aplicandoRepetir} className="text-gray-400 hover:text-gray-600 p-1 -mr-1 shrink-0 disabled:opacity-50">
                                        <X className="h-5 w-5" />
                                    </button>
                                </div>

                                {modalRepetir.substituir && (
                                    <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 font-medium">
                                        O carrinho já tem itens — ao confirmar, ele será <b>SUBSTITUÍDO</b> pelos itens abaixo.
                                    </div>
                                )}

                                {/* Lista em cards, somente leitura */}
                                <div className="overflow-y-auto flex-1 px-4 py-3 space-y-2">
                                    {modalRepetir.itens.map(l => (
                                        <div key={l.produtoId} className="rounded-xl border border-gray-200 bg-white p-3 flex items-center justify-between gap-3">
                                            <div className="min-w-0">
                                                <p className="text-sm font-semibold text-gray-800 leading-tight line-clamp-2">{l.nome}</p>
                                                <p className="text-[11px] text-gray-500 mt-0.5">{l.quantidade} {l.unidade} × R$ {l.valorUnitario.toFixed(2).replace('.', ',')}</p>
                                            </div>
                                            <span className="text-sm font-bold text-gray-900 shrink-0">R$ {(l.quantidade * l.valorUnitario).toFixed(2).replace('.', ',')}</span>
                                        </div>
                                    ))}
                                </div>

                                {/* Total */}
                                <div className="px-4 py-2 border-t border-gray-100 flex items-center justify-between">
                                    <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Total</span>
                                    <span className="text-base font-bold text-gray-900">R$ {modalRepetir.total.toFixed(2).replace('.', ',')}</span>
                                </div>

                                {/* Botões */}
                                <div className="px-4 py-3 border-t border-gray-100 flex gap-2">
                                    <button
                                        type="button"
                                        onClick={fecharModalRepetir}
                                        disabled={aplicandoRepetir}
                                        className="flex-1 min-h-[44px] py-2.5 rounded-full border border-gray-300 text-gray-700 font-semibold text-sm disabled:opacity-50"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        type="button"
                                        onClick={confirmarRepetirPedido}
                                        disabled={aplicandoRepetir}
                                        className="flex-[2] min-h-[44px] py-2.5 rounded-full bg-primary hover:bg-primaryDark text-white font-bold text-sm shadow-sm disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    >
                                        {aplicandoRepetir ? 'Repetindo…' : 'Repetir pedido'}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default NovoPedido;
