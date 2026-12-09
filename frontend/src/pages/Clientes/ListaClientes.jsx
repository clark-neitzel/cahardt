
import React, { useCallback, useEffect, useRef, useState } from 'react';
import SeloMatrizFilial from '../../components/SeloMatrizFilial';
import { useNavigate, useSearchParams } from 'react-router-dom';
import clienteService from '../../services/clienteService';
import vendedorService from '../../services/vendedorService';
import cadastroPendenciasService from '../../services/cadastroPendenciasService';
import tabelaPrecoService from '../../services/tabelaPrecoService';
import fornecedorService from '../../services/fornecedorService';
import { Search, MapPin, Phone, User, Users, Filter, Settings, X, Save, AlertTriangle, MessageCircle, AlertCircle, UserPlus, Building2, ArrowRight, Map as MapIcon, ClipboardCheck, SlidersHorizontal } from 'lucide-react';
import SelectBusca from '../../components/SelectBusca';
import MultiSelect from '../../components/MultiSelect';
import SeloRegime, { clienteEhPJ } from '../../components/SeloRegime';
import SeloInadimplencia from '../../components/SeloInadimplencia';
import SeloCorrigirCadastro from '../../components/SeloCorrigirCadastro';
import PopupContasEmAberto from '../../components/PopupContasEmAberto';
import SeloWhatsappCliente, { LegendaSeloWhatsapp } from '../../components/SeloWhatsappCliente';
import whatsappClientesService from '../../services/whatsappClientesService';
import { opcoesVendedorFiltro, somenteAtivos } from '../../utils/vendedoresFiltro';
import { useFiltroSalvo } from '../../hooks/useFiltrosSalvos';
import { useAuth } from '../../contexts/AuthContext';
import EstadoVazio from '../../components/EstadoVazio';
import CampoNumero from '../../components/CampoNumero';

// Botões de ferramenta do cabeçalho (computador) e da faixa de atalhos (celular/iPad em pé).
const BTN_FERRAMENTA = 'shrink-0 px-3.5 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center gap-1.5 min-h-[38px] whitespace-nowrap';
const BTN_ATALHO = 'shrink-0 px-3.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center gap-1.5 min-h-[44px] whitespace-nowrap';
const CIDADE_SEM_VALOR_PADRAO = '__sem_cidade__'; // o backend devolve o valor real em `valorSemCidade`

const DIAS_SEMANA = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM', 'N/D'];

// ─────────────────────────────────────────────────────────────────────────────
// Filtro de SITUAÇÃO DO WHATSAPP.
//
// A classificação é do BACKEND (whatsappClienteService.SITUACOES / whereSituacao):
// a tela só manda `GET /clientes?whatsapp=<valor>`, que filtra a BASE INTEIRA e
// devolve `meta.total` já filtrado — por isso o rodapé "N clientes encontrados" e
// a paginação acertam sozinhos. NÃO reimplementar a regra aqui: a lista é paginada
// no servidor (25 por página), então filtrar em memória filtraria a PÁGINA e não a
// base. Como "WhatsApp em uso" é minoria, a página 1 viria vazia e se leria como
// "não existe ninguém com WhatsApp" — exatamente a conclusão falsa a evitar.
// Valor desconhecido o backend IGNORA (vira "todos"), nunca 400: JS antigo em cache
// depois de um deploy não pode derrubar as telas que consomem /clientes.
//
// ⚠️ VOCABULÁRIO — regra do projeto, não mexer:
// o sistema NUNCA confere se o número é mesmo do cliente. Ele só sabe se JÁ SAIU
// MENSAGEM NOSSA para aquele número. Por isso "confirmado", "validado",
// "verificado", "entregue" e "cliente recebeu" são PROIBIDOS em rótulo, ajuda e
// legenda — escrever isso faria o vendedor parar de conferir o número achando que
// o app já conferiu por ele.
//
// ARRAY, nunca Fragment (<>…</>): o SelectBusca varre os filhos para montar o menu,
// e um Fragment o faz abrir VAZIO — falha que nem o build nem o curl pegam, só
// clicando.
// Filtro de regime tributário (backend: ?regime=). ARRAY, nunca Fragment.
const OPCOES_REGIME = [
    { valor: 'todos', rotulo: 'Todos' },
    { valor: 'SIMPLES', rotulo: 'Simples' },
    { valor: 'MEI', rotulo: 'MEI' },
    { valor: 'NORMAL', rotulo: 'Regime normal' },
    { valor: 'DESCONHECIDO', rotulo: 'Não identificado' },
    { valor: 'NAO_CONSULTADO', rotulo: 'Não consultado' },
];

const SITUACOES_WHATSAPP = [
    { valor: '', rotulo: 'Todos' },
    { valor: 'EM_USO', rotulo: 'WhatsApp em uso' },
    { valor: 'SEM_HISTORICO', rotulo: 'Sem histórico' },
    { valor: 'COM_PROBLEMA', rotulo: 'Número com problema' },
    { valor: 'SEM_NUMERO', rotulo: 'Sem número' },
    { valor: 'DISPENSADO', rotulo: 'Dispensado' },
];

// Ajuda por situação: o rótulo é curto e o usuário precisa saber o que ele mede.
// A de SEM_NUMERO diz que ser a maioria é o retrato do cadastro e NÃO defeito — na
// base real a maior parte dos clientes está sem o campo Celular/WhatsApp, e a tela
// não pode dar a entender que o filtro está errado.
const AJUDA_WHATSAPP = {
    EM_USO: 'Já saiu mensagem nossa para o número. Não quer dizer que o cliente respondeu, nem que alguém conferiu se o número é mesmo dele.',
    SEM_HISTORICO: 'Tem número no cadastro, mas ainda não saiu nenhuma mensagem nossa para ele.',
    // NÃO escrever "não foi entregue": afirmaria que o sistema sabe sobre entrega, e
    // ele não sabe (não há retorno de entrega do bot) — e ainda convidaria a ler o
    // selo verde como "foi entregue". O fato é que o WhatsApp RECUSOU o envio.
    COM_PROBLEMA: 'Na última tentativa, o WhatsApp da empresa recusou o envio por causa desse número — é caso de o escritório conferir o número.',
    SEM_NUMERO: 'Cadastro sem número no campo Celular/WhatsApp, o único que o sistema usa para mandar mensagem. É normal ser a maior parte da lista: mostra quantos cadastros ainda estão sem o número.',
    DISPENSADO: 'Sem número, mas com justificativa registrada pelo vendedor e ainda dentro da validade.',
};

const ListaClientes = () => {
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const { user } = useAuth();
    const permsUser = user?.permissoes || {};
    const podeCadastrar = permsUser.admin || permsUser.clientes?.edit;
    const podeVerFornecedores = permsUser.admin || permsUser.Pode_Acessar_Fornecedores || permsUser.clientes?.edit;
    const [pedidosInativacao, setPedidosInativacao] = useState(0); // selo do botão "Cadastros a acertar"
    const [nomesACorrigir, setNomesACorrigir] = useState(0); // total de nomes a corrigir (CPF 1 palavra + CNPJ sem fantasia)

    const getSaved = (key, defaultVal) => {
        const saved = localStorage.getItem(`clientesFiltro_${key}`);
        return saved !== null ? saved : defaultVal;
    };
    const saveToLocal = (key, val) => {
        if (val) localStorage.setItem(`clientesFiltro_${key}`, val);
        else localStorage.removeItem(`clientesFiltro_${key}`);
    };

    const initialSearch = searchParams.get('search') !== null ? searchParams.get('search') : getSaved('search', '');
    const initialPage = parseInt(searchParams.get('page')) || 1;
    const initialLimit = parseInt(searchParams.get('limit')) || parseInt(getSaved('limit', '25'));
    const initialVendedor = searchParams.get('idVendedor') !== null ? searchParams.get('idVendedor') : getSaved('idVendedor', '');
    const initialDiaEntrega = searchParams.get('diaEntrega') !== null ? searchParams.get('diaEntrega') : getSaved('diaEntrega', '');
    const initialDiaVenda = searchParams.get('diaVenda') !== null ? searchParams.get('diaVenda') : getSaved('diaVenda', '');
    const initialCondPadrão = searchParams.get('condicaoPagamento') !== null ? searchParams.get('condicaoPagamento') : getSaved('condicaoPagamento', '');
    const initialCondPermitida = searchParams.get('condicaoPermitida') !== null ? searchParams.get('condicaoPermitida') : getSaved('condicaoPermitida', '');
    const rawSemVenda = searchParams.get('semVenda') !== null ? searchParams.get('semVenda') : getSaved('semVenda', '');
    // Formato antigo do filtro ('30', '90'...) vira faixa com só o "De" preenchido
    const initialSemVenda = /^\d+$/.test(rawSemVenda) ? 'faixa' : rawSemVenda;
    const initialSemVendaDe = searchParams.get('semVendaDe') !== null ? searchParams.get('semVendaDe') : getSaved('semVendaDe', /^\d+$/.test(rawSemVenda) ? rawSemVenda : '');
    const initialSemVendaAte = searchParams.get('semVendaAte') !== null ? searchParams.get('semVendaAte') : getSaved('semVendaAte', '');
    const initialPerfil = searchParams.get('perfil') !== null ? searchParams.get('perfil') : getSaved('perfil', '');

    // Estados de Dados
    const [clientes, setClientes] = useState([]);
    const [vendedores, setVendedores] = useState([]);
    const [condicoesPagamento, setCondicoesPagamento] = useState([]);
    const [loading, setLoading] = useState(true);
    const [totalPages, setTotalPages] = useState(1);
    const [totalRegistros, setTotalRegistros] = useState(0);
    // Falha ao CARREGAR é diferente de lista vazia. Sem este estado, um 500 caía num
    // catch que só logava no console e a tela mostrava "0 clientes encontrados" +
    // "Nenhum cliente encontrado" — um zero com cara de resposta legítima. Com o filtro
    // de WhatsApp isso vira conclusão falsa ("não existe ninguém com WhatsApp em uso"),
    // que é exatamente o que o vocabulário desta tela existe para impedir.
    const [erroCarga, setErroCarga] = useState(null);

    // Filtros
    const [search, setSearch] = useState(initialSearch);
    const [page, setPage] = useState(initialPage);
    const [limit, setLimit] = useState(initialLimit);
    const [activeTab, setActiveTab] = useState(getSaved('activeTab', 'ativos'));
    const [idVendedor, setIdVendedor] = useState(initialVendedor);
    const [diaEntrega, setDiaEntrega] = useState(initialDiaEntrega);
    const [diaVenda, setDiaVenda] = useState(initialDiaVenda);
    const [condicaoPagamento, setCondicaoPagamento] = useState(initialCondPadrão);
    const [condicaoPermitida, setCondicaoPermitida] = useState(initialCondPermitida);
    const [semVenda, setSemVenda] = useState(initialSemVenda);
    const [semVendaDe, setSemVendaDe] = useState(initialSemVendaDe);
    const [semVendaAte, setSemVendaAte] = useState(initialSemVendaAte);
    const [perfil, setPerfil] = useState(initialPerfil);
    const [showFilters, setShowFilters] = useState(false);
    const [maisFiltros, setMaisFiltros] = useState(false); // painel "Mais filtros" (não persiste: o contador e as etiquetas já avisam)

    // Cidades marcadas — padrão do projeto (por usuário e por tela). Guarda o NOME exato
    // gravado no cadastro (+ '__sem_cidade__'); se uma cidade salva deixar de existir nas
    // opções, ela continua filtrando e aparecendo na etiqueta, e pode ser removida.
    const [cidadesSalvas, setCidades] = useFiltroSalvo('lista-clientes:cidades', []);
    const cidades = Array.isArray(cidadesSalvas) ? cidadesSalvas.filter(c => typeof c === 'string' && c) : [];
    const cidadesChave = cidades.join('|');
    // Opções do filtro de cidade (respeitam escopo do usuário + aba Ativos/Inativos). `aba` diz
    // a qual aba o número pertence — evita mostrar total de "ativos" enquanto a aba já é outra.
    const [cidadesApi, setCidadesApi] = useState(null); // { aba, data, semCidade, totalClientes, valorSemCidade }
    const [cidadesErro, setCidadesErro] = useState(false); // a chamada de opções falhou (menu avisa em vez de "Nenhuma opção")

    // Situação do WhatsApp — ÚNICO filtro desta tela no padrão do projeto
    // (`useFiltrosSalvos`: salvo por USUÁRIO e por tela). Os outros 9 seguem no
    // mecanismo antigo da tela (`clientesFiltro_*`, sem usuário) de propósito:
    // migrá-los agora apagaria o filtro salvo de todo mundo que está usando o app
    // agora. Dois mecanismos convivendo aqui é decisão consciente.
    const [whatsapp, setWhatsapp] = useFiltroSalvo('lista-clientes:whatsapp', '');
    // Link compartilhado manda: `?whatsapp=` na URL vence o que estava salvo. O hook
    // prioriza o localStorage, então o valor da URL é reaplicado uma vez na abertura.
    // Congelado no 1º render para não depender da ordem em que os efeitos rodam (o
    // efeito de sync reescreve a URL a partir do estado logo em seguida).
    const [regime, setRegime] = useFiltroSalvo('lista-clientes:regime', 'todos');
    // Filtro "Cadastro a corrigir" ('' = todos | '1' = só os que precisam de correção de nome)
    const [cadastroACorrigir, setCadastroACorrigir] = useFiltroSalvo('lista-clientes:cadastroACorrigir', '');
    const [whatsappDaUrl] = useState(() => searchParams.get('whatsapp'));
    useEffect(() => {
        const bruto = whatsappDaUrl !== null ? whatsappDaUrl : whatsapp;
        // Valor DESCONHECIDO (localStorage de uma versão antiga, URL digitada à mão)
        // volta para "Todos". O backend ignora o que não conhece, então manter o valor
        // faria a tela afirmar que há filtro enquanto mostra a base inteira — e ainda
        // somaria 1 em "filtros ativos". Mentira silenciosa é pior que filtro nenhum.
        const conhecido = SITUACOES_WHATSAPP.some(s => s.valor === bruto);
        setWhatsapp(conhecido ? bruto : '');
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Interruptor do selo nas linhas (`mostrarSeloNasListas`). Leitura SOLTA, igual a
    // Rota e Painel de Atendimentos: se falhar (sem rede, backend antigo) o selo
    // simplesmente não aparece — em silêncio, sem toast e sem tela vermelha. O FILTRO
    // funciona de qualquer jeito; esta flag só controla o desenho na linha.
    const [mostrarSeloWhats, setMostrarSeloWhats] = useState(false);
    useEffect(() => {
        whatsappClientesService.config()
            .then(cfg => setMostrarSeloWhats(cfg?.mostrarSeloNasListas === true))
            .catch(() => setMostrarSeloWhats(false));
    }, []);

    // Seleção em Lote
    const [selectedIds, setSelectedIds] = useState([]);
    const [selecaoMobile, setSelecaoMobile] = useState(false); // modo seleção no celular (mostra os checkboxes)
    const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
    const [batchData, setBatchData] = useState({ idVendedor: '', Dia_de_entrega: '', Dia_de_venda: '', ehCliente: '', tambemFornecedor: '' });

    // Modal de Inadimplência
    const [clienteInadimplente, setClienteInadimplente] = useState(null); // { nome, uuid }

    // Selo com os pedidos de inativação esperando decisão (só para quem edita clientes)
    useEffect(() => {
        if (!podeCadastrar) return;
        cadastroPendenciasService.contagemInativacoes().then((r) => setPedidosInativacao(r?.pendentes || 0)).catch(() => {});
        cadastroPendenciasService.nomePendencias()
            .then((r) => setNomesACorrigir((r?.contagem?.cpfNomeUnico || 0) + (r?.contagem?.cnpjSemFantasia || 0)))
            .catch(() => {});
    }, [podeCadastrar]);

    // Carregar dados de apoio
    useEffect(() => {
        const load = async () => {
            try {
                const [vends, conds] = await Promise.all([
                    // Filtro: inclui inativos (cliente antigo pode estar no nome deles).
                    vendedorService.listarParaFiltro(),
                    tabelaPrecoService.listar(true)
                ]);
                setVendedores(vends);
                setCondicoesPagamento(conds);
            } catch (e) {
                console.error('Erro ao carregar filtros', e);
            }
        };
        load();
    }, []);

    // Opções de cidade: recarrega quando a aba Ativos/Inativos troca (mesma semântica da listagem)
    // e depois de qualquer alteração em lote (ativar/desativar muda os totais e o subtítulo).
    // O contador `cidadesReq` descarta resposta velha (troca de aba com a anterior ainda voltando).
    const cidadesReq = useRef(0);
    const carregarCidades = useCallback(() => {
        const id = ++cidadesReq.current;
        const aba = activeTab;
        setCidadesErro(false);
        clienteService.cidadesOpcoes(aba === 'ativos' ? 'true' : 'false')
            .then((r) => {
                if (id !== cidadesReq.current) return;
                setCidadesApi({ aba, data: Array.isArray(r?.data) ? r.data : [], semCidade: Number(r?.semCidade) || 0, totalClientes: typeof r?.totalClientes === 'number' ? r.totalClientes : null, valorSemCidade: r?.valorSemCidade || CIDADE_SEM_VALOR_PADRAO });
            })
            .catch(() => {
                if (id !== cidadesReq.current) return;
                setCidadesApi(null);
                setCidadesErro(true);
            });
    }, [activeTab]);
    useEffect(() => { carregarCidades(); }, [carregarCidades]);

    // Sync State -> URL e LocalStorage
    useEffect(() => {
        const params = {};
        if (search) params.search = search;
        if (page > 1) params.page = page;
        if (limit !== 25) params.limit = limit;
        if (idVendedor) params.idVendedor = idVendedor;
        if (diaEntrega) params.diaEntrega = diaEntrega;
        if (diaVenda) params.diaVenda = diaVenda;
        if (condicaoPagamento) params.condicaoPagamento = condicaoPagamento;
        if (condicaoPermitida) params.condicaoPermitida = condicaoPermitida;
        if (semVenda) params.semVenda = semVenda;
        if (semVenda === 'faixa' && semVendaDe) params.semVendaDe = semVendaDe;
        if (semVenda === 'faixa' && semVendaAte) params.semVendaAte = semVendaAte;
        if (perfil) params.perfil = perfil;
        if (whatsapp) params.whatsapp = whatsapp;
        if (regime && regime !== 'todos') params.regime = regime;
        if (cadastroACorrigir) params.cadastroACorrigir = cadastroACorrigir;
        setSearchParams(params, { replace: true });

        saveToLocal('search', search);
        saveToLocal('limit', limit !== 25 ? limit.toString() : '');
        saveToLocal('idVendedor', idVendedor);
        saveToLocal('diaEntrega', diaEntrega);
        saveToLocal('diaVenda', diaVenda);
        saveToLocal('condicaoPagamento', condicaoPagamento);
        saveToLocal('condicaoPermitida', condicaoPermitida);
        saveToLocal('semVenda', semVenda);
        saveToLocal('semVendaDe', semVendaDe);
        saveToLocal('semVendaAte', semVendaAte);
        saveToLocal('perfil', perfil);
        saveToLocal('activeTab', activeTab);
        // `whatsapp` NÃO tem saveToLocal: quem o persiste é o useFiltroSalvo (por
        // usuário). Aqui ele entra só no sync da URL — e PRECISA estar nas deps abaixo,
        // senão o endereço não acompanha a troca do filtro e o link copiado abriria
        // outra situação.
    }, [search, page, limit, idVendedor, diaEntrega, diaVenda, condicaoPagamento, condicaoPermitida, semVenda, semVendaDe, semVendaAte, perfil, whatsapp, regime, cadastroACorrigir, activeTab, setSearchParams]);

    const fetchClientes = async () => {
        setLoading(true);
        setErroCarga(null);
        try {
            const ativo = activeTab === 'ativos';
            const data = await clienteService.listar({
                page, limit, search, ativo, idVendedor, diaEntrega, diaVenda,
                condicaoPagamento, condicaoPermitida, perfil,
                cidade: cidadesChave || undefined,
                semVenda: semVenda === 'nunca' ? 'nunca' : undefined,
                semVendaDe: semVenda === 'faixa' ? semVendaDe : undefined,
                semVendaAte: semVenda === 'faixa' ? semVendaAte : undefined,
                // `|| undefined` para "Todos" não virar `whatsapp=` vazio na query.
                whatsapp: whatsapp || undefined,
                regime: regime && regime !== 'todos' ? regime : undefined,
                cadastroACorrigir: cadastroACorrigir ? 1 : undefined
            });
            setClientes(data.data);
            setTotalPages(data.meta.totalPages);
            setTotalRegistros(data.meta.total);
        } catch (error) {
            console.error(error);
            // Limpar a lista é proposital: manter o resultado do filtro ANTERIOR na tela
            // enquanto o cabeçalho já mostra o filtro NOVO é outra forma de mentir.
            // Melhor não mostrar nada e dizer que não carregou.
            setErroCarga(error?.response?.data?.error || 'Não foi possível carregar os clientes agora.');
            setClientes([]);
            setTotalRegistros(0);
            setTotalPages(1);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        const t = setTimeout(fetchClientes, 300);
        return () => clearTimeout(t);
    }, [page, limit, search, activeTab, idVendedor, diaEntrega, diaVenda, condicaoPagamento, condicaoPermitida, semVenda, semVendaDe, semVendaAte, perfil, whatsapp, regime, cadastroACorrigir, cidadesChave]);

    // Busca também na tabela de fornecedores (cadastros que só existem como fornecedor —
    // ex.: importados do Conta Azul — não aparecem na lista de clientes; sem isso o usuário
    // procura, não acha, tenta cadastrar de novo e é barrado pela duplicidade).
    const [fornecedoresExtras, setFornecedoresExtras] = useState([]);
    useEffect(() => {
        if (!podeVerFornecedores || search.trim().length < 2) { setFornecedoresExtras([]); return; }
        let cancelado = false;
        const t = setTimeout(async () => {
            try {
                const lista = await fornecedorService.listar(search.trim());
                if (!cancelado) setFornecedoresExtras(Array.isArray(lista) ? lista : []);
            } catch { if (!cancelado) setFornecedoresExtras([]); }
        }, 400);
        return () => { cancelado = true; clearTimeout(t); };
    }, [search, podeVerFornecedores]);
    // Se o mesmo documento já aparece como cliente na página, não repete no bloco de fornecedores
    const docsClientes = new Set(clientes.map(c => c.Documento).filter(Boolean));
    const fornecedoresParaMostrar = fornecedoresExtras.filter(f => !f.cnpjCpf || !docsClientes.has(f.cnpjCpf));

    const handleSearch = (e) => { setSearch(e.target.value); setPage(1); };

    const handleClearFilters = () => {
        setSearch('');
        setIdVendedor('');
        setDiaEntrega('');
        setDiaVenda('');
        setCondicaoPagamento('');
        setCondicaoPermitida('');
        setSemVenda('');
        setSemVendaDe('');
        setSemVendaAte('');
        setPerfil('');
        setWhatsapp('');
        setRegime('todos');
        setCadastroACorrigir('');
        setCidades([]);
        setPage(1);
    };

    const activeFiltersCount = [cidades.length > 0, idVendedor, diaEntrega, diaVenda, condicaoPagamento, condicaoPermitida, semVenda, perfil, whatsapp, regime !== 'todos' ? regime : '', cadastroACorrigir].filter(Boolean).length;
    // Os que ficam escondidos em "Mais filtros" (o contador do botão)
    const filtrosEscondidosAtivos = [condicaoPagamento, condicaoPermitida, semVenda, perfil, whatsapp, regime !== 'todos' ? regime : '', cadastroACorrigir].filter(Boolean).length;

    // Situação escolhida, só quando é uma das conhecidas E não é "Todos" — é o que
    // libera a linha de ajuda. Sem esta busca, um valor estranho renderizaria um
    // rótulo vazio seguido de nada.
    const situacaoWhats = whatsapp ? SITUACOES_WHATSAPP.find(s => s.valor === whatsapp) : null;

    const handleSelectAll = (e) => {
        setSelectedIds(e.target.checked ? clientes.map(c => c.UUID) : []);
    };
    const handleSelectOne = (uuid) => {
        setSelectedIds(prev => prev.includes(uuid) ? prev.filter(id => id !== uuid) : [...prev, uuid]);
    };

    const handleBatchSubmit = async () => {
        if (selectedIds.length === 0) return;
        const dadosParaEnviar = {};
        if (batchData.idVendedor) dadosParaEnviar.idVendedor = batchData.idVendedor;
        if (batchData.Dia_de_entrega) dadosParaEnviar.Dia_de_entrega = batchData.Dia_de_entrega;
        if (batchData.Dia_de_venda) dadosParaEnviar.Dia_de_venda = batchData.Dia_de_venda;
        if (batchData.Formas_Atendimento && batchData.Formas_Atendimento.length > 0) {
            dadosParaEnviar.Formas_Atendimento = batchData.Formas_Atendimento;
        }
        if (batchData.ehCliente) dadosParaEnviar.Ativo = batchData.ehCliente === 'sim';
        if (batchData.tambemFornecedor) dadosParaEnviar.tambemFornecedor = batchData.tambemFornecedor === 'sim';
        if (Object.keys(dadosParaEnviar).length === 0) { alert("Selecione pelo menos um campo para alterar."); return; }
        let msg = `Tem certeza que deseja alterar ${selectedIds.length} clientes?`;
        if (dadosParaEnviar.Ativo === false) {
            msg += '\n\n⚠️ "É cliente = Não": eles somem das listas de venda, rota e dashboards. O cadastro, o histórico e as cobranças em aberto são preservados.';
        }
        if (!window.confirm(msg)) return;
        try {
            const resp = await clienteService.atualizarLote({ ids: selectedIds, dados: dadosParaEnviar });
            alert((resp?.message || "Atualização em lote realizada com sucesso!") + textoPulados(resp));
            setIsBatchModalOpen(false);
            setSelectedIds([]);
            setBatchData({ idVendedor: '', Dia_de_entrega: '', Dia_de_venda: '', ehCliente: '', tambemFornecedor: '' });
            fetchClientes();
            carregarCidades();
        } catch (error) {
            console.error("Erro na atualização em lote", error);
            alert("Erro ao atualizar clientes.");
        }
    };

    // Quem o servidor NÃO reativou (CPF com nome de uma palavra só) e por quê.
    const textoPulados = (resp) => {
        const pulados = Array.isArray(resp?.pulados) ? resp.pulados : [];
        if (pulados.length === 0) return '';
        const linhas = pulados.slice(0, 15).map(p => `• ${p?.Nome || 'Cliente'}${p?.motivo ? ` — ${p.motivo}` : ''}`);
        const extra = pulados.length > 15 ? `\n… e mais ${pulados.length - 15}.` : '';
        return `\n\nNão foram reativados (${pulados.length}) — corrija o nome na ficha e tente de novo:\n${linhas.join('\n')}${extra}`;
    };

    // Desativa (ou reativa, na aba Inativos) o LADO CLIENTE dos selecionados.
    // O cadastro continua no sistema (e como fornecedor, se for) — só some das telas de venda.
    const handleBatchAtivo = async (novoAtivo) => {
        if (selectedIds.length === 0) return;
        const msg = novoAtivo
            ? `Reativar ${selectedIds.length} cliente(s)? Eles voltam a aparecer nas listas, rota e dashboards.`
            : `Desativar ${selectedIds.length} cliente(s) como CLIENTE?\n\nEles somem das listas de venda, rota e dashboards, mas o cadastro continua no sistema (e como fornecedor, quando for o caso). O histórico e as cobranças em aberto são preservados. Dá para reativar depois no botão "Inativos" (ao lado da busca).`;
        if (!window.confirm(msg)) return;
        try {
            const resp = await clienteService.atualizarLote({ ids: selectedIds, dados: { Ativo: novoAtivo } });
            const pulados = Array.isArray(resp?.pulados) ? resp.pulados : [];
            alert((novoAtivo
                ? (pulados.length ? 'Reativação concluída, mas alguns clientes NÃO foram reativados.' : 'Clientes reativados!')
                : 'Clientes desativados! Veja-os no botão "Inativos" (ao lado da busca).') + textoPulados(resp));
            setSelectedIds([]);
            fetchClientes();
            carregarCidades();
        } catch (error) {
            console.error('Erro ao ativar/desativar em lote', error);
            alert('Erro: ' + (error.response?.data?.error || 'não foi possível concluir a operação.'));
        }
    };

    const nomeCondicao = (id) => {
        const c = condicoesPagamento.find(c => c.idCondicao === id);
        return c ? c.nomeCondicao : id;
    };

    const formatarMoeda = (valor) =>
        Number(valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    // ── Filtro de cidade: opções do menu ─────────────────────────────────────
    // Sempre ARRAY de objetos (nunca Fragment). Cidade salva que não existe mais nas opções
    // entra no fim com total 0 — assim aparece marcada e dá para desmarcar.
    // `cidadesDaAba`: só vale quando as opções são DA ABA que está na tela. Enquanto a aba nova
    // carrega (ou se a chamada falhou) o menu não mostra contagem da aba anterior: só as cidades
    // já marcadas, sem número, mais o aviso "Carregando…" / "Não foi possível carregar…".
    const cidadesDaAba = (cidadesApi && cidadesApi.aba === activeTab) ? cidadesApi : null;
    const valorSemCidade = cidadesDaAba?.valorSemCidade || cidadesApi?.valorSemCidade || CIDADE_SEM_VALOR_PADRAO;
    const opcoesCidade = (() => {
        const lista = (cidadesDaAba?.data || []).map(o => ({ value: o.cidade, label: o.cidade, total: o.total }));
        const conhecidas = new Set(lista.map(o => o.value));
        cidades.forEach(c => {
            if (c !== valorSemCidade && !conhecidas.has(c)) lista.push({ value: c, label: c, total: cidadesDaAba ? 0 : undefined });
        });
        if ((cidadesDaAba?.semCidade || 0) > 0 || cidades.includes(valorSemCidade)) {
            lista.push({ value: valorSemCidade, label: 'Sem cidade', total: cidadesDaAba ? cidadesDaAba.semCidade : undefined, grupo: 'Cadastro incompleto' });
        }
        return lista;
    })();
    const avisoCidades = cidadesDaAba ? null : (cidadesErro ? 'Não foi possível carregar as cidades' : 'Carregando cidades...');
    const rotuloCidade = (c) => (c === valorSemCidade ? 'Sem cidade' : c);

    // Subtítulo do cabeçalho: número REAL (total da carteira na aba atual, que vem do mesmo
    // escopo da lista). Sem dado (carregando, falha ou aba trocando) não mostra nada.
    const subtituloTotal = (cidadesApi && cidadesApi.aba === activeTab && cidadesApi.totalClientes != null)
        ? `${cidadesApi.totalClientes.toLocaleString('pt-BR')} ${activeTab === 'ativos' ? 'ativo' : 'inativo'}${cidadesApi.totalClientes !== 1 ? 's' : ''}`
        : null;

    // ── Etiquetas dos filtros ligados (uma por filtro; uma por cidade) ──────
    // Ativos/Inativos NÃO entra: o controle segmentado já mostra.
    const etiquetas = [];
    // A busca digitada também vira etiqueta (ele é apagado pelo ✕ dela ou pelo "Limpar tudo"); NÃO conta
    // no número do funil / "Mais filtros", que continuam contando só filtros.
    const buscaTexto = search.trim();
    if (buscaTexto) {
        etiquetas.push({
            chave: 'busca', rotulo: 'Busca', valor: buscaTexto.length > 24 ? `${buscaTexto.slice(0, 24).trimEnd()}…` : buscaTexto, completo: buscaTexto,
            remover: () => { setSearch(''); setPage(1); },
        });
    }
    cidades.forEach(c => etiquetas.push({
        chave: `cidade:${c}`, rotulo: 'Cidade', valor: rotuloCidade(c),
        remover: () => { setCidades(cidades.filter(x => x !== c)); setPage(1); },
    }));
    if (idVendedor) {
        const v = vendedores.find(x => String(x.id) === String(idVendedor));
        etiquetas.push({ chave: 'vendedor', rotulo: 'Vendedor', valor: v?.nome || 'selecionado', remover: () => { setIdVendedor(''); setPage(1); } });
    }
    if (diaEntrega) etiquetas.push({ chave: 'entrega', rotulo: 'Entrega', valor: diaEntrega, remover: () => { setDiaEntrega(''); setPage(1); } });
    if (diaVenda) etiquetas.push({ chave: 'venda', rotulo: 'Venda', valor: diaVenda, remover: () => { setDiaVenda(''); setPage(1); } });
    if (condicaoPagamento) etiquetas.push({ chave: 'condPadrao', rotulo: 'Condição padrão', valor: String(nomeCondicao(condicaoPagamento)), remover: () => { setCondicaoPagamento(''); setPage(1); } });
    if (condicaoPermitida) etiquetas.push({ chave: 'condPermitida', rotulo: 'Condição permitida', valor: String(nomeCondicao(condicaoPermitida)), remover: () => { setCondicaoPermitida(''); setPage(1); } });
    if (semVenda) {
        let valorSV = 'Nunca comprou';
        if (semVenda === 'faixa') {
            if (semVendaDe && semVendaAte) valorSV = `de ${semVendaDe} a ${semVendaAte} dias`;
            else if (semVendaDe) valorSV = `${semVendaDe} dias ou mais`;
            else if (semVendaAte) valorSV = `até ${semVendaAte} dias`;
            else valorSV = 'defina os dias';
        }
        etiquetas.push({ chave: 'semVenda', rotulo: 'Sem comprar', valor: valorSV, remover: () => { setSemVenda(''); setSemVendaDe(''); setSemVendaAte(''); setPage(1); } });
    }
    if (perfil) etiquetas.push({ chave: 'perfil', rotulo: 'Perfil', valor: perfil === 'cliente' ? 'só cliente' : perfil === 'fornecedor' ? 'também fornecedor' : perfil, remover: () => { setPerfil(''); setPage(1); } });
    if (whatsapp) etiquetas.push({ chave: 'whatsapp', rotulo: 'WhatsApp', valor: situacaoWhats?.rotulo || whatsapp, remover: () => { setWhatsapp(''); setPage(1); } });
    if (regime && regime !== 'todos') etiquetas.push({ chave: 'regime', rotulo: 'Regime', valor: OPCOES_REGIME.find(o => o.valor === regime)?.rotulo || regime, remover: () => { setRegime('todos'); setPage(1); } });
    if (cadastroACorrigir) etiquetas.push({ chave: 'corrigir', rotulo: 'Cadastro', valor: 'a corrigir', remover: () => { setCadastroACorrigir(''); setPage(1); } });

    // Total: nunca "0 clientes" em falha — o zero viria de uma falha de rede e seria lido como
    // resposta do filtro.
    const textoTotal = loading
        ? 'Carregando...'
        : erroCarga
            ? <span className="text-red-600 font-semibold">Não foi possível carregar a lista</span>
            : <><b className="text-gray-900 text-sm">{totalRegistros}</b> cliente{totalRegistros !== 1 ? 's' : ''} encontrado{totalRegistros !== 1 ? 's' : ''}</>;

    // Controle segmentado Ativos/Inativos (mesmo estado `activeTab` do antigo "Status")
    const segmentoAtivos = (cheio) => (
        <div role="group" aria-label="Situação do cadastro" className={`flex bg-gray-100 rounded-full p-[3px] ${cheio ? 'w-full' : ''}`}>
            {[['ativos', 'Ativos'], ['inativos', 'Inativos']].map(([valor, rotulo]) => (
                <button
                    key={valor}
                    type="button"
                    aria-pressed={activeTab === valor}
                    onClick={() => { setActiveTab(valor); setPage(1); }}
                    className={`${cheio ? 'flex-1' : ''} h-11 md:h-[34px] px-4 rounded-full text-sm font-semibold transition-colors ${activeTab === valor ? 'bg-white text-primaryDark shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
                >
                    {rotulo}
                </button>
            ))}
        </div>
    );

    const abrirModalInadimplencia = (e, cliente) => {
        e.stopPropagation();
        setClienteInadimplente({ nome: cliente.NomeFantasia || cliente.Nome, uuid: cliente.UUID });
    };

    // Ação do estado vazio: se tem filtro/busca ativo, oferece limpar; senão,
    // oferece cadastrar (só pra quem tem permissão) — nunca as duas ao mesmo tempo.
    const temFiltroOuBuscaAtiva = activeFiltersCount > 0 || !!search.trim();
    const acaoEstadoVazio = temFiltroOuBuscaAtiva
        ? { label: 'Limpar tudo', onClick: handleClearFilters }
        : (podeCadastrar ? { label: '+ Novo cliente', onClick: () => navigate('/clientes/novo') } : undefined);

    return (
        <div className="max-w-screen-2xl mx-auto px-3 py-3 md:px-5 md:py-4 relative">
            {/* Cabeçalho: título + total real + ferramentas. No celular só "Novo Cliente"
                fica aqui; o resto vai na faixa de atalhos logo abaixo. */}
            <div className="flex items-center gap-2 md:gap-3 mb-3 md:mb-4">
                <div className="bg-green-100 p-1.5 md:p-2 rounded-lg flex-shrink-0">
                    <Users className="h-4 w-4 md:h-5 md:w-5 text-green-600" />
                </div>
                <div className="min-w-0 shrink-0">
                    <h1 className="text-lg md:text-2xl font-bold text-gray-900 leading-tight truncate">Clientes</h1>
                    {subtituloTotal && <p className="text-xs md:text-sm text-gray-500 truncate">{subtituloTotal}</p>}
                </div>
                <div className="flex-1" />
                <div className="hidden xl:flex items-center gap-2">
                    <button onClick={() => navigate('/clientes/mapa')} title="Mapa de Clientes" className={BTN_FERRAMENTA}>
                        <MapIcon className="h-4 w-4" />Mapa
                    </button>
                    {podeCadastrar && (
                        <button onClick={() => navigate('/clientes/saude-gps')} title="Saúde dos Pontos GPS" className={BTN_FERRAMENTA}>
                            <MapPin className="h-4 w-4" />Saúde GPS
                        </button>
                    )}
                    {podeCadastrar && (
                        <button onClick={() => navigate('/clientes/pendencias-whatsapp')} title="Pendências de WhatsApp" className={BTN_FERRAMENTA}>
                            <MessageCircle className="h-4 w-4" />WhatsApp
                        </button>
                    )}
                    {podeCadastrar && (
                        <button onClick={() => navigate('/clientes/cadastros-pra-acertar')} title="Cadastros pra acertar e pedidos de inativação" className={BTN_FERRAMENTA}>
                            <ClipboardCheck className="h-4 w-4" />Cadastros a acertar
                            {/* Dois selos: inativações em vermelho, nomes a corrigir em âmbar */}
                            {pedidosInativacao > 0 && (
                                <span className="px-1.5 min-w-[20px] text-center text-xs font-semibold rounded-full bg-red-600 text-white">{pedidosInativacao}</span>
                            )}
                            {nomesACorrigir > 0 && (
                                <span title={`${nomesACorrigir} nome(s) a corrigir`} className="px-1.5 min-w-[20px] text-center text-xs font-semibold rounded-full bg-amber-500 text-white">{nomesACorrigir}</span>
                            )}
                        </button>
                    )}
                </div>
                {podeCadastrar && (
                    <button
                        onClick={() => navigate('/clientes/novo')}
                        className="shrink-0 px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm flex items-center gap-1.5 min-h-[44px] md:min-h-[38px]"
                    >
                        <UserPlus className="h-4 w-4" />
                        Novo Cliente
                    </button>
                )}
            </div>

            {/* Atalhos (celular e iPad em pé): mesmas telas do cabeçalho do computador */}
            <div className="xl:hidden flex gap-2 overflow-x-auto hide-scrollbar mb-3 pb-0.5">
                <button onClick={() => navigate('/clientes/mapa')} title="Mapa de Clientes" className={BTN_ATALHO}>
                    <MapIcon className="h-4 w-4" />Mapa
                </button>
                {podeCadastrar && (
                    <button onClick={() => navigate('/clientes/saude-gps')} title="Saúde dos Pontos GPS" className={BTN_ATALHO}>
                        <MapPin className="h-4 w-4" />GPS
                    </button>
                )}
                {podeCadastrar && (
                    <button onClick={() => navigate('/clientes/pendencias-whatsapp')} title="Pendências de WhatsApp" className={BTN_ATALHO}>
                        <MessageCircle className="h-4 w-4" />WhatsApp
                    </button>
                )}
                {podeCadastrar && (
                    <button onClick={() => navigate('/clientes/cadastros-pra-acertar')} title="Cadastros pra acertar e pedidos de inativação" className={BTN_ATALHO}>
                        <ClipboardCheck className="h-4 w-4" />A acertar
                        {/* Selo único somado (como antes no celular); no iPad os dois selos */}
                        {(pedidosInativacao + nomesACorrigir) > 0 && (
                            <span className={`md:hidden px-1.5 min-w-[20px] text-center text-xs font-semibold rounded-full text-white ${pedidosInativacao > 0 ? 'bg-red-600' : 'bg-amber-500'}`}>{pedidosInativacao + nomesACorrigir}</span>
                        )}
                        {pedidosInativacao > 0 && (
                            <span className="hidden md:inline px-1.5 min-w-[20px] text-center text-xs font-semibold rounded-full bg-red-600 text-white">{pedidosInativacao}</span>
                        )}
                        {nomesACorrigir > 0 && (
                            <span className="hidden md:inline px-1.5 min-w-[20px] text-center text-xs font-semibold rounded-full bg-amber-500 text-white">{nomesACorrigir}</span>
                        )}
                    </button>
                )}
            </div>

            {/* Ações em Lote */}
            {selectedIds.length > 0 && (
                <div className="flex justify-end items-center mb-3">
                    <div className="flex items-center gap-3 bg-blue-50 px-4 py-2 rounded-lg border border-blue-200 shadow-sm">
                        <span className="text-sm font-medium text-blue-700">{selectedIds.length} selecionados</span>
                        <button
                            onClick={() => setIsBatchModalOpen(true)}
                            className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded text-sm font-medium transition-colors flex items-center gap-2"
                        >
                            <Settings className="h-4 w-4" />
                            Alterar em Lote
                        </button>
                        {activeTab === 'inativos' ? (
                            <button
                                onClick={() => handleBatchAtivo(true)}
                                className="bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded text-sm font-medium transition-colors"
                            >
                                Reativar
                            </button>
                        ) : (
                            <button
                                onClick={() => handleBatchAtivo(false)}
                                className="bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded text-sm font-medium transition-colors"
                            >
                                Desativar
                            </button>
                        )}
                        <button onClick={() => setSelectedIds([])} className="text-blue-500 hover:text-blue-700">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}

            {/* Filtros */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4 mb-3">
                {/* Busca + Ativos/Inativos (computador) + funil (celular) */}
                <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                            <Search className="h-4 w-4 text-gray-400" />
                        </div>
                        <input
                            type="text"
                            className="block w-full pl-9 pr-3 h-11 md:h-10 border border-gray-300 rounded-full bg-white text-gray-900 placeholder-gray-400 focus:ring-1 focus:ring-primary focus:border-primary focus:outline-none text-sm"
                            placeholder="Buscar por nome, documento, código, cidade, bairro, telefone..."
                            value={search}
                            onChange={handleSearch}
                        />
                    </div>
                    <div className="hidden md:flex shrink-0">{segmentoAtivos(false)}</div>
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        aria-label="Mostrar filtros"
                        aria-expanded={showFilters}
                        className="md:hidden relative shrink-0 h-11 w-11 flex items-center justify-center border border-gray-300 rounded-full text-gray-600 hover:bg-gray-50"
                    >
                        <Filter className="h-[18px] w-[18px]" />
                        {activeFiltersCount > 0 && (
                            <span className="absolute -top-1 -right-1 bg-primary text-white text-[10px] rounded-full min-w-[18px] h-[18px] px-1 flex items-center justify-center font-bold">
                                {activeFiltersCount}
                            </span>
                        )}
                    </button>
                </div>
                <div className="md:hidden mt-2.5">{segmentoAtivos(true)}</div>

                {/* Filtros sempre à vista: Cidade, Vendedor, Dia de entrega, Dia de venda + "Mais filtros" */}
                <div className={`${showFilters ? 'grid' : 'hidden md:grid'} grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] gap-2 md:gap-2.5 mt-3 items-end`}>
                    <div className="col-span-2 lg:col-span-1 min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">
                            Cidade
                            <span className="ml-1.5 align-[1px] text-[9px] font-extrabold tracking-wide bg-[#cba258] text-white rounded px-1.5 py-px">NOVO</span>
                        </label>
                        <MultiSelect
                            variante="filtro"
                            searchable
                            options={opcoesCidade}
                            selected={cidades}
                            onChange={(lista) => { setCidades(lista); setPage(1); }}
                            valueKey="value"
                            labelKey="label"
                            countKey="total"
                            groupKey="grupo"
                            placeholder="Todas as cidades"
                            placeholderBusca="Buscar cidade..."
                            aviso={avisoCidades}
                        />
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Vendedor</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={idVendedor}
                            destacar={!!idVendedor}
                            onChange={(e) => { setIdVendedor(e.target.value); setPage(1); }}
                        >
                            <option value="">Todos os Vendedores</option>
                            {opcoesVendedorFiltro(vendedores)}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Dia de Entrega</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={diaEntrega}
                            destacar={!!diaEntrega}
                            onChange={(e) => { setDiaEntrega(e.target.value); setPage(1); }}
                        >
                            <option value="">Qualquer Dia</option>
                            {DIAS_SEMANA.map(dia => <option key={dia} value={dia}>{dia}</option>)}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Dia de Venda</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={diaVenda}
                            destacar={!!diaVenda}
                            onChange={(e) => { setDiaVenda(e.target.value); setPage(1); }}
                        >
                            <option value="">Qualquer Dia</option>
                            {DIAS_SEMANA.map(dia => <option key={dia} value={dia}>{dia}</option>)}
                        </SelectBusca>
                    </div>

                    <button
                        type="button"
                        onClick={() => setMaisFiltros(v => !v)}
                        aria-expanded={maisFiltros}
                        className="col-span-2 lg:col-span-1 h-11 md:h-[38px] border border-gray-300 rounded-full bg-white px-3.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                        <SlidersHorizontal className="h-[15px] w-[15px]" />
                        Mais filtros
                        {filtrosEscondidosAtivos > 0 && (
                            <span className="bg-gray-700 text-white text-[11px] rounded-full px-1.5 min-w-[20px] text-center leading-5">{filtrosEscondidosAtivos}</span>
                        )}
                    </button>
                </div>

                {/* Mais filtros — recolhido; o contador no botão e as etiquetas abaixo avisam o que está ligado */}
                <div className={`${maisFiltros ? (showFilters ? 'grid' : 'hidden md:grid') : 'hidden'} grid-cols-2 lg:grid-cols-4 gap-2 md:gap-2.5 mt-2.5 pt-3 border-t border-dashed border-gray-200`}>
                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Condição Padrão</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={condicaoPagamento}
                            destacar={!!condicaoPagamento}
                            onChange={(e) => { setCondicaoPagamento(e.target.value); setPage(1); }}
                        >
                            <option value="">Qualquer Condição</option>
                            {condicoesPagamento.map(c => (
                                <option key={c.idCondicao} value={c.idCondicao}>{c.nomeCondicao}</option>
                            ))}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Condição Permitida</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={condicaoPermitida}
                            destacar={!!condicaoPermitida}
                            onChange={(e) => { setCondicaoPermitida(e.target.value); setPage(1); }}
                        >
                            <option value="">Qualquer Condição</option>
                            {condicoesPagamento.map(c => (
                                <option key={c.idCondicao} value={c.idCondicao}>{c.nomeCondicao}</option>
                            ))}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Tempo sem Vendas</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={semVenda}
                            destacar={!!semVenda}
                            onChange={(e) => { setSemVenda(e.target.value); setPage(1); }}
                        >
                            <option value="">Qualquer período</option>
                            <option value="faixa">Sem comprar de… até… (dias)</option>
                            <option value="nunca">Nunca comprou</option>
                        </SelectBusca>
                        {semVenda === 'faixa' && (
                            <div className="flex items-center gap-1.5 mt-1.5">
                                <CampoNumero
 min="1" placeholder="De (dias)"
                                    className="w-full min-w-0 border border-gray-300 rounded px-2 py-1.5 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    value={semVendaDe}
                                    onChange={(e) => { setSemVendaDe(e.target.value); setPage(1); }}
                                />
                                <span className="text-xs text-gray-500 shrink-0">até</span>
                                <CampoNumero
 min="1" placeholder="Até (dias)"
                                    className="w-full min-w-0 border border-gray-300 rounded px-2 py-1.5 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    value={semVendaAte}
                                    onChange={(e) => { setSemVendaAte(e.target.value); setPage(1); }}
                                />
                            </div>
                        )}
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Perfil</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={perfil}
                            destacar={!!perfil}
                            onChange={(e) => { setPerfil(e.target.value); setPage(1); }}
                        >
                            <option value="">Todos os cadastros</option>
                            <option value="cliente">Só cliente (não é fornecedor)</option>
                            <option value="fornecedor">Também é fornecedor</option>
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">WhatsApp</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={whatsapp}
                            destacar={!!whatsapp}
                            onChange={(e) => { setWhatsapp(e.target.value); setPage(1); }}
                        >
                            {/* .map devolve ARRAY — nunca Fragment, que abriria o menu vazio */}
                            {SITUACOES_WHATSAPP.map(s => (
                                <option key={s.valor || 'todos'} value={s.valor}>{s.rotulo}</option>
                            ))}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Regime tributário</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={regime}
                            destacar={regime !== 'todos'}
                            onChange={(e) => { setRegime(e.target.value); setPage(1); }}
                        >
                            {OPCOES_REGIME.map(o => (
                                <option key={o.valor} value={o.valor}>{o.rotulo}</option>
                            ))}
                        </SelectBusca>
                    </div>

                    <div className="min-w-0">
                        <label className="block text-[11px] font-medium text-gray-500 mb-1">Cadastro a corrigir</label>
                        <SelectBusca
                            className="w-full h-11 md:h-auto"
                            value={cadastroACorrigir}
                            destacar={!!cadastroACorrigir}
                            onChange={(e) => { setCadastroACorrigir(e.target.value); setPage(1); }}
                        >
                            <option value="">Todos</option>
                            <option value="1">Só os que precisam corrigir</option>
                        </SelectBusca>
                    </div>
                </div>

                {/* O que a situação escolhida quer dizer. FORA da área recolhível de
                    propósito: no celular os filtros ficam escondidos, e é justamente lá
                    que o usuário precisa saber por que a lista está daquele tamanho. */}
                {situacaoWhats && (
                    <div className="flex items-start gap-2 rounded-lg bg-mint/40 border border-primary/20 px-3 py-2 mt-3">
                        <MessageCircle className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                        <p className="text-[11px] leading-snug text-gray-700">
                            <span className="font-semibold">{situacaoWhats.rotulo}:</span> {AJUDA_WHATSAPP[whatsapp]}
                            <span className="text-gray-500"> A situação é recalculada de madrugada.</span>
                        </p>
                    </div>
                )}

                {/* Etiquetas dos filtros ligados + total. No celular o total sai daqui
                    (vai em linha própria acima da lista) e as etiquetas rolam de lado. */}
                <div className={`${etiquetas.length > 0 ? 'flex' : 'hidden md:flex'} items-center gap-2 mt-3 pt-2.5 pb-1 md:pb-0 min-h-[48px] md:min-h-0 border-t border-gray-100 flex-nowrap overflow-x-auto hide-scrollbar md:flex-wrap md:overflow-visible`}>
                    {etiquetas.map(et => (
                        <span key={et.chave} title={et.completo} className="shrink-0 inline-flex items-center gap-1.5 bg-mint text-primaryDark text-xs font-semibold rounded-full pl-2.5 pr-1.5 py-1.5 md:py-1 whitespace-nowrap">
                            <span><span className="font-medium opacity-75">{et.rotulo}:</span> {et.valor}</span>
                            <button
                                type="button"
                                onClick={et.remover}
                                aria-label={`Remover filtro ${et.rotulo}: ${et.completo || et.valor}`}
                                title="Remover este filtro"
                                className="relative h-[18px] w-[18px] rounded-full bg-primaryDark/15 hover:bg-primaryDark/25 flex items-center justify-center before:content-[''] before:absolute before:-inset-3.5 md:before:-inset-1.5"
                            >
                                <X className="h-3 w-3" />
                            </button>
                        </span>
                    ))}
                    {etiquetas.length > 0 && (
                        <button
                            type="button"
                            onClick={handleClearFilters}
                            className="shrink-0 text-xs font-semibold text-gray-600 underline hover:text-gray-900 px-3 min-h-[44px] md:min-h-0 md:px-2 md:py-1"
                        >
                            Limpar tudo
                        </button>
                    )}
                    <div className="hidden md:block ml-auto shrink-0 text-xs text-gray-500 font-semibold whitespace-nowrap">{textoTotal}</div>
                </div>
            </div>

            {/* Total (celular): linha própria acima da lista */}
            <div className="md:hidden text-xs text-gray-500 font-semibold mx-0.5 mb-2">{textoTotal}</div>

            {/* Legenda do selo — uma vez por tela (o tooltip não abre no toque).
                Só aparece com o interruptor `mostrarSeloNasListas` ligado, igual ao selo. */}
            <LegendaSeloWhatsapp mostrar={mostrarSeloWhats} className="mb-2 px-1" />

            {/* Tabela Desktop */}
            <div className="hidden md:block bg-white shadow-sm overflow-x-auto rounded-lg border border-gray-200">
                <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                        <tr>
                            <th className="px-3 py-2.5 w-8">
                                <input
                                    type="checkbox"
                                    className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5"
                                    checked={clientes.length > 0 && selectedIds.length === clientes.length}
                                    onChange={handleSelectAll}
                                />
                            </th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Cliente</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Cidade</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Vendedor</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Entrega</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Venda</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Condição Padrão</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">CNPJ/CPF</th>
                            <th className="px-3 py-2.5 text-left text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Status</th>
                        </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-100">
                        {loading ? (
                            <tr><td colSpan="9" className="text-center py-8 text-gray-400 text-sm">Carregando...</td></tr>
                        ) : erroCarga ? (
                            /* FALHA ao carregar — não é "não existe ninguém". Mesmo padrão da
                               tela de Pendências de WhatsApp, para as duas falharem igual. */
                            <tr><td colSpan="9" className="text-center py-10">
                                <p className="text-3xl mb-2">📵</p>
                                <p className="text-sm font-bold text-gray-900">Não deu para carregar agora</p>
                                <p className="text-xs text-gray-500 mt-1">{erroCarga}</p>
                                <button onClick={fetchClientes}
                                    className="mt-4 px-5 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-semibold min-h-[44px]">
                                    Tentar de novo
                                </button>
                            </td></tr>
                        ) : clientes.length === 0 ? (
                            <tr><td colSpan="9">
                                <EstadoVazio icon={User} titulo="Nenhum cliente encontrado" descricao="Tente outro filtro ou cadastre um novo cliente." acao={acaoEstadoVazio} />
                            </td></tr>
                        ) : (
                            clientes.map((cliente) => (
                                <tr
                                    key={cliente.UUID}
                                    onClick={(e) => { if (e.target.type !== 'checkbox') navigate(`/clientes/${cliente.UUID}`); }}
                                    className={`cursor-pointer transition-colors text-sm ${selectedIds.includes(cliente.UUID) ? 'bg-blue-50 hover:bg-blue-100' : cliente.inadimplente ? 'bg-red-50 hover:bg-red-100' : 'hover:bg-gray-50'}`}
                                >
                                    <td className="px-3 py-2">
                                        <input
                                            type="checkbox"
                                            className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5"
                                            checked={selectedIds.includes(cliente.UUID)}
                                            onChange={() => handleSelectOne(cliente.UUID)}
                                            onClick={(e) => e.stopPropagation()}
                                        />
                                    </td>
                                    <td className="px-3 py-2">
                                        <div className="font-semibold text-gray-900 text-sm leading-tight">{cliente.Nome} <SeloMatrizFilial documento={cliente.Documento} className="ml-1 align-middle" /></div>
                                        {cliente.NomeFantasia && cliente.NomeFantasia !== cliente.Nome && (
                                            <div className="text-xs text-gray-500 leading-tight mt-0.5 truncate max-w-xs">{cliente.NomeFantasia}</div>
                                        )}
                                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                                            {(cliente.Formas_Atendimento || []).map(forma => {
                                                let colors = "text-gray-500";
                                                if (forma === 'Presencial') colors = "text-blue-500";
                                                else if (forma === 'Whatsapp') colors = "text-green-500";
                                                else if (forma === 'Telefone') colors = "text-purple-500";
                                                return (
                                                    <span key={forma} title={forma} className={`${colors}`}>
                                                        {forma === 'Presencial' && <User className="h-3 w-3" />}
                                                        {forma === 'Whatsapp' && <MessageCircle className="h-3 w-3" />}
                                                        {forma === 'Telefone' && <Phone className="h-3 w-3" />}
                                                    </span>
                                                );
                                            })}
                                            {/* Sem `onPegarNumero`: esta tela não tem o modal de pegar
                                                número, então o estado "Sem WhatsApp" sai como chip
                                                estático — nunca um botão que não leva a lugar nenhum. */}
                                            <SeloWhatsappCliente cliente={cliente} mostrar={mostrarSeloWhats} />
                                            {clienteEhPJ(cliente) && <SeloRegime regimeFiscal={cliente.regimeFiscal} compacto />}
                                            <SeloCorrigirCadastro info={cliente.cadastroACorrigir} />
                                        </div>
                                    </td>
                                    <td className="px-3 py-2 text-xs max-w-[150px]">
                                        {cliente.End_Cidade ? (
                                            <span className="inline-flex items-start gap-1 font-semibold text-gray-700 leading-tight">
                                                <MapPin className="h-3 w-3 text-gray-400 mt-px shrink-0" />
                                                {/* um só bloco de texto: o "/UF" fica colado na última palavra da cidade (nunca sozinho na linha de baixo) */}
                                                <span className="min-w-0" title={`${cliente.End_Cidade}${cliente.End_Estado ? `/${cliente.End_Estado}` : ''}`}>
                                                    {cliente.End_Cidade}
                                                    {cliente.End_Estado ? <span className="font-medium text-gray-500 whitespace-nowrap">/{cliente.End_Estado}</span> : null}
                                                </span>
                                            </span>
                                        ) : <span className="text-gray-400">—</span>}
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">
                                        {cliente.vendedor?.nome || <span className="text-gray-300">—</span>}
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">
                                        {cliente.Dia_de_entrega || <span className="text-gray-300">—</span>}
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-600 whitespace-nowrap">
                                        {cliente.Dia_de_venda || <span className="text-gray-300">—</span>}
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-600 max-w-[160px]">
                                        {cliente.Condicao_de_pagamento
                                            ? <span className="truncate block" title={nomeCondicao(cliente.Condicao_de_pagamento)}>{nomeCondicao(cliente.Condicao_de_pagamento)}</span>
                                            : <span className="text-gray-300">—</span>
                                        }
                                    </td>
                                    <td className="px-3 py-2 text-xs text-gray-500 font-mono whitespace-nowrap">
                                        {cliente.Documento}
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className={`px-1.5 py-0.5 inline-flex text-[11px] leading-4 font-semibold rounded-full ${cliente.Ativo ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                                {cliente.Ativo ? 'Ativo' : 'Inativo'}
                                            </span>
                                            {semVenda && cliente.clienteInsights?.[0]?.diasSemComprar != null && (
                                                <span className="px-1.5 py-0.5 inline-flex text-[11px] leading-4 font-semibold rounded-full bg-amber-100 text-amber-700">
                                                    {cliente.clienteInsights[0].diasSemComprar}d sem comprar
                                                </span>
                                            )}
                                            <SeloInadimplencia situacao={cliente} compacto formato="lista" onClick={(e) => abrirModalInadimplencia(e, cliente)} />
                                        </div>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Lista Mobile */}
            <div className="md:hidden flex items-center justify-between gap-2 mb-2">
                <button
                    onClick={() => { setSelecaoMobile(!selecaoMobile); if (selecaoMobile) setSelectedIds([]); }}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold border min-h-[36px] ${selecaoMobile ? 'bg-primary text-white border-primary' : 'bg-white text-primary border-primary'}`}
                >
                    {selecaoMobile ? 'Cancelar seleção' : 'Selecionar vários'}
                </button>
                {selecaoMobile && (
                    <label className="flex items-center gap-2 text-xs font-medium text-gray-600 min-h-[36px] px-2">
                        <input
                            type="checkbox"
                            className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
                            checked={clientes.length > 0 && selectedIds.length === clientes.length}
                            onChange={handleSelectAll}
                        />
                        Marcar todos ({clientes.length})
                    </label>
                )}
            </div>
            <div className="md:hidden space-y-2">
                {loading ? (
                    <div className="text-center py-8 text-gray-400 text-sm">Carregando...</div>
                ) : erroCarga ? (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center">
                        <p className="text-3xl mb-2">📵</p>
                        <p className="text-sm font-bold text-gray-900">Não deu para carregar agora</p>
                        <p className="text-xs text-gray-500 mt-1">{erroCarga}</p>
                        <button onClick={fetchClientes}
                            className="mt-4 px-5 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-semibold min-h-[44px]">
                            Tentar de novo
                        </button>
                    </div>
                ) : clientes.length === 0 ? (
                    <EstadoVazio icon={User} titulo="Nenhum cliente encontrado" descricao="Tente outro filtro ou cadastre um novo cliente." acao={acaoEstadoVazio} />
                ) : clientes.map((cliente) => (
                    <div
                        key={cliente.UUID}
                        className={`rounded-lg shadow-sm border relative ${selectedIds.includes(cliente.UUID) ? 'border-primary bg-blue-50/40' : cliente.inadimplente ? 'border-red-300 bg-red-50/40' : 'bg-white border-gray-100'}`}
                    >
                        {(selecaoMobile || selectedIds.length > 0) && (
                            <div className="absolute top-2 right-2 z-10 p-2" onClick={e => { e.stopPropagation(); handleSelectOne(cliente.UUID); }}>
                                <input
                                    type="checkbox"
                                    className="rounded border-gray-300 text-primary focus:ring-primary h-5 w-5 bg-white shadow-sm"
                                    checked={selectedIds.includes(cliente.UUID)}
                                    onChange={() => {}}
                                />
                            </div>
                        )}
                        <div className="p-3 flex flex-col gap-1.5" onClick={() => (selecaoMobile ? handleSelectOne(cliente.UUID) : navigate(`/clientes/${cliente.UUID}`))}>
                            <div className="pr-8">
                                <h3 className="font-bold text-gray-900 text-sm leading-tight">
                                    {cliente.NomeFantasia || cliente.Nome}
                                    <SeloMatrizFilial documento={cliente.Documento} className="ml-1.5 align-middle" />
                                </h3>
                                {cliente.NomeFantasia && cliente.NomeFantasia !== cliente.Nome && (
                                    <p className="text-[11px] text-gray-400 mt-0.5 truncate">{cliente.Nome}</p>
                                )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                                <span className="text-[10px] font-mono text-gray-500 bg-gray-50 px-1.5 py-0.5 rounded border border-gray-100">
                                    {cliente.Documento || 'Sem Documento'}
                                </span>
                                {cliente.End_Cidade && (
                                    <span className="text-[11px] font-semibold text-gray-700 flex items-center gap-0.5 bg-gray-50 px-1.5 py-0.5 rounded border border-gray-100">
                                        <MapPin className="h-3 w-3 text-gray-400" />{cliente.End_Cidade}
                                    </span>
                                )}
                                <SeloWhatsappCliente cliente={cliente} mostrar={mostrarSeloWhats} />
                                {clienteEhPJ(cliente) && <SeloRegime regimeFiscal={cliente.regimeFiscal} compacto />}
                                <SeloCorrigirCadastro info={cliente.cadastroACorrigir} />
                                {cliente.Formas_Atendimento && cliente.Formas_Atendimento.length > 0 && (
                                    <div className="flex gap-0.5 ml-auto">
                                        {cliente.Formas_Atendimento.map(forma => {
                                            let colors = "bg-gray-50 text-gray-400 border-gray-100";
                                            if (forma === 'Presencial') colors = "bg-blue-50 text-blue-600 border-blue-100";
                                            else if (forma === 'Whatsapp') colors = "bg-green-50 text-green-600 border-green-100";
                                            else if (forma === 'Telefone') colors = "bg-purple-50 text-purple-600 border-purple-100";
                                            return (
                                                <span key={forma} title={forma} className={`p-1 rounded border flex items-center ${colors}`}>
                                                    {forma === 'Presencial' && <User className="h-3 w-3" />}
                                                    {forma === 'Whatsapp' && <MessageCircle className="h-3 w-3" />}
                                                    {forma === 'Telefone' && <Phone className="h-3 w-3" />}
                                                </span>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            <div className="flex gap-1.5 items-center flex-wrap pt-1.5 border-t border-gray-100">
                                {cliente.vendedor?.nome && (
                                    <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                                        {cliente.vendedor.nome.split(' ')[0]}
                                    </span>
                                )}
                                {cliente.Dia_de_entrega && (
                                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-100">
                                        Ent: {cliente.Dia_de_entrega}
                                    </span>
                                )}
                                {cliente.Dia_de_venda && (
                                    <span className="text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100">
                                        Venda: {cliente.Dia_de_venda}
                                    </span>
                                )}
                                {cliente.Condicao_de_pagamento && (
                                    <span className="text-[10px] font-medium text-gray-600 bg-gray-50 px-1.5 py-0.5 rounded border border-gray-200 truncate max-w-[140px]" title={nomeCondicao(cliente.Condicao_de_pagamento)}>
                                        {nomeCondicao(cliente.Condicao_de_pagamento)}
                                    </span>
                                )}
                                <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${cliente.Ativo ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                    {cliente.Ativo ? 'Ativo' : 'Inativo'}
                                </span>
                                {semVenda && cliente.clienteInsights?.[0]?.diasSemComprar != null && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                                        {cliente.clienteInsights[0].diasSemComprar}d sem comprar
                                    </span>
                                )}
                                <SeloInadimplencia situacao={cliente} compacto formato="listaMobile" className="ml-auto" onClick={(e) => abrirModalInadimplencia(e, cliente)} />
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            {/* Fornecedores que batem com a busca (cadastro só de fornecedor não entra na lista acima) */}
            {search.trim().length >= 2 && fornecedoresParaMostrar.length > 0 && (
                <div className="mt-3 bg-white rounded-xl border border-gray-200 shadow-sm">
                    <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-100">
                        <Building2 className="h-4 w-4 text-gray-500" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Encontrado nos Fornecedores</span>
                    </div>
                    <div className="divide-y divide-gray-100">
                        {fornecedoresParaMostrar.slice(0, 5).map(f => (
                            <button
                                key={f.id}
                                onClick={() => navigate(`/fornecedores?busca=${encodeURIComponent(search.trim())}`)}
                                className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 min-h-[44px]"
                            >
                                <div className="flex-1 min-w-0">
                                    <div className="text-sm font-semibold text-gray-900 truncate">{f.nomeFantasia || f.razaoSocial}</div>
                                    <div className="text-xs text-gray-500 truncate">
                                        {f.nomeFantasia && f.nomeFantasia !== f.razaoSocial ? `${f.razaoSocial} · ` : ''}
                                        {f.cnpjCpf || 'Sem documento'}{f.cidade ? ` · ${f.cidade}` : ''}
                                    </div>
                                </div>
                                <span className={`shrink-0 px-2 py-1 text-xs font-semibold rounded-full ${f.ativo ? 'bg-gray-100 text-gray-700' : 'bg-red-100 text-red-700'}`}>
                                    {f.ativo ? 'Fornecedor' : 'Fornecedor inativo'}
                                </span>
                                <ArrowRight className="h-4 w-4 text-gray-400 shrink-0" />
                            </button>
                        ))}
                    </div>
                    <div className="px-4 py-2 border-t border-gray-100 text-[11px] text-gray-500">
                        Este cadastro é de fornecedor — toque para abrir na aba Fornecedores.
                        {fornecedoresParaMostrar.length > 5 ? ` (+${fornecedoresParaMostrar.length - 5} outros)` : ''}
                    </div>
                </div>
            )}

            {/* Paginação */}
            <div className="flex justify-between items-center mt-3 gap-3 px-1">
                <div className="hidden md:flex items-center gap-2">
                    <span className="text-xs text-gray-500">Exibir</span>
                    <SelectBusca
                        value={limit}
                        onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}
                    >
                        <option value="25">25</option>
                        <option value="50">50</option>
                        <option value="100">100</option>
                        <option value="200">200</option>
                    </SelectBusca>
                    <span className="text-xs text-gray-500">por página</span>
                </div>

                <div className="flex items-center gap-2 w-full md:w-auto justify-between md:justify-end">
                    <button
                        onClick={() => setPage(page - 1)}
                        disabled={page === 1}
                        className="px-3 py-1.5 border border-gray-300 rounded-md text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-40"
                    >
                        Anterior
                    </button>
                    <span className="px-3 py-1.5 text-xs text-gray-600 font-medium bg-white border border-gray-200 rounded-md">
                        {page} / {totalPages}
                    </span>
                    <button
                        onClick={() => setPage(page + 1)}
                        disabled={page === totalPages}
                        className="px-3 py-1.5 border border-gray-300 rounded-md text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-40"
                    >
                        Próximo
                    </button>
                </div>
            </div>

            {/* Modal Edição em Lote */}
            {isBatchModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
                    <div className="bg-white rounded-lg shadow-xl w-full max-w-md overflow-hidden">
                        <div className="bg-gray-50 px-5 py-4 border-b border-gray-200 flex justify-between items-center">
                            <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2">
                                <Settings className="h-4 w-4 text-primary" />
                                Edição em Lote
                            </h3>
                            <button onClick={() => setIsBatchModalOpen(false)} className="text-gray-400 hover:text-gray-600">
                                <X className="h-5 w-5" />
                            </button>
                        </div>

                        <div className="p-5 space-y-4">
                            <div className="bg-yellow-50 border-l-4 border-yellow-400 p-3 flex gap-3">
                                <AlertTriangle className="h-5 w-5 text-yellow-500 flex-shrink-0 mt-0.5" />
                                <p className="text-sm text-yellow-700">
                                    Você está alterando <strong>{selectedIds.length}</strong> clientes.
                                    Campos vazios não serão alterados.
                                </p>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">É cliente</label>
                                    <SelectBusca
                                        className="w-full"
                                        value={batchData.ehCliente}
                                        onChange={(e) => setBatchData({ ...batchData, ehCliente: e.target.value })}
                                    >
                                        <option value="">Não alterar</option>
                                        <option value="sim">Sim (ativo)</option>
                                        <option value="nao">Não (desativar)</option>
                                    </SelectBusca>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">É fornecedor</label>
                                    <SelectBusca
                                        className="w-full"
                                        value={batchData.tambemFornecedor}
                                        onChange={(e) => setBatchData({ ...batchData, tambemFornecedor: e.target.value })}
                                    >
                                        <option value="">Não alterar</option>
                                        <option value="sim">Sim</option>
                                        <option value="nao">Não</option>
                                    </SelectBusca>
                                </div>
                                {batchData.ehCliente === 'nao' && (
                                    <p className="col-span-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 -mt-1">
                                        Os selecionados somem das listas de venda, rota e dashboards. Cadastro, histórico e cobranças em aberto ficam preservados{batchData.tambemFornecedor === 'sim' ? ' — e continuam como fornecedor' : ''}.
                                    </p>
                                )}
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Novo Vendedor</label>
                                <SelectBusca
                                    className="w-full"
                                    value={batchData.idVendedor}
                                    onChange={(e) => setBatchData({ ...batchData, idVendedor: e.target.value })}
                                >
                                    <option value="">Não alterar</option>
                                    {/* Atribuição: só vendedor na ativa */}
                                    {somenteAtivos(vendedores).map(v => <option key={v.id} value={v.id}>{v.nome}</option>)}
                                </SelectBusca>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Novo Dia de Entrega</label>
                                <SelectBusca
                                    className="w-full"
                                    value={batchData.Dia_de_entrega}
                                    onChange={(e) => setBatchData({ ...batchData, Dia_de_entrega: e.target.value })}
                                >
                                    <option value="">Não alterar</option>
                                    {DIAS_SEMANA.map(dia => <option key={dia} value={dia}>{dia}</option>)}
                                </SelectBusca>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Novo Dia de Venda</label>
                                <SelectBusca
                                    className="w-full"
                                    value={batchData.Dia_de_venda}
                                    onChange={(e) => setBatchData({ ...batchData, Dia_de_venda: e.target.value })}
                                >
                                    <option value="">Não alterar</option>
                                    {DIAS_SEMANA.map(dia => <option key={dia} value={dia}>{dia}</option>)}
                                </SelectBusca>
                            </div>

                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Canais de Atendimento</label>
                                <p className="text-xs text-gray-500 mb-2">Selecione para <strong>sobrescrever</strong> a lista atual.</p>
                                <div className="flex gap-2">
                                    {['Presencial', 'Whatsapp', 'Telefone'].map(canal => (
                                        <button
                                            key={canal}
                                            type="button"
                                            onClick={() => {
                                                const atuais = batchData.Formas_Atendimento || [];
                                                const novo = atuais.includes(canal) ? atuais.filter(c => c !== canal) : [...atuais, canal];
                                                setBatchData({ ...batchData, Formas_Atendimento: novo });
                                            }}
                                            className={`px-3 py-1.5 rounded text-sm border flex items-center gap-1.5 transition-colors ${(batchData.Formas_Atendimento || []).includes(canal)
                                                ? 'bg-primary text-white border-primary'
                                                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                                                }`}
                                        >
                                            {canal === 'Presencial' && <User className="h-3.5 w-3.5" />}
                                            {canal === 'Whatsapp' && <MessageCircle className="h-3.5 w-3.5" />}
                                            {canal === 'Telefone' && <Phone className="h-3.5 w-3.5" />}
                                            {canal}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        <div className="bg-gray-50 px-5 py-3 border-t border-gray-200 flex justify-end gap-3">
                            <button
                                onClick={() => setIsBatchModalOpen(false)}
                                className="px-4 py-2 bg-white border border-gray-300 rounded-md text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={handleBatchSubmit}
                                className="px-4 py-2 bg-primary text-white rounded-md text-sm font-medium hover:bg-blue-700 flex items-center gap-2"
                            >
                                <Save className="h-4 w-4" />
                                Aplicar Alterações
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Popup "Contas em aberto" (componente único do app) */}
            {clienteInadimplente && (
                <PopupContasEmAberto clienteId={clienteInadimplente.uuid} clienteNome={clienteInadimplente.nome} onClose={() => setClienteInadimplente(null)} />
            )}
        </div>
    );
};

export default ListaClientes;
