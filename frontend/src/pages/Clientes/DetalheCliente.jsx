import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import clienteService from '../../services/clienteService';
import vendedorService from '../../services/vendedorService';
import tabelaPrecoService from '../../services/tabelaPrecoService';
import condicaoPagamentoService from '../../services/condicaoPagamentoService';
import MultiSelect from '../../components/MultiSelect';
import atendimentoService from '../../services/atendimentoService';
import pedidoService from '../../services/pedidoService';
import categoriaClienteService from '../../services/categoriaClienteService';
import clienteInsightService from '../../services/clienteInsightService';
import leadService from '../../services/leadService';
import devolucaoService from '../../services/devolucaoService';
import { API_URL } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { ArrowLeft, MapPin, Phone, Mail, Calendar, FileText, Save, X, User, Building, DollarSign, MessageCircle, Clock, ClipboardList, ShoppingCart, Package, Sparkles, RefreshCw, Image, UserPlus, Search, ExternalLink, Truck, CreditCard, AlertTriangle, ShieldCheck, CheckCircle } from 'lucide-react';
import SelectBusca from '../../components/SelectBusca';
import CampoCidade from '../../components/CampoCidade';
import ModalCidadeReceita from '../../components/ModalCidadeReceita';
import { resolverCidadeDaReceita, erroCidadeNaoCadastrada } from '../../services/cidadeService';
import CampoWhatsapps from '../../components/CampoWhatsapps';
import SeloMatrizFilial from '../../components/SeloMatrizFilial';
import { normalizarDoc, formatarDoc, mascaraDoc, validarDoc, validarIeCnpjNoCadastro, opcoesIndicadorIe, indicadorIeParaExibir } from '../../utils/documento'; // inclui CNPJ ALFANUMÉRICO
import { validarNomeCadastro, rotulosNome, tipoDoc } from '../../utils/validarNomeCadastro';
import toast from 'react-hot-toast';
import gpsClientesService from '../../services/gpsClientesService';
import ModalPontoGps from '../../components/ModalPontoGps';
import whatsappClientesService, { rotuloMotivo, calcularValidaAte } from '../../services/whatsappClientesService';
import ContatosCliente from './ContatosCliente';
import TelefonesPreferenciaCliente from './TelefonesPreferenciaCliente';
import HistoricoAlteracoesCliente from './HistoricoAlteracoesCliente';
import QualidadeGps, { avaliarGps } from '../../components/Clientes/QualidadeGps';
import HistoricoEndereco from '../../components/Clientes/HistoricoEndereco';
import QualidadeWhatsapp, { avaliarWhatsapp } from '../../components/Clientes/QualidadeWhatsapp';
import EstadoVazio from '../../components/EstadoVazio';
import { rotuloFormaAConfirmar } from '../../components/SeloInadimplencia';
import { ContasEmAbertoLista, AcoesContasEmAberto } from '../../components/PopupContasEmAberto';
import { detalheAtualizacao } from '../../utils/gpsQuemAtualizou';
import SeloRegime, { clienteEhPJ } from '../../components/SeloRegime';
import CampoNumero from '../../components/CampoNumero';
import CartaoOutraLoja from '../../components/LocalEntrega/CartaoOutraLoja'; // "Outra loja para entrega" (só com a flag editor ligada)

// Data curta em pt-BR, tolerante a valor nulo/inválido vindo do backend
const fmtDataBr = (v) => {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d) ? '' : d.toLocaleDateString('pt-BR');
};

// Data PURA (gravada à meia-noite UTC, ex.: dataExclusaoSimples): formata em UTC
// para não voltar um dia no fuso de Brasília.
const fmtDataPuraBr = (v) => {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
};

// Toggle switch inline
const Toggle = ({ checked, onChange }) => (
    <button
        type="button"
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none ${checked ? 'bg-blue-600' : 'bg-gray-200'}`}
    >
        <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-6' : 'translate-x-1'}`} />
    </button>
);

// Card section wrapper
const SectionCard = ({ icon: Icon, title, badge, children }) => (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100 rounded-t-xl">
            <Icon className="h-4 w-4 text-blue-600 shrink-0" />
            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{title}</span>
            {badge && <span className="ml-auto">{badge}</span>}
        </div>
        <div className="p-5">{children}</div>
    </div>
);

const DIAS_SEMANA = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM', 'N/D'];

const DayPicker = ({ label, selected, onChange }) => {
    const selectedDays = selected ? selected.split(',').map(d => d.trim()) : [];

    const toggleDay = (day) => {
        let newDays;
        if (selectedDays.includes(day)) {
            newDays = selectedDays.filter(d => d !== day);
        } else {
            newDays = [...selectedDays, day];
            newDays.sort((a, b) => DIAS_SEMANA.indexOf(a) - DIAS_SEMANA.indexOf(b));
        }
        onChange(newDays.join(', '));
    };

    return (
        <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{label}</label>
            <div className="flex flex-wrap gap-2">
                {DIAS_SEMANA.map(day => (
                    <button
                        key={day}
                        type="button"
                        onClick={() => toggleDay(day)}
                        className={`px-3 py-2 text-xs font-bold rounded border transition-colors ${selectedDays.includes(day)
                            ? 'bg-primary text-white border-primary'
                            : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'
                            }`}
                    >
                        {day}
                    </button>
                ))}
            </div>
        </div>
    );
};

const DetalheCliente = () => {
    const { uuid } = useParams();
    const navigate = useNavigate();
    const { user } = useAuth();
    const perms = user?.permissoes || {};
    // Espelha o gate do backend (clienteController.atualizar): quem pode editar o cadastro sincronizado com o CA
    const podeEditarCadastroCA = perms.admin || perms.clientes?.edit || perms.Pode_Editar_GPS;
    // Espelha o gate do backend (gpsClientesRoutes.js POST /cliente/:uuid/ponto)
    const podeEditarPontoGps = !!(perms.admin || perms.Pode_Editar_GPS || perms.clientes?.edit || perms.Pode_Executar_Entregas);
    const [cliente, setCliente] = useState(null);
    const [atualizandoRegime, setAtualizandoRegime] = useState(false);
    const [erroIe, setErroIe] = useState(''); // CNPJ sem inscrição estadual (nem isento) — mesma regra do servidor
    // Backend: admin OU clientes.edit (sem o Pode_Editar_GPS do podeEditarCadastroCA)
    const podeAtualizarRegime = !!(perms.admin || perms.clientes?.edit);
    const atualizarRegime = async () => {
        if (atualizandoRegime) return;
        setAtualizandoRegime(true);
        try {
            const r = await clienteService.atualizarRegime(uuid);
            if (r?.ok) {
                setCliente(c => ({ ...c, regimeFiscal: r.regimeFiscal }));
                toast.success('Regime tributário atualizado.');
            } else {
                toast.error(r?.erro || 'Não foi possível consultar a Receita agora. Tente mais tarde.');
            }
        } catch (err) {
            toast.error(err.response?.data?.erro || err.response?.data?.message || err.response?.data?.error || 'Erro ao atualizar o regime.');
        } finally {
            setAtualizandoRegime(false);
        }
    };
    // Ponto GPS: mapa + selo + cliente balcão
    const [showMapaGps, setShowMapaGps] = useState(false);
    const [gpsInfo, setGpsInfo] = useState(null); // { balcao, selo, sugestao, balcaoPorNome }
    // "Quem atualizou o ponto GPS e quando" — caixa + histórico completo (Logística)
    const [ultimaMudancaGps, setUltimaMudancaGps] = useState(null);
    // Histórico do endereço: versão antiga escolhida (mapa do card Localização) + recarga da lista
    const [versaoEmFoco, setVersaoEmFoco] = useState(null);
    const [historicoKey, setHistoricoKey] = useState(0);
    // Situação do WhatsApp do cliente vem de `cliente.whatsappStatus` — lido só via
    // `avaliarWhatsapp(cliente)` (situacaoWhatsappAtual), fonte única de verdade.
    // Validade da dispensa — só para completar "dispensado até" quando o registro
    // é antigo e não traz dispensaValidaAte. Falha em silêncio: é detalhe informativo.
    const [diasValidadeDispensa, setDiasValidadeDispensa] = useState(null);
    const [salvandoBalcao, setSalvandoBalcao] = useState(false);
    const podeLiberarBalcao = !!(perms.admin || perms.Pode_Liberar_Cliente_Balcao);
    const [condicoesPagamento, setCondicoesPagamento] = useState([]);
    const [condicoesPagamentoCA, setCondicoesPagamentoCA] = useState([]);
    const [vendedores, setVendedores] = useState([]);
    const [categoriasCliente, setCategoriasCliente] = useState([]);
    const [loading, setLoading] = useState(true);
    const [abaAtiva, setAbaAtiva] = useState('operacional');
    const [atendimentos, setAtendimentos] = useState([]);
    const [pedidosCliente, setPedidosCliente] = useState([]);

    // Stage 2: Insights
    const [insight, setInsight] = useState(null);
    const [recalculandoInsight, setRecalculandoInsight] = useState(false);

    // Leads vinculados
    const [leadsCliente, setLeadsCliente] = useState([]);

    const [formData, setFormData] = useState({
        Dia_de_entrega: '',
        Dia_de_venda: '',
        Ponto_GPS: '',
        Observacoes_Gerais: '',
        Condicao_de_pagamento: '',
        idVendedor: '',
        Formas_Atendimento: [],
        condicoes_pagamento_permitidas: [],
        indicacaoId: '',
        categoriaClienteId: '',
        cicloCompraPersonalizadoDias: '',
        insightAtivo: true,
        observacaoComercialFixa: '',
        recebeAvisoPedido: true,
        // Cadastro (contato/fiscal)
        Email: '',
        Telefone_Celular: '',
        Whatsapps: [],
        Inscricao_Estadual: '',
        Indicador_Inscricao_Estadual: '',
        // Cadastro (identificação/endereço) — editável 100% pelo app
        Nome: '',
        NomeFantasia: '',
        Documento: '',
        Telefone: '',
        End_Logradouro: '',
        End_Numero: '',
        End_Complemento: '',
        End_Bairro: '',
        End_Cidade: '',
        End_Estado: '',
        End_CEP: '',
        // Perfis do cadastro: cliente (Ativo) e espelho na tabela de fornecedores
        ehCliente: true,
        tambemFornecedor: false
    });
    const [consultandoCnpj, setConsultandoCnpj] = useState(false);
    // Cidade da Receita fora do cadastro oficial → modal "cadastrar ou escolher outra";
    // 400 CIDADE_NAO_CADASTRADA ao salvar → abre o cadastro já com o nome.
    const [cidadeReceita, setCidadeReceita] = useState(null);
    const [cidadeInvalida, setCidadeInvalida] = useState(false);
    const [abrirCadastroCidade, setAbrirCadastroCidade] = useState(null);

    // Indicação (busca de cliente)
    const [indicacaoSearch, setIndicacaoSearch] = useState('');
    const [indicacaoResultados, setIndicacaoResultados] = useState([]);
    const [indicacaoNome, setIndicacaoNome] = useState('');
    const [showIndicacaoDropdown, setShowIndicacaoDropdown] = useState(false);
    const [devolucoesCliente, setDevolucoesCliente] = useState([]);

    useEffect(() => {
        fetchData();
    }, [uuid]);

    // Situação financeira (faixa fixa + aba Financeiro) — fonte única do servidor
    const [inad, setInad] = useState(null);
    useEffect(() => {
        let vivo = true;
        setInad(null);
        clienteService.obterInadimplencia(uuid).then(d => { if (vivo) setInad(d); }).catch(() => {});
        return () => { vivo = false; };
    }, [uuid]);

    const fetchData = async () => {
        try {
            const [clienteData, condicoesData, condicoesCAData, vendedoresData, categoriasCli] = await Promise.all([
                clienteService.detalhar(uuid),
                tabelaPrecoService.listar(true),
                condicaoPagamentoService.listar(),
                vendedorService.listarAtivos(),
                categoriaClienteService.listar().catch(() => [])
            ]);

            setCliente(clienteData);
            if (clienteData?.whatsappStatus?.dispensaMotivo && !clienteData.whatsappStatus.dispensaValidaAte) {
                whatsappClientesService.config()
                    .then(cfg => setDiasValidadeDispensa(cfg?.diasValidadeDispensa ?? null))
                    .catch(() => { });
            }
            setCondicoesPagamento(condicoesData);
            setCondicoesPagamentoCA(condicoesCAData);
            setVendedores(vendedoresData);
            setCategoriasCliente(categoriasCli);

            // Selo/balcão do ponto GPS (tabela lateral) — não pode travar a tela se falhar
            gpsClientesService.cliente(uuid)
                .then(r => {
                    setGpsInfo(r.cliente?.gps || {});
                    setUltimaMudancaGps(r?.ultimaMudanca || null);
                })
                .catch(() => setGpsInfo({}));

            try {
                const atends = await atendimentoService.listarPorCliente(uuid);
                setAtendimentos(atends);
            } catch (e) {
                console.groupCollapsed('⚠️ Erro ao listar atendimentos');
                console.error(e);
                console.groupEnd();
            }

            try {
                const insightsData = await clienteInsightService.obterInsightPorCliente(uuid);
                setInsight(insightsData);
            } catch (e) {
                console.groupCollapsed('⚠️ Erro ao buscar insights do cliente');
                console.error(e);
                console.groupEnd();
            }
            try {
                const peds = await pedidoService.listar({ clienteId: uuid });
                const pedsSorted = (Array.isArray(peds) ? peds : []).sort(
                    (a, b) => new Date(b.dataVenda || b.createdAt) - new Date(a.dataVenda || a.createdAt)
                );
                setPedidosCliente(pedsSorted);
            } catch (_) { setPedidosCliente([]); }

            try {
                const leadsData = await leadService.buscarPorCliente(uuid);
                setLeadsCliente(leadsData || []);
            } catch (_) { setLeadsCliente([]); }

            try {
                const devsData = await devolucaoService.listar({ clienteId: uuid, tamanhoPagina: 100 });
                setDevolucoesCliente(devsData.items || []);
            } catch (_) { setDevolucoesCliente([]); }

            setFormData({
                Dia_de_entrega: clienteData.Dia_de_entrega || '',
                Dia_de_venda: clienteData.Dia_de_venda || '',
                Ponto_GPS: clienteData.Ponto_GPS || '',
                Observacoes_Gerais: clienteData.Observacoes_Gerais || '',
                Condicao_de_pagamento: clienteData.Condicao_de_pagamento || '',
                idVendedor: clienteData.idVendedor || '',
                Formas_Atendimento: clienteData.Formas_Atendimento || [],
                condicoes_pagamento_permitidas: clienteData.condicoes_pagamento_permitidas || [],
                indicacaoId: clienteData.indicacaoId || '',
                categoriaClienteId: clienteData.categoriaClienteId || '',
                cicloCompraPersonalizadoDias: clienteData.cicloCompraPersonalizadoDias || '',
                insightAtivo: clienteData.insightAtivo !== undefined ? clienteData.insightAtivo : true,
                observacaoComercialFixa: clienteData.observacaoComercialFixa || '',
                recebeAvisoPedido: clienteData.recebeAvisoPedido !== undefined ? clienteData.recebeAvisoPedido : true,
                Email: clienteData.Email || '',
                Telefone_Celular: clienteData.Telefone_Celular || '',
                Whatsapps: clienteData.Whatsapps || [],
                Inscricao_Estadual: clienteData.Inscricao_Estadual || '',
                Indicador_Inscricao_Estadual: clienteData.Indicador_Inscricao_Estadual || '',
                Nome: clienteData.Nome || '',
                NomeFantasia: clienteData.NomeFantasia || '',
                Documento: clienteData.Documento || '',
                Telefone: clienteData.Telefone || '',
                End_Logradouro: clienteData.End_Logradouro || '',
                End_Numero: clienteData.End_Numero || '',
                End_Complemento: clienteData.End_Complemento || '',
                End_Bairro: clienteData.End_Bairro || '',
                End_Cidade: clienteData.End_Cidade || '',
                End_Estado: clienteData.End_Estado || '',
                End_CEP: clienteData.End_CEP || '',
                ehCliente: clienteData.Ativo !== false,
                tambemFornecedor: !!clienteData.tambemFornecedor
            });

            // Setar nome da indicação se existir
            if (clienteData.indicacao) {
                setIndicacaoNome(clienteData.indicacao.NomeFantasia || clienteData.indicacao.Nome);
            }

        } catch (error) {
            console.error('Erro ao carregar dados:', error);
        } finally {
            setLoading(false);
        }
    };

    // Buscar clientes para indicação
    const handleBuscarIndicacao = async (texto) => {
        setIndicacaoSearch(texto);
        if (texto.length < 2) {
            setIndicacaoResultados([]);
            setShowIndicacaoDropdown(false);
            return;
        }
        try {
            const res = await clienteService.listar({ search: texto, limit: 8 });
            const lista = (res.data || res || []).filter(c => c.UUID !== uuid);
            setIndicacaoResultados(lista);
            setShowIndicacaoDropdown(lista.length > 0);
        } catch {
            setIndicacaoResultados([]);
        }
    };

    const handleSelecionarIndicacao = (cli) => {
        setFormData({ ...formData, indicacaoId: cli.UUID });
        setIndicacaoNome(cli.NomeFantasia || cli.Nome);
        setIndicacaoSearch('');
        setIndicacaoResultados([]);
        setShowIndicacaoDropdown(false);
    };

    const handleLimparIndicacao = () => {
        setFormData({ ...formData, indicacaoId: '' });
        setIndicacaoNome('');
        setIndicacaoSearch('');
    };

    // Consulta da IE no Sintegra SC: a página não aceita CNPJ pela URL,
    // então copiamos o CNPJ para a área de transferência e abrimos a consulta (basta colar).
    const abrirSintegra = async () => {
        const cnpj = normalizarDoc(cliente?.Documento); // preserva letras do CNPJ alfanumérico
        try {
            if (cnpj) await navigator.clipboard.writeText(cnpj);
        } catch { /* clipboard pode falhar sem HTTPS; segue abrindo */ }
        window.open('https://sat.sef.sc.gov.br/tax.NET/Sat.Cadastro.Web/ComprovanteIE/Consulta.aspx', '_blank');
        if (cnpj) alert('CNPJ copiado! Cole no campo do Sintegra SC e clique em Buscar.');
    };

    // Re-consulta o CNPJ na Receita/SEFAZ e preenche o formulário (nada é salvo até clicar em Salvar)
    const handleAtualizarPeloCnpj = async () => {
        const cnpj = normalizarDoc(formData.Documento);
        if (cnpj.length !== 14) {
            alert('A busca automática só funciona com CNPJ (14 posições).');
            return;
        }
        setConsultandoCnpj(true);
        try {
            const r = await clienteService.consultarCnpj(cnpj);
            if (!r.encontrado) {
                alert(r.erro || 'CNPJ não encontrado nas bases públicas.');
                return;
            }
            setFormData(f => ({
                ...f,
                Nome: r.razaoSocial || f.Nome,
                NomeFantasia: r.nomeFantasia || f.NomeFantasia,
                Inscricao_Estadual: r.inscricaoEstadual || f.Inscricao_Estadual,
                Indicador_Inscricao_Estadual: r.indicadorIeSugerido || f.Indicador_Inscricao_Estadual,
                End_Logradouro: r.endereco?.logradouro || f.End_Logradouro,
                End_Numero: r.endereco?.numero || f.End_Numero,
                End_Complemento: r.endereco?.complemento || f.End_Complemento,
                End_Bairro: r.endereco?.bairro || f.End_Bairro,
                End_Estado: r.endereco?.uf || f.End_Estado,
                End_CEP: r.endereco?.cep || f.End_CEP
            }));
            if (r.inscricaoEstadual || r.indicadorIeSugerido) setErroIe('');
            // Cidade NUNCA entra fora do cadastro oficial (o resto do endereço já entrou acima).
            if (r.endereco?.cidade) {
                const rc = await resolverCidadeDaReceita({ cidade: r.endereco.cidade, uf: r.endereco.uf });
                if (rc.ok) { setFormData(f => ({ ...f, End_Cidade: rc.nome || f.End_Cidade })); setCidadeInvalida(false); }
                else { setFormData(f => ({ ...f, End_Cidade: '' })); setCidadeInvalida(true); setCidadeReceita(rc); }
            }
            const ieMsg = r.inscricaoEstadual
                ? `IE encontrada na SEFAZ: ${r.inscricaoEstadual}`
                : (r.ieConsulta?.ok ? 'SEFAZ: sem IE — o indicador foi sugerido como "Isento de inscrição".' : 'IE não consultada automaticamente — confira manualmente.');
            alert(`Dados atualizados a partir da ${r.fonte} (situação: ${r.situacao || '?'}).\n${ieMsg}\n\nConfira os campos e clique em Salvar para gravar.`);
        } catch (e) {
            alert('Falha na consulta: ' + (e.response?.data?.erro || e.message));
        } finally {
            setConsultandoCnpj(false);
        }
    };

    const handleSave = async () => {
        // Validação do cadastro (espelha o backend)
        const email = (formData.Email || '').trim();
        const celular = (formData.Telefone_Celular || '').replace(/\D/g, '');
        const telefone = (formData.Telefone || '').replace(/\D/g, '');
        const ie = (formData.Inscricao_Estadual || '').replace(/\D/g, '');
        const doc = normalizarDoc(formData.Documento);
        const uf = (formData.End_Estado || '').trim().toUpperCase();
        const erros = [];
        // Mesmo critério do servidor: compara com o que está salvo (a ficha manda o formulário
        // inteiro a cada Salvar — cadastro antigo "ruim" segue salvando outros campos).
        const mudouNome = (formData.Nome || '').trim() !== (cliente.Nome || '').trim();
        const mudouFantasia = (formData.NomeFantasia || '').trim() !== (cliente.NomeFantasia || '').trim();
        const mudouDoc = doc !== normalizarDoc(cliente.Documento);
        const reativando = !cliente.Ativo && !!formData.ehCliente;
        const nomeDocMudou = podeEditarCadastroCA && (mudouNome || mudouFantasia || mudouDoc);
        if (podeEditarCadastroCA) {
            if (!formData.Nome.trim()) erros.push('Razão social / nome não pode ficar vazio');
            if (!doc) erros.push('CNPJ/CPF não pode ficar vazio');
            else if (!validarDoc(doc)) erros.push('CNPJ/CPF inválido (confira os dígitos)');
            // CPF: nome mudou / documento mudou / reativação. CNPJ: nome, fantasia ou documento mudou.
            if (doc && validarDoc(doc) && formData.Nome.trim()) {
                const gatilho = tipoDoc(doc) === 'CPF' ? (mudouNome || mudouDoc || reativando) : nomeDocMudou;
                if (gatilho) {
                    const m = validarNomeCadastro({ documento: doc, nome: formData.Nome, nomeFantasia: formData.NomeFantasia });
                    if (m) erros.push(m);
                }
            }
        }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) erros.push('E-mail inválido');
        if (celular && (celular.length < 10 || celular.length > 11)) erros.push('Celular deve ter 10 ou 11 dígitos (com DDD)');
        if (ie && uf === 'SC' && ie.length !== 9) erros.push('Inscrição Estadual de SC deve ter 9 dígitos');
        // CNPJ sem inscrição: ou tem a IE ou é Isento. Mesmo critério do servidor — só confere quando documento,
        // IE ou indicador MUDARAM em relação ao salvo (cadastro antigo pendente segue salvando outros campos).
        const msgIe = podeEditarCadastroCA && doc && validarDoc(doc)
            ? validarIeCnpjNoCadastro(
                { documento: doc, inscricaoEstadual: ie, indicador: formData.Indicador_Inscricao_Estadual },
                { documento: cliente.Documento, inscricaoEstadual: cliente.Inscricao_Estadual, indicador: cliente.Indicador_Inscricao_Estadual })
            : null;
        if (msgIe) erros.push(msgIe);
        setErroIe(msgIe || '');
        if (erros.length) {
            alert('Corrija antes de salvar:\n• ' + erros.join('\n• '));
            if (msgIe) {
                setAbaAtiva('operacional');
                setTimeout(() => document.getElementById('campo-ie-cliente')?.focus(), 80);
            }
            return;
        }

        if (podeEditarCadastroCA && !formData.ehCliente && !formData.tambemFornecedor && cliente.Ativo) {
            if (!window.confirm('Desmarcando "É cliente" e "Também é fornecedor", o cadastro fica INATIVO e some de todas as telas. O histórico é preservado e dá para reativar depois. Continuar?')) return;
        }

        try {
            // Envia já normalizado (celular/telefone/IE só dígitos; documento sem pontuação)
            await clienteService.atualizar(uuid, {
                ...formData,
                Ativo: !!formData.ehCliente,
                Email: email,
                Telefone_Celular: celular,
                Telefone: telefone,
                Inscricao_Estadual: ie,
                // Nome/Fantasia/Documento só vão quando mudaram (os 3 juntos): o servidor só valida
                // a regra CPF/CNPJ quando eles chegam — cadastro antigo salva outros campos normalmente.
                ...(nomeDocMudou
                    ? { Documento: doc }
                    : { Nome: undefined, NomeFantasia: undefined, Documento: undefined }),
                End_Estado: uf,
                origem: 'CADASTRO'
            });
            alert('Dados atualizados com sucesso!');
            navigate('/clientes');
        } catch (error) {
            const ec = erroCidadeNaoCadastrada(error);
            if (ec) {
                setCidadeInvalida(true);
                alert(`A cidade "${ec.cidade}" não está no cadastro. Cadastre-a ou escolha outra da lista.`);
                setAbrirCadastroCidade({ nome: ec.cidade, n: Date.now() });
                return;
            }
            if (error.response?.data?.codigo === 'CNPJ_SEM_IE') {
                // Mensagem pronta do servidor — mostrada junto do campo da inscrição
                setErroIe(error.response.data.error);
                setAbaAtiva('operacional');
                setTimeout(() => document.getElementById('campo-ie-cliente')?.focus(), 80);
            }
            alert('Erro ao atualizar cliente: ' + (error.response?.data?.error || error.message));
        }
    };

    const handleRecalcularInsight = async () => {
        if (!window.confirm('Forçar o recálculo imediato dos indicadores deste cliente?')) return;
        setRecalculandoInsight(true);
        try {
            const novoInsight = await clienteInsightService.recalcularManual(uuid);
            setInsight(novoInsight);
            alert('Insights recalculados com sucesso!');
        } catch (error) {
            alert('Erro ao recalcular insights: ' + (error.response?.data?.error || error.message));
        } finally {
            setRecalculandoInsight(false);
        }
    };

    const handleCancel = () => {
        navigate('/clientes');
    };

    // "Corrigir agora" da faixa de cadastro a corrigir: abre a aba Cadastro e põe o cursor no
    // campo certo (Nome no CPF; Fantasia no CNPJ).
    const irParaCampoCorrigir = () => {
        const campo = cliente?.cadastroACorrigir?.campo === 'NomeFantasia' ? 'campo-fantasia-cliente' : 'campo-nome-cliente';
        setAbaAtiva('operacional');
        setTimeout(() => {
            const el = document.getElementById(campo);
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.focus();
            }
        }, 80);
    };

    // "Corrigir agora" da faixa de CNPJ sem inscrição: abre a aba Cadastro e põe o cursor no campo da IE.
    const irParaCampoIe = () => {
        setAbaAtiva('operacional');
        setTimeout(() => {
            const el = document.getElementById('campo-ie-cliente');
            if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
        }, 80);
    };

    // Recarrega só o pedacinho necessário depois de ajustar o ponto/WhatsApp
    // na aba Qualidade dos Dados — evita re-buscar pedidos/atendimentos/insights.
    const atualizarQualidadeGps = async () => {
        try {
            const r = await gpsClientesService.cliente(uuid);
            setGpsInfo(r?.cliente?.gps || {});
            setUltimaMudancaGps(r?.ultimaMudanca || null);
            if (r?.cliente?.Ponto_GPS) setFormData(f => ({ ...f, Ponto_GPS: r.cliente.Ponto_GPS }));
        } catch { /* falha silenciosa: o card já mostrou o resultado do próprio salvamento */ }
        setHistoricoKey(k => k + 1);
    };
    // Depois de restaurar uma versão do histórico: relê o cadastro (endereço escrito + ponto)
    // para a aba Cadastro e os cards mostrarem o valor novo sem recarregar a página.
    const aposRestaurarEndereco = async () => {
        try {
            const c = await clienteService.detalhar(uuid);
            setCliente(c);
            setFormData(f => ({
                ...f,
                Ponto_GPS: c.Ponto_GPS || '',
                End_Logradouro: c.End_Logradouro || '', End_Numero: c.End_Numero || '',
                End_Complemento: c.End_Complemento || '', End_Bairro: c.End_Bairro || '',
                End_Cidade: c.End_Cidade || '', End_Estado: c.End_Estado || '', End_CEP: c.End_CEP || '',
            }));
        } catch { /* a lista do histórico já recarrega sozinha */ }
        setVersaoEmFoco(null);
        atualizarQualidadeGps();
    };
    const atualizarQualidadeWhatsapp = async () => {
        try {
            const c = await clienteService.detalhar(uuid);
            setCliente(c);
            if (c?.Telefone_Celular != null) setFormData(f => ({ ...f, Telefone_Celular: c.Telefone_Celular }));
        } catch { /* falha silenciosa: o card já mostrou o resultado do próprio salvamento */ }
    };

    if (loading) return <div className="p-8 text-center text-gray-500">Carregando detalhes do cliente...</div>;
    if (!cliente) return <div className="p-8 text-center text-gray-600">Cliente não encontrado.</div>;

    // Qualidade dos dados: mesma regra usada dentro de QualidadeGps/QualidadeWhatsapp
    // (avaliarGps/avaliarWhatsapp), para o número da aba e o "tudo certo" baterem
    // com o que os cards mostram — sem recalcular a regra duas vezes.
    const situacaoGpsAtual = avaliarGps(formData.Ponto_GPS, gpsInfo);
    const situacaoWhatsappAtual = avaliarWhatsapp(cliente);
    const pendenciasQualidade = (situacaoGpsAtual.ok ? 0 : 1) + (situacaoWhatsappAtual.ok ? 0 : 1);

    return (
        <div className="w-full px-3 sm:px-4 py-4 max-w-screen-2xl">
            <button
                onClick={() => navigate('/clientes')}
                className="mb-4 flex items-center text-gray-600 hover:text-gray-900"
            >
                <ArrowLeft className="h-5 w-5 mr-1" /> Voltar
            </button>

            {/* Cabeçalho */}
            <div className="bg-white shadow rounded-lg p-6 mb-6 border-l-4 border-primary">
                <div className="flex justify-between items-start">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">
                            <span className="text-sm font-normal text-gray-500 block mb-1">Razão Social</span>
                            {cliente.Nome}
                        </h1>
                        {cliente.NomeFantasia && (
                            <p className="text-lg text-gray-600 font-medium mt-1">
                                <span className="text-sm font-normal text-gray-400">Fantasia:</span> {cliente.NomeFantasia}
                            </p>
                        )}
                        <p className="text-gray-500 text-sm mt-3">
                            <span className="font-medium text-gray-600">
                                {String(cliente.Tipo_Pessoa).toUpperCase().includes('JUR') ? 'CNPJ' : 'CPF'}:
                            </span> {formatarDoc(cliente.Documento)}
                            <SeloMatrizFilial documento={cliente.Documento} className="ml-2 align-middle" />
                        </p>
                    </div>
                    <span className={`px-3 py-1 rounded-full font-medium text-sm ${cliente.Ativo ? 'bg-green-100 text-green-800' : (cliente.tambemFornecedor ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700')}`}>
                        {cliente.Ativo ? 'ATIVO' : (cliente.tambemFornecedor ? 'SÓ FORNECEDOR' : 'INATIVO')}
                    </span>
                </div>
            </div>

            {/* Faixa fixa de inadimplência — fica à vista em todas as abas */}
            {inad && (inad.inadimplente || inad.aConfirmar) && (
                <div data-faixa-inad={inad.inadimplente ? 'vermelha' : 'amarela'}
                    className={`mb-4 rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 ${inad.inadimplente ? 'bg-red-50 border-red-300 text-red-800' : 'bg-amber-50 border-amber-300 text-amber-900'}`}>
                    <div className="flex items-start gap-2 flex-1 min-w-0">
                        {inad.inadimplente ? <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> : <Clock className="h-4 w-4 shrink-0 mt-0.5" />}
                        <div className="text-sm min-w-0">
                            {inad.inadimplente ? (
                                <>
                                    <p className="font-bold">Em atraso {Number(inad.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
                                    <p className="text-xs opacity-90">
                                        {inad.parcelasVencidas} {Number(inad.parcelasVencidas) === 1 ? 'parcela' : 'parcelas'}
                                        {inad.diasMaisAntiga != null ? ` · mais antiga há ${inad.diasMaisAntiga} dias` : ''}
                                    </p>
                                </>
                            ) : (
                                <>
                                    <p className="font-bold">A confirmar {Number(inad.aConfirmar.valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
                                    <p className="text-xs opacity-90">
                                        {rotuloFormaAConfirmar(inad.aConfirmar.forma) || 'Pagamento'} apontado na entrega{inad.aConfirmar.dias != null ? ` há ${inad.aConfirmar.dias} dias` : ''} · o escritório está conferindo
                                    </p>
                                </>
                            )}
                        </div>
                    </div>
                    <button type="button" onClick={() => setAbaAtiva('financeiro')}
                        className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-full bg-white border border-current text-sm font-semibold shrink-0">
                        Ver contas
                    </button>
                </div>
            )}

            {/* Faixa fixa de "Corrigir cadastro" — nome de CPF sem sobrenome / CNPJ sem fantasia */}
            {cliente.cadastroACorrigir && (
                <div data-faixa-corrigir-cadastro={cliente.cadastroACorrigir.bloqueia ? 'vermelha' : 'ambar'}
                    className={`mb-4 rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 ${cliente.cadastroACorrigir.bloqueia ? 'bg-red-50 border-red-300 text-red-800' : 'bg-amber-50 border-amber-300 text-amber-900'}`}>
                    <div className="flex items-start gap-2 flex-1 min-w-0">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <div className="text-sm min-w-0">
                            {cliente.cadastroACorrigir.bloqueia ? (
                                <>
                                    <p className="font-bold">Corrigir cadastro: este cliente está bloqueado para novos pedidos, amostras e notas até o nome ficar com nome e sobrenome</p>
                                    {cliente.cadastroACorrigir.mensagem && <p className="text-xs opacity-90 mt-0.5">{cliente.cadastroACorrigir.mensagem}</p>}
                                </>
                            ) : (
                                <>
                                    <p className="font-bold">Corrigir cadastro</p>
                                    {cliente.cadastroACorrigir.mensagem && <p className="text-xs opacity-90 mt-0.5">{cliente.cadastroACorrigir.mensagem}</p>}
                                </>
                            )}
                        </div>
                    </div>
                    {podeEditarCadastroCA && (
                        <button type="button" onClick={irParaCampoCorrigir}
                            className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-full bg-white border border-current text-sm font-semibold shrink-0">
                            Corrigir agora
                        </button>
                    )}
                </div>
            )}

            {/* CNPJ sem inscrição estadual e sem "isento" — a nota não sai (quando a trava da nota está ligada). Não bloqueia salvar. */}
            {cliente.ieNota && cliente.ieNota.ok === false && formData.ehCliente && (
                <div data-faixa-ie-pendente
                    className="mb-4 rounded-xl border bg-amber-50 border-amber-300 text-amber-900 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                    <div className="flex items-start gap-2 flex-1 min-w-0">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <div className="text-sm min-w-0">
                            <p className="font-bold">CNPJ sem inscrição estadual</p>
                            <p className="text-xs opacity-90 mt-0.5">Preencha a inscrição estadual ou marque “Isento de inscrição” no cadastro. Sem isso a nota fiscal deste cliente pode ser recusada.</p>
                        </div>
                    </div>
                    {podeEditarCadastroCA && (
                        <button type="button" onClick={irParaCampoIe}
                            className="min-h-[44px] sm:min-h-0 px-4 py-2 rounded-full bg-white border border-current text-sm font-semibold shrink-0">
                            Corrigir agora
                        </button>
                    )}
                </div>
            )}

            {/* Abas — pílula (Linguagem visual v2, CLAUDE.md), scroll horizontal no mobile */}
            <div className="flex items-center gap-1.5 mb-5 overflow-x-auto hide-scrollbar pb-0.5">
                <button
                    onClick={() => setAbaAtiva('operacional')}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[36px] transition-colors ${abaAtiva === 'operacional' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                    ✏️ Cadastro
                </button>
                <button
                    onClick={() => setAbaAtiva('qualidade')}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[36px] flex items-center gap-1.5 transition-colors ${abaAtiva === 'qualidade' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                    <ShieldCheck className="h-3.5 w-3.5" /> Qualidade dos dados
                    {pendenciasQualidade > 0 && (
                        <span className={`rounded-full px-1.5 text-[11px] ${abaAtiva === 'qualidade' ? 'bg-white/20' : 'bg-black/[.08]'}`}>{pendenciasQualidade}</span>
                    )}
                </button>
                <button
                    onClick={() => setAbaAtiva('financeiro')}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[44px] md:min-h-[36px] flex items-center gap-1.5 transition-colors ${abaAtiva === 'financeiro' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                    <DollarSign className="h-3.5 w-3.5" /> Financeiro
                    {inad?.parcelasVencidas > 0 && (
                        <span className="rounded-full px-1.5 text-[11px] bg-red-600 text-white">{inad.parcelasVencidas}</span>
                    )}
                </button>
                <button
                    onClick={() => setAbaAtiva('admin')}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[36px] transition-colors ${abaAtiva === 'admin' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                    ⚙️ Admin
                </button>
                <button
                    onClick={() => setAbaAtiva('historico')}
                    className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[36px] transition-colors ${abaAtiva === 'historico' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                >
                    Histórico ({atendimentos.length + pedidosCliente.length + devolucoesCliente.length + leadsCliente.reduce((acc, l) => acc + (l.atendimentos?.length || 0), 0)})
                </button>
                {podeEditarCadastroCA && (
                    <button
                        onClick={() => setAbaAtiva('alteracoes')}
                        className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[44px] md:min-h-[36px] transition-colors ${abaAtiva === 'alteracoes' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                    >
                        Alterações
                    </button>
                )}
                {leadsCliente.length > 0 && (
                    <button
                        onClick={() => setAbaAtiva('lead')}
                        className={`shrink-0 whitespace-nowrap px-3.5 py-2 rounded-full text-sm font-bold min-h-[36px] transition-colors ${abaAtiva === 'lead' ? 'bg-house text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}
                    >
                        Lead ({leadsCliente.length})
                    </button>
                )}
            </div>

            {/* ============================= ABA: ALTERAÇÕES (histórico do cadastro) ============================= */}
            {abaAtiva === 'alteracoes' && podeEditarCadastroCA && (
                <HistoricoAlteracoesCliente clienteId={uuid} />
            )}

            {/* ============================= ABA: FINANCEIRO ============================= */}
            {abaAtiva === 'financeiro' && (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden mb-6">
                    <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
                        <DollarSign className="h-4 w-4 text-primary" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Contas em aberto</span>
                    </div>
                    {!inad ? (
                        <p className="text-sm text-gray-500 text-center py-8">Carregando...</p>
                    ) : (inad.contas || []).length === 0 && !inad.inadimplente ? (
                        <p className="text-sm text-gray-600 text-center py-8">Nenhuma conta em aberto para este cliente.</p>
                    ) : (
                        <>
                            <ContasEmAbertoLista detalhe={inad} />
                            <AcoesContasEmAberto clienteId={uuid} clienteNome={cliente.NomeFantasia || cliente.Nome} detalhe={inad} className="px-4 py-3 border-t border-gray-100" />
                        </>
                    )}
                </div>
            )}

            {/* ============================= ABA: QUALIDADE DOS DADOS ============================= */}
            {abaAtiva === 'qualidade' && (
                pendenciasQualidade === 0 ? (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                        <EstadoVazio
                            icon={ShieldCheck}
                            titulo="Tudo certo com este cliente"
                            descricao="Ponto GPS conferido e WhatsApp em ordem — nenhuma pendência de cadastro."
                        />
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 pt-0">
                            <QualidadeGps
                                clienteUuid={uuid}
                                clienteNome={formData.NomeFantasia || formData.Nome || ''}
                                pontoGps={formData.Ponto_GPS}
                                gps={gpsInfo}
                                podeEditar={podeEditarPontoGps}
                                onAtualizado={atualizarQualidadeGps}
                                versaoEmFoco={versaoEmFoco}
                                onVoltarAtual={() => setVersaoEmFoco(null)}
                            />
                            <QualidadeWhatsapp
                                clienteUuid={uuid}
                                clienteNome={formData.NomeFantasia || formData.Nome || ''}
                                cliente={cliente}
                                diasValidadeDispensa={diasValidadeDispensa}
                                podeEditar={podeEditarCadastroCA}
                                onAtualizado={atualizarQualidadeWhatsapp}
                            />
                            <HistoricoEndereco
                            clienteUuid={uuid}
                            className="md:col-span-2"
                            podeRestaurarTexto={!!podeEditarCadastroCA}
                            podeRestaurarPonto={podeEditarPontoGps}
                            versaoEmFoco={versaoEmFoco}
                            onVerNoMapa={setVersaoEmFoco}
                            onRestaurado={aposRestaurarEndereco}
                            recarregarKey={historicoKey}
                        />
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <QualidadeGps
                            clienteUuid={uuid}
                            clienteNome={formData.NomeFantasia || formData.Nome || ''}
                            pontoGps={formData.Ponto_GPS}
                            gps={gpsInfo}
                            podeEditar={podeEditarPontoGps}
                            onAtualizado={atualizarQualidadeGps}
                            versaoEmFoco={versaoEmFoco}
                            onVoltarAtual={() => setVersaoEmFoco(null)}
                        />
                        <QualidadeWhatsapp
                            clienteUuid={uuid}
                            clienteNome={formData.NomeFantasia || formData.Nome || ''}
                            cliente={cliente}
                            diasValidadeDispensa={diasValidadeDispensa}
                            podeEditar={podeEditarCadastroCA}
                            onAtualizado={atualizarQualidadeWhatsapp}
                        />
                        <HistoricoEndereco
                            clienteUuid={uuid}
                            className="md:col-span-2"
                            podeRestaurarTexto={!!podeEditarCadastroCA}
                            podeRestaurarPonto={podeEditarPontoGps}
                            versaoEmFoco={versaoEmFoco}
                            onVerNoMapa={setVersaoEmFoco}
                            onRestaurado={aposRestaurarEndereco}
                            recarregarKey={historicoKey}
                        />
                    </div>
                )
            )}

            {/* ============================= ABA: HISTÓRICO ============================= */}
            {abaAtiva === 'historico' && (() => {
                // Unificar atendimentos (cliente + leads) e pedidos em um único histórico ordenado por data
                const leadAtendimentos = leadsCliente.flatMap(lead =>
                    (lead.atendimentos || []).map(a => ({ ...a, _leadNome: lead.nomeEstabelecimento || `Lead #${lead.numero}`, _leadId: lead.id }))
                );
                const itensHistorico = [
                    ...atendimentos.map(a => ({ ...a, _tipo: 'ATENDIMENTO', _data: new Date(a.criadoEm) })),
                    ...leadAtendimentos.map(a => ({ ...a, _tipo: 'ATENDIMENTO_LEAD', _data: new Date(a.criadoEm) })),
                    ...pedidosCliente.map(p => ({ ...p, _tipo: 'PEDIDO', _data: new Date(p.dataVenda || p.createdAt) })),
                    ...devolucoesCliente.map(d => ({ ...d, _tipo: 'DEVOLUCAO', _data: new Date(d.dataDevolucao) }))
                ].sort((a, b) => b._data - a._data);

                return (
                    <div className="space-y-3 pb-8">
                        {itensHistorico.length === 0 ? (
                            <div className="text-center py-12 text-gray-400">
                                <ClipboardList className="h-10 w-10 mx-auto mb-2" />
                                <p className="font-semibold">Nenhum histórico registrado ainda.</p>
                            </div>
                        ) : (
                            itensHistorico.map(item => {
                                if (item._tipo === 'DEVOLUCAO') {
                                    const dev = item;
                                    const numPedido = dev.pedidoOriginal?.numero
                                        ? (dev.pedidoOriginal.especial ? `ZZ#${dev.pedidoOriginal.numero}` : `#${dev.pedidoOriginal.numero}`)
                                        : '';
                                    return (
                                        <div key={`dev-${dev.id}`} className="border border-red-200 rounded-lg p-3 bg-red-50">
                                            <div className="flex items-center gap-2 mb-1">
                                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-200 text-red-800">DEVOLUÇÃO DEV#{dev.numero}</span>
                                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-200 text-gray-700">{dev.escopo}</span>
                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${dev.status === 'ATIVA' ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-500'}`}>{dev.status}</span>
                                                {dev.tipo === 'CONTA_AZUL' && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">NORMAL</span>}
                                            </div>
                                            <p className="text-sm font-semibold text-red-900">
                                                Pedido {numPedido} · R$ {Number(dev.valorTotal).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                            </p>
                                            <p className="text-xs text-red-700 mt-0.5">
                                                <span className="font-medium">Motivo:</span> {dev.motivo}
                                            </p>
                                            <div className="text-[11px] text-gray-600 mt-1 space-y-0.5">
                                                {dev.itens?.map(it => (
                                                    <p key={it.id}>• {it.produto?.nome || it.produtoId}: {Number(it.quantidade)} × R$ {Number(it.valorUnitario).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>
                                                ))}
                                            </div>
                                            <div className="flex flex-wrap gap-3 text-[10px] text-gray-500 mt-2">
                                                <span>Motorista: {dev.motorista?.nome || '-'}</span>
                                                <span>Entrega: {dev.dataEntregaOriginal ? new Date(dev.dataEntregaOriginal).toLocaleDateString('pt-BR') : '-'}</span>
                                                <span>Caixa: {dev.caixaDataReferencia || '-'}</span>
                                                <span>Registrado por: {dev.registradoPor?.nome || '-'}</span>
                                                <span>{new Date(dev.dataDevolucao).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                                            </div>
                                            {dev.notaDevolucaoCA && <p className="text-[10px] text-blue-600 mt-1">Nota de devolução antiga: {dev.notaDevolucaoCA}</p>}
                                            {dev.status === 'REVERTIDA' && (
                                                <p className="text-[10px] text-amber-600 mt-1">Revertida por {dev.revertidoPor?.nome || '-'} em {new Date(dev.revertidoEm).toLocaleDateString('pt-BR')}</p>
                                            )}
                                        </div>
                                    );
                                }
                                if (item._tipo === 'PEDIDO') {
                                    const pedido = item;
                                    const totalItens = pedido.itens?.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0) || 0;
                                    const freteValor = Number(pedido.valorFrete || 0);
                                    const totalPedido = totalItens + freteValor;

                                    const fmtCanal = (c) => {
                                        switch (c) {
                                            case 'VISITA': return 'Visita Presencial';
                                            case 'AMOSTRA': return 'Amostra';
                                            case 'LIGACAO': return 'Ligação';
                                            case 'WHATSAPP': return 'WhatsApp';
                                            case 'OUTROS': return 'Outros';
                                            default: return c || 'Direto / Sistema';
                                        }
                                    };

                                    return (
                                        <div key={`ped-${pedido.id}`} className="bg-white border border-blue-100 rounded-xl p-4 shadow-sm">
                                            {/* Header do Pedido */}
                                            <div className="flex items-center justify-between mb-3 border-b border-blue-50 pb-2">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className={`text-xs font-bold text-white px-2 py-0.5 rounded flex items-center gap-1 shadow-sm ${pedido.bonificacao ? 'bg-green-600' : pedido.especial ? 'bg-purple-600' : 'bg-blue-600'}`}>
                                                        <ShoppingCart className="h-3 w-3" />
                                                        {pedido.bonificacao ? 'BONIFICAÇÃO' : pedido.especial ? 'ESPECIAL' : 'PEDIDO'} {pedido.numero ? (pedido.bonificacao ? `BN#${pedido.numero}` : pedido.especial ? `ZZ#${pedido.numero}` : `#${pedido.numero}`) : ''}
                                                    </span>
                                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${pedido.statusEnvio === 'RECEBIDO' ? 'bg-green-100 text-green-700' :
                                                        pedido.statusEnvio === 'ERRO' ? 'bg-red-100 text-red-700' :
                                                            pedido.statusEnvio === 'ENVIAR' ? 'bg-blue-100 text-blue-700' :
                                                                'bg-gray-100 text-gray-600'
                                                        }`}>{pedido.statusEnvio}</span>
                                                    {/* Badge entrega */}
                                                    {pedido.statusEntrega && pedido.statusEntrega !== 'PENDENTE' && (
                                                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase flex items-center gap-0.5 ${pedido.statusEntrega === 'ENTREGUE' ? 'bg-green-50 text-green-700 border border-green-200' :
                                                            pedido.statusEntrega === 'ENTREGUE_PARCIAL' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                                                                'bg-red-50 text-red-700 border border-red-200'
                                                            }`}>
                                                            <Package className="h-2.5 w-2.5" />
                                                            {pedido.statusEntrega === 'ENTREGUE' ? 'Entregue' : pedido.statusEntrega === 'ENTREGUE_PARCIAL' ? 'Parcial' : 'Devolvido'}
                                                            {pedido.dataEntrega && ` · ${new Date(pedido.dataEntrega).toLocaleDateString('pt-BR')}`}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Meta do pedido */}
                                            <div className="grid grid-cols-2 gap-x-2 gap-y-1 mt-1 mb-3 bg-white p-2 rounded border border-gray-100">
                                                <div className="text-[10px] text-gray-500 flex items-center gap-1">
                                                    <Calendar className="h-3 w-3 text-gray-400" />
                                                    <span className="font-medium text-gray-700">Criado em:</span> {new Date(pedido.createdAt).toLocaleDateString('pt-BR')} {new Date(pedido.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                                                </div>
                                                <div className="text-[10px] text-gray-500 flex items-center gap-1">
                                                    <Clock className="h-3 w-3 text-gray-400" />
                                                    <span className="font-medium text-gray-700">Entrega:</span> {pedido.dataVenda ? new Date(pedido.dataVenda).toLocaleDateString('pt-BR') : '-'}
                                                </div>
                                                <div className="text-[10px] text-gray-500 flex items-center gap-1">
                                                    <User className="h-3 w-3 text-gray-400" />
                                                    <span className="font-medium text-gray-700">Vendedor:</span> {pedido.vendedor?.nome || 'N/D'}
                                                </div>
                                                <div className="text-[10px] text-gray-500 flex items-center gap-1">
                                                    <Phone className="h-3 w-3 text-gray-400" />
                                                    <span className="font-medium text-gray-700">Tipo de Atendimento:</span> {fmtCanal(pedido.canalOrigem)}
                                                </div>
                                                {pedido.usuarioLancamento?.nome && (
                                                    <div className="text-[10px] text-gray-500 flex items-center gap-1 col-span-2">
                                                        <User className="h-3 w-3 text-gray-400" />
                                                        <span className="font-medium text-gray-700">Digitado por:</span> {pedido.usuarioLancamento.nome}
                                                    </div>
                                                )}
                                            </div>

                                            {/* Itens do pedido */}
                                            {pedido.itens && pedido.itens.length > 0 && (
                                                <div className="mt-2 space-y-1">
                                                    {pedido.itens.map(it => {
                                                        const qtdDevolvida = pedido.itensDevolvidos?.filter(d => d.produtoId === it.produtoId)?.reduce((s, d) => s + Number(d.quantidade), 0) || 0;
                                                        const qtdEntregue = Number(it.quantidade) - qtdDevolvida;
                                                        return (
                                                            <div key={it.id} className="flex items-center justify-between text-xs text-gray-700 bg-gray-50 px-2 py-1 rounded">
                                                                <span className="flex items-center gap-1">
                                                                    <Package className="h-3 w-3 text-gray-400" />
                                                                    {it.produto?.nome || it.descricao || 'Produto'}
                                                                </span>
                                                                <span className="font-semibold text-gray-800 shrink-0 ml-2">
                                                                    {qtdDevolvida > 0
                                                                        ? <>{qtdEntregue}x <span className="text-green-600">entregue</span> · <span className="text-red-500 line-through">{Number(it.quantidade)}x</span></>
                                                                        : <>{Number(it.quantidade)}x</>
                                                                    } R$ {Number(it.valor).toFixed(2).replace('.', ',')}
                                                                </span>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            {/* Pagamentos Reais (se entregue) */}
                                            {pedido.pagamentosReais && pedido.pagamentosReais.length > 0 && (
                                                <div className="mt-3 bg-green-50 border border-green-100 rounded-lg p-2">
                                                    <p className="text-[10px] font-bold text-green-700 uppercase tracking-wide mb-1 flex items-center gap-1">
                                                        <DollarSign className="h-3 w-3" /> Pagamentos Recebidos
                                                    </p>
                                                    {pedido.pagamentosReais.map((pg, idx) => (
                                                        <div key={idx} className="flex justify-between text-xs text-green-800 font-medium">
                                                            <span>{pg.formaPagamentoNome}</span>
                                                            <span>R$ {Number(pg.valor).toFixed(2).replace('.', ',')}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}

                                            {/* Itens Devolvidos (se parcial) */}
                                            {pedido.itensDevolvidos && pedido.itensDevolvidos.length > 0 && (
                                                <div className="mt-2 bg-red-50 border border-red-100 rounded-lg p-2">
                                                    <p className="text-[10px] font-bold text-red-600 uppercase tracking-wide mb-1 flex items-center gap-1">
                                                        <Package className="h-3 w-3" /> Itens Devolvidos
                                                    </p>
                                                    {pedido.itensDevolvidos.map((d, idx) => (
                                                        <div key={idx} className="text-xs text-red-700">
                                                            {d.produto?.nome || d.produtoId} · {Number(d.quantidade)}x (R$ {Number(d.valorBaseItem).toFixed(2).replace('.', ',')}/un)
                                                        </div>
                                                    ))}
                                                </div>
                                            )}

                                            {/* Motivo da Devolução */}
                                            {pedido.motivoDevolucao && (
                                                <div className="mt-2 bg-amber-50 border border-amber-100 rounded-lg p-2">
                                                    <p className="text-[10px] font-bold text-amber-700 uppercase tracking-wide mb-0.5">Motivo da Devolução</p>
                                                    <p className="text-xs text-amber-800 italic">"{pedido.motivoDevolucao}"</p>
                                                </div>
                                            )}

                                            {/* Frete */}
                                            {freteValor > 0 && (
                                                <div className="flex items-center justify-between text-xs text-gray-700 bg-gray-50 px-2 py-1 rounded mt-1">
                                                    <span className="flex items-center gap-1 font-semibold">
                                                        <Package className="h-3 w-3 text-gray-400" /> Frete
                                                    </span>
                                                    <span className="font-semibold text-gray-800">R$ {freteValor.toFixed(2).replace('.', ',')}</span>
                                                </div>
                                            )}

                                            {/* Total e observações */}
                                            <div className="flex items-center justify-between mt-2 pt-2 border-t border-gray-100">
                                                {pedido.observacoes ? (
                                                    <p className="text-xs text-gray-500 italic flex-1 mr-3">{pedido.observacoes}</p>
                                                ) : <span />}
                                                <span className="text-sm font-bold text-blue-700 shrink-0">
                                                    Total: R$ {totalPedido.toFixed(2).replace('.', ',')}{freteValor > 0 ? ` (itens R$ ${totalItens.toFixed(2).replace('.', ',')} + frete R$ ${freteValor.toFixed(2).replace('.', ',')})` : ''}
                                                </span>
                                            </div>
                                        </div>
                                    );
                                }

                                // ATENDIMENTO (cliente direto ou via lead)
                                const a = item;
                                const isFromLead = item._tipo === 'ATENDIMENTO_LEAD';
                                return (
                                    <div key={`atend-${a.id}`} className={`bg-white border rounded-xl p-4 shadow-sm ${isFromLead ? 'border-orange-200' : 'border-gray-200'}`}>
                                        {/* Header: tipo + ação + vendedor + data */}
                                        <div className="flex items-center justify-between mb-2">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className={`text-xs font-bold px-2 py-0.5 rounded uppercase ${isFromLead ? 'bg-orange-50 text-orange-700' : 'bg-blue-50 text-blue-700'}`}>
                                                    {a.tipo || 'ATENDIMENTO'}
                                                </span>
                                                {isFromLead && (
                                                    <span className="text-[10px] font-medium text-orange-600 bg-orange-50 px-1.5 py-0.5 rounded border border-orange-200">
                                                        Lead: {a._leadNome}
                                                    </span>
                                                )}
                                                {a.acaoLabel && (
                                                    <span
                                                        className="text-xs font-bold px-2 py-0.5 rounded"
                                                        style={a.alertaVisualCor
                                                            ? { backgroundColor: a.alertaVisualCor + '20', color: a.alertaVisualCor, border: `1px solid ${a.alertaVisualCor}40` }
                                                            : { backgroundColor: '#f3f4f6', color: '#374151' }
                                                        }
                                                    >
                                                        {a.acaoLabel}
                                                    </span>
                                                )}
                                                {a.vendedor?.nome && (
                                                    <span className="text-xs text-gray-500 flex items-center gap-1 bg-gray-50 px-2 py-0.5 rounded border border-gray-100">
                                                        <User className="h-3 w-3" />
                                                        {a.vendedor.nome}
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-xs text-gray-400 flex items-center gap-1 shrink-0">
                                                <Clock className="h-3 w-3" />
                                                {new Date(a.criadoEm).toLocaleDateString('pt-BR')} {new Date(a.criadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                                            </span>
                                        </div>

                                        {/* Etapa (para atendimentos de lead) */}
                                        {a.etapaNova && (
                                            <div className="flex items-center gap-1 mb-1">
                                                <span className="text-[10px] text-gray-400">{a.etapaAnterior || '—'}</span>
                                                <span className="text-[10px] text-gray-400">→</span>
                                                <span className="text-[10px] font-bold text-green-700 bg-green-50 px-1.5 py-0.5 rounded">{a.etapaNova}</span>
                                            </div>
                                        )}

                                        {/* Observação */}
                                        {a.observacao
                                            ? <p className="text-sm text-gray-700 mt-1">{a.observacao}</p>
                                            : <p className="text-xs text-gray-300 italic mt-1">Sem observação registrada</p>
                                        }

                                        {/* Meta: data retorno, assunto, transferência, amostra */}
                                        {(a.dataRetorno || a.assuntoRetorno || a.transferidoPara?.nome || a.amostra || a.proximaVisita) && (
                                            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                                                {a.dataRetorno && (
                                                    <span className="text-[11px] text-purple-700 bg-purple-50 px-2 py-0.5 rounded border border-purple-100 flex items-center gap-1">
                                                        <Calendar className="h-3 w-3" />
                                                        Retorno: {new Date(a.dataRetorno).toLocaleDateString('pt-BR')}
                                                    </span>
                                                )}
                                                {a.assuntoRetorno && (
                                                    <span className="text-[11px] text-gray-600 bg-gray-50 px-2 py-0.5 rounded border border-gray-200 italic">
                                                        {a.assuntoRetorno}
                                                    </span>
                                                )}
                                                {a.transferidoPara?.nome && (
                                                    <span className="text-[11px] text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 flex items-center gap-1">
                                                        <User className="h-3 w-3" />
                                                        Transferido para: {a.transferidoPara.nome}
                                                    </span>
                                                )}
                                                {a.amostra && (
                                                    <span className="text-[11px] text-orange-700 bg-orange-50 px-2 py-0.5 rounded border border-orange-200 flex items-center gap-1">
                                                        <Package className="h-3 w-3" />
                                                        Amostra AM#{a.amostra.numero} · {a.amostra.status}
                                                    </span>
                                                )}
                                                {a.proximaVisita && (
                                                    <span className="text-[11px] text-blue-600 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 flex items-center gap-1">
                                                        <Calendar className="h-3 w-3" />
                                                        Próx. visita: {new Date(a.proximaVisita).toLocaleDateString('pt-BR')}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })
                        )}
                    </div>
                );
            })()}

            {abaAtiva === 'lead' && leadsCliente.length > 0 && (
                <div className="space-y-6 pb-8">
                    {leadsCliente.map(lead => (
                        <div key={lead.id} className="bg-white rounded-lg border border-orange-200 overflow-hidden">
                            {/* Dados do Lead */}
                            <div className="p-4 bg-orange-50 border-b border-orange-200">
                                <div className="flex gap-4">
                                    {lead.fotoFachada ? (
                                        <img
                                            src={`${API_URL}${lead.fotoFachada}`}
                                            alt="Fachada"
                                            className="h-20 w-20 rounded-lg object-cover border border-orange-200 flex-shrink-0"
                                        />
                                    ) : (
                                        <div className="h-20 w-20 rounded-lg bg-orange-100 flex items-center justify-center flex-shrink-0">
                                            <Image className="h-6 w-6 text-orange-300" />
                                        </div>
                                    )}
                                    <div className="flex-1">
                                        <h3 className="font-bold text-gray-900">{lead.nomeEstabelecimento}</h3>
                                        <p className="text-xs text-gray-400 font-mono">#{lead.numero}</p>
                                        <div className="flex flex-wrap gap-2 mt-1.5 text-xs text-gray-600">
                                            {lead.contato && <span className="flex items-center gap-1"><User className="h-3 w-3" /> {lead.contato}</span>}
                                            {lead.whatsapp && <span className="flex items-center gap-1"><Phone className="h-3 w-3" /> {lead.whatsapp}</span>}
                                            {lead.diasVisita && <span className="flex items-center gap-1"><Calendar className="h-3 w-3" /> {lead.diasVisita}</span>}
                                        </div>
                                        <div className="flex gap-2 mt-1.5">
                                            <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${lead.etapa === 'CONVERTIDO' ? 'bg-emerald-100 text-emerald-700' : 'bg-orange-100 text-orange-700'}`}>
                                                {lead.etapa}
                                            </span>
                                            <span className="text-[10px] text-gray-400">Criado em {new Date(lead.createdAt).toLocaleDateString('pt-BR')}</span>
                                        </div>
                                        {lead.observacoes && <p className="text-xs text-gray-500 mt-1.5 italic">{lead.observacoes}</p>}
                                    </div>
                                </div>
                            </div>

                            {/* Histórico de atendimentos do Lead */}
                            <div className="p-4">
                                <h4 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-1.5">
                                    <ClipboardList className="h-4 w-4 text-orange-500" />
                                    Histórico do Lead ({lead.atendimentos?.length || 0})
                                </h4>
                                {(!lead.atendimentos || lead.atendimentos.length === 0) ? (
                                    <p className="text-xs text-gray-400 text-center py-4">Nenhum atendimento registrado para este lead.</p>
                                ) : (
                                    <div className="space-y-2">
                                        {lead.atendimentos
                                            .slice()
                                            .sort((a, b) => new Date(b.criadoEm) - new Date(a.criadoEm))
                                            .map(atend => (
                                            <div key={atend.id} className="border border-gray-100 rounded-lg p-3 bg-gray-50">
                                                <div className="flex items-center justify-between mb-1">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="px-2 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-bold">{atend.tipo}</span>
                                                        {atend.acaoLabel && (
                                                            <span
                                                                className="px-2 py-0.5 rounded text-[10px] font-bold"
                                                                style={atend.alertaVisualCor
                                                                    ? { backgroundColor: atend.alertaVisualCor + '20', color: atend.alertaVisualCor }
                                                                    : { backgroundColor: '#f3f4f6', color: '#374151' }
                                                                }
                                                            >
                                                                {atend.acaoLabel}
                                                            </span>
                                                        )}
                                                        {atend.etapaNova && (
                                                            <span className="text-[10px] text-gray-500">
                                                                {atend.etapaAnterior} → {atend.etapaNova}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="text-[10px] text-gray-400 shrink-0">{new Date(atend.criadoEm).toLocaleDateString('pt-BR')} {new Date(atend.criadoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                                                </div>
                                                {atend.observacao && <p className="text-xs text-gray-600">{atend.observacao}</p>}
                                                {(atend.dataRetorno || atend.assuntoRetorno || atend.transferidoPara || atend.amostra || atend.proximaVisita) && (
                                                    <div className="mt-1.5 flex flex-wrap gap-1">
                                                        {atend.dataRetorno && (
                                                            <span className="text-[10px] text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded border border-purple-100">
                                                                Retorno: {new Date(atend.dataRetorno).toLocaleDateString('pt-BR')}
                                                            </span>
                                                        )}
                                                        {atend.assuntoRetorno && (
                                                            <span className="text-[10px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded italic">{atend.assuntoRetorno}</span>
                                                        )}
                                                        {atend.transferidoPara?.nome && (
                                                            <span className="text-[10px] text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-100">
                                                                Transferido: {atend.transferidoPara.nome}
                                                            </span>
                                                        )}
                                                        {atend.amostra && (
                                                            <span className="text-[10px] text-orange-700 bg-orange-50 px-1.5 py-0.5 rounded border border-orange-200">
                                                                AM#{atend.amostra.numero} · {atend.amostra.status}
                                                            </span>
                                                        )}
                                                        {atend.proximaVisita && (
                                                            <span className="text-[10px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-100">
                                                                Próx. visita: {new Date(atend.proximaVisita).toLocaleDateString('pt-BR')}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                                {atend.vendedor && <p className="text-[10px] text-gray-400 mt-1">Por: {atend.vendedor.nome}</p>}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* ============================= ABA: OPERACIONAL ============================= */}
            {abaAtiva === 'operacional' && (
              <div className="pb-20 space-y-4">

                {/* ─── CARD: VENDEDOR E INDICAÇÃO ─── */}
                <SectionCard icon={User} title="Vendedor e Indicação">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Vendedor Responsável</label>
                            <SelectBusca
                                className="w-full"
                                value={formData.idVendedor}
                                onChange={(e) => setFormData({ ...formData, idVendedor: e.target.value })}
                            >
                                <option value="">Selecione um vendedor...</option>
                                {vendedores.filter(v => v.ativo !== false || v.id === formData.idVendedor).map(v => (
                                    <option key={v.id} value={v.id}>{v.nome}{v.ativo === false ? ' (INATIVO)' : ''}</option>
                                ))}
                            </SelectBusca>
                        </div>
                        <div className="relative">
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Indicação (quem indicou)</label>
                            {formData.indicacaoId && indicacaoNome ? (
                                <div className="flex items-center gap-2 p-2.5 bg-green-50 border border-green-200 rounded-lg">
                                    <UserPlus className="h-4 w-4 text-green-600 shrink-0" />
                                    <span className="text-sm font-medium text-green-800 flex-1">{indicacaoNome}</span>
                                    <button type="button" onClick={handleLimparIndicacao} className="p-1 text-gray-400 hover:text-red-500">
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                            ) : (
                                <div className="relative">
                                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                                    <input
                                        type="text"
                                        value={indicacaoSearch}
                                        onChange={(e) => handleBuscarIndicacao(e.target.value)}
                                        onFocus={() => indicacaoResultados.length > 0 && setShowIndicacaoDropdown(true)}
                                        onBlur={() => setTimeout(() => setShowIndicacaoDropdown(false), 200)}
                                        className="block w-full border border-gray-200 rounded-lg pl-9 p-2.5 bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                                        placeholder="Buscar cliente que indicou..."
                                    />
                                </div>
                            )}
                            {showIndicacaoDropdown && indicacaoResultados.length > 0 && (
                                <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                                    {indicacaoResultados.map(cli => (
                                        <button key={cli.UUID} type="button" onMouseDown={() => handleSelecionarIndicacao(cli)}
                                            className="w-full text-left px-4 py-2 hover:bg-blue-50 border-b border-gray-100 last:border-0">
                                            <p className="text-sm font-medium text-gray-900">{cli.NomeFantasia || cli.Nome}</p>
                                            <p className="text-xs text-gray-500">{cli.Nome}{cli.End_Cidade ? ` · ${cli.End_Cidade}` : ''}</p>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </SectionCard>

                {/* ─── CARD: LOGÍSTICA ─── */}
                <SectionCard icon={Truck} title="Logística">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                        <DayPicker label="Dia de Visita/Venda" selected={formData.Dia_de_venda} onChange={(val) => setFormData({ ...formData, Dia_de_venda: val })} />
                        <DayPicker label="Dia de Entrega" selected={formData.Dia_de_entrega} onChange={(val) => setFormData({ ...formData, Dia_de_entrega: val })} />
                    </div>
                    <div className="mt-4">
                        <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide"><MapPin className="h-3.5 w-3.5 inline mr-1" />Localização GPS</label>
                        <div className="flex items-center gap-2">
                            <input type="text" readOnly
                                className="block w-full border border-gray-200 rounded-lg p-2.5 bg-gray-50 text-gray-700 font-mono text-sm"
                                placeholder="Sem ponto definido"
                                value={formData.Ponto_GPS}
                            />
                            <button type="button" onClick={() => setShowMapaGps(true)}
                                className="px-4 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm whitespace-nowrap flex items-center gap-1.5">
                                <MapPin className="h-4 w-4" /> Mapa
                            </button>
                        </div>
                        {/* Mesma classificação de `avaliarGps` usada na aba Qualidade dos Dados —
                            só a CONDIÇÃO vem de lá (`chave`); a redação deste balão compacto é
                            fixa de propósito (mais curta que o `desc` do card grande). */}
                        {situacaoGpsAtual.chave === 'CONFIRMADO' && (
                            <p className="mt-1.5 text-xs font-semibold text-green-700">📍✅ Ponto confirmado pelas entregas reais</p>
                        )}
                        {situacaoGpsAtual.chave === 'SUSPEITO' && (
                            <p className="mt-1.5 text-xs font-semibold text-amber-700">📍⚠️ Ponto suspeito — as entregas estão acontecendo em outro lugar (abra o mapa para corrigir)</p>
                        )}

                        {/* Quem atualizou o ponto GPS e quando (docs/preview-gps-quem-atualizou.html) */}
                        {(() => {
                            const info = detalheAtualizacao(ultimaMudancaGps);
                            if (!info && !formData.Ponto_GPS) return null;
                            return (
                                <div className="mt-2 bg-mint/30 border border-mint rounded-lg px-3 py-2 text-xs leading-snug">
                                    {info ? (
                                        <>
                                            <p className="text-gray-700 flex items-start gap-1.5">
                                                <CheckCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-primaryDark" />
                                                <span>
                                                    Atualizado por <b className="text-primaryDark">{info.nome}</b>
                                                    {info.cargo && (
                                                        <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-mint text-primaryDark align-middle">{info.cargo}</span>
                                                    )}
                                                </span>
                                            </p>
                                            <p className="text-gray-500 mt-0.5 pl-5">{info.linha}</p>
                                        </>
                                    ) : (
                                        <p className="text-gray-500">Ponto do cadastro original · sem alterações registradas</p>
                                    )}
                                </div>
                            );
                        })()}

                        {/* Histórico do endereço (compacto) — mesma fonte da aba Qualidade; "ver todas" leva para lá. */}
                        <HistoricoEndereco
                            clienteUuid={uuid}
                            compacto
                            recarregarKey={historicoKey}
                            onVerTodas={() => setAbaAtiva('qualidade')}
                        />

                        {/* Cliente balcão: ou GPS, ou balcão (com permissão) */}
                        <div className="mt-3 flex items-start gap-2">
                            <input
                                type="checkbox"
                                id="chkBalcao"
                                checked={!!gpsInfo?.balcao}
                                disabled={!podeLiberarBalcao || salvandoBalcao}
                                onChange={async (e) => {
                                    const ativo = e.target.checked;
                                    setSalvandoBalcao(true);
                                    try {
                                        await gpsClientesService.setBalcao(uuid, ativo);
                                        setGpsInfo(g => ({ ...(g || {}), balcao: ativo }));
                                        toast.success(ativo ? 'Cliente marcado como balcão.' : 'Cliente deixou de ser balcão.');
                                    } catch (err) {
                                        toast.error(err.response?.data?.error || 'Erro ao mudar o balcão.');
                                    } finally { setSalvandoBalcao(false); }
                                }}
                                className="h-4 w-4 mt-0.5 rounded text-primary focus:ring-primary"
                            />
                            <label htmlFor="chkBalcao" className={`text-sm ${podeLiberarBalcao ? 'text-gray-700' : 'text-gray-400'}`}>
                                🏪 <b>Cliente Balcão</b> — compra e retira na empresa (vende sem exigir ponto GPS)
                                {!podeLiberarBalcao && <span className="block text-[11px]">Só quem tem a permissão "Liberar Cliente Balcão" pode marcar.</span>}
                                {situacaoGpsAtual.balcaoPorNome && <span className="block text-[11px] text-gray-500">Marcado por {situacaoGpsAtual.balcaoPorNome}</span>}
                            </label>
                        </div>
                    </div>
                </SectionCard>

                <ModalCidadeReceita pendente={cidadeReceita}
                    onEscolher={(nome) => { setFormData(f => ({ ...f, End_Cidade: nome })); setCidadeInvalida(false); setCidadeReceita(null); }}
                    onCancelar={() => setCidadeReceita(null)} />

                <ModalPontoGps
                    aberto={showMapaGps}
                    onFechar={() => setShowMapaGps(false)}
                    clienteUuid={uuid}
                    clienteNome={formData.NomeFantasia || formData.Nome || ''}
                    pontoAtual={formData.Ponto_GPS || null}
                    sugestao={gpsInfo?.sugestao || null}
                    origem="CADASTRO"
                    onSalvo={(ponto, r) => {
                        if (r?.pendente) {
                            toast('Mudança registrada — espera aprovação da logística (o ponto antigo segue valendo).', { icon: '🕓' });
                        } else if (ponto) {
                            setFormData(f => ({ ...f, Ponto_GPS: ponto }));
                            if (!r?.offline) toast.success('Ponto GPS salvo!');
                        }
                        // Selo, caixa "quem atualizou" e histórico ficariam presos no estado
                        // anterior sem isso — mesmo motivo do card de entrega na Rota.
                        atualizarQualidadeGps();
                    }}
                />

                {/* ─── CARD: CANAIS E PAGAMENTO ─── */}
                <SectionCard icon={CreditCard} title="Canais e Pagamento">
                    <div className="mb-5">
                        <label className="block text-xs font-medium text-gray-500 mb-3 uppercase tracking-wide">Canais de Atendimento Preferenciais</label>
                        <div className="flex flex-wrap gap-3">
                            {[
                                { nome: 'Presencial', icon: User },
                                { nome: 'Whatsapp', icon: MessageCircle },
                                { nome: 'Telefone', icon: Phone },
                            ].map(({ nome, icon: Icon }) => {
                                const isSelected = (formData.Formas_Atendimento || []).includes(nome);
                                return (
                                    <button key={nome} type="button"
                                        onClick={() => {
                                            const atuais = formData.Formas_Atendimento || [];
                                            setFormData({ ...formData, Formas_Atendimento: isSelected ? atuais.filter(c => c !== nome) : [...atuais, nome] });
                                        }}
                                        className={`flex flex-col items-center justify-center gap-1.5 w-28 sm:w-32 py-3.5 rounded-xl border-2 text-sm font-medium transition-all ${
                                            isSelected ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-white text-gray-500 border-gray-200 hover:border-blue-300 hover:text-blue-600'
                                        }`}
                                    >
                                        <Icon className="h-5 w-5" />
                                        {nome}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Condição de Pagamento Padrão</label>
                            <SelectBusca
                                className="w-full"
                                value={formData.Condicao_de_pagamento}
                                onChange={(e) => setFormData({ ...formData, Condicao_de_pagamento: e.target.value })}
                            >
                                <option value="">Selecione uma condição padrão...</option>
                                {condicoesPagamento.map(c => (
                                    <option key={c.id} value={c.id}>{c.nomeCondicao}</option>
                                ))}
                            </SelectBusca>
                            {formData.Condicao_de_pagamento && (() => {
                                const sel = condicoesPagamento.find(c => c.idCondicao === formData.Condicao_de_pagamento);
                                if (!sel) return null;
                                return (
                                    <div className="mt-2 p-2.5 bg-blue-50 rounded-lg border border-blue-100 text-xs grid grid-cols-3 gap-2">
                                        <div><span className="block text-gray-500">Parcelas</span><span className="font-semibold text-gray-900">{sel.qtdParcelas}x</span></div>
                                        <div><span className="block text-gray-500">Dias</span><span className="font-semibold text-gray-900">{sel.parcelasDias}d</span></div>
                                        <div><span className="block text-gray-500">Acréscimo</span><span className={`font-semibold ${Number(sel.acrescimoPreco) > 0 ? 'text-red-600' : 'text-green-600'}`}>{Number(sel.acrescimoPreco) > 0 ? `+${sel.acrescimoPreco}%` : '0%'}</span></div>
                                    </div>
                                );
                            })()}
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Condições Permitidas (Flex/App)</label>
                            <div>
                                <MultiSelect
                                    options={condicoesPagamento.map(c => c.nomeCondicao)}
                                    selected={formData.condicoes_pagamento_permitidas.map(id => {
                                        const c = condicoesPagamento.find(cond => cond.idCondicao === id);
                                        return c ? c.nomeCondicao : id;
                                    }).filter(Boolean)}
                                    onChange={(selectedNames) => {
                                        const ids = selectedNames.map(name => {
                                            const c = condicoesPagamento.find(cond => cond.nomeCondicao === name);
                                            return c ? c.idCondicao : null;
                                        }).filter(Boolean);
                                        setFormData({ ...formData, condicoes_pagamento_permitidas: ids });
                                    }}
                                    placeholder="Selecione as condições..."
                                />
                            </div>
                            <p className="text-xs text-gray-400 mt-1">Condições visíveis no App de Vendas.</p>
                        </div>
                    </div>
                </SectionCard>

                {/* ─── CARD: INTELIGÊNCIA COMERCIAL ─── */}
                <SectionCard icon={Sparkles} title="Inteligência Comercial">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Categoria (Segmento)</label>
                            <SelectBusca
                                className="w-full"
                                value={formData.categoriaClienteId}
                                onChange={(e) => setFormData({ ...formData, categoriaClienteId: e.target.value })}
                            >
                                <option value="">Selecione a categoria...</option>
                                {categoriasCliente.map(c => (
                                    <option key={c.id} value={c.id}>{c.nome} (Ciclo: {c.cicloPadraoDias} dias)</option>
                                ))}
                            </SelectBusca>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Sobrescrever Ciclo (Dias)</label>
                            <CampoNumero
                                className="block w-full border border-gray-200 rounded-lg p-2.5 bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                                placeholder="Ex: 5"
                                value={formData.cicloCompraPersonalizadoDias}
                                onChange={(e) => setFormData({ ...formData, cicloCompraPersonalizadoDias: e.target.value ? parseInt(e.target.value) : '' })}
                            />
                            <p className="text-xs text-gray-400 mt-1">Deixe em branco para usar o da categoria.</p>
                        </div>
                    </div>
                    <div className="mt-4">
                        <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Aviso Comercial Fixado</label>
                        <textarea
                            className="block w-full border border-gray-200 rounded-lg p-2.5 bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm resize-none"
                            rows="2"
                            placeholder="Alerta importante sobre venda/negociação para este cliente..."
                            value={formData.observacaoComercialFixa}
                            onChange={(e) => setFormData({ ...formData, observacaoComercialFixa: e.target.value })}
                        />
                    </div>
                    <div className="mt-4 space-y-3 pt-4 border-t border-gray-100">
                        <div className="flex items-center justify-between">
                            <span className="text-sm text-gray-700">Insights Ativos (sugerir produtos na venda)</span>
                            <Toggle checked={formData.insightAtivo} onChange={(v) => setFormData({ ...formData, insightAtivo: v })} />
                        </div>
                        <div className="flex items-center justify-between">
                            <span className="text-sm text-gray-700">Recebe aviso de pedido via WhatsApp</span>
                            <Toggle checked={formData.recebeAvisoPedido} onChange={(v) => setFormData({ ...formData, recebeAvisoPedido: v })} />
                        </div>
                    </div>
                </SectionCard>

                {/* ─── CARD: CONTATO / FISCAL ─── */}
                <SectionCard icon={Mail} title="Contato / Fiscal">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">E-mail</label>
                            <input type="email"
                                className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                placeholder="cliente@email.com"
                                value={formData.Email}
                                onChange={(e) => setFormData({ ...formData, Email: e.target.value })}
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Celular</label>
                            <input type="tel" inputMode="numeric" maxLength={11}
                                className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                placeholder="47999126739"
                                value={formData.Telefone_Celular}
                                onChange={(e) => setFormData({ ...formData, Telefone_Celular: e.target.value.replace(/\D/g, '') })}
                            />
                            <p className="text-xs text-gray-500 mt-1">Com DDD, só números.</p>
                            {/* Situação do WhatsApp deste número — mesma classificação de
                                `avaliarWhatsapp` usada na aba Qualidade dos Dados (única fonte de
                                verdade; não reavaliar whatsappStatus.selo/verificacaoStatus aqui). */}
                            {(situacaoWhatsappAtual.chave === 'EM_USO' || situacaoWhatsappAtual.chave === 'COM_PROBLEMA' || situacaoWhatsappAtual.chave === 'TEM_CONTA') && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                    {situacaoWhatsappAtual.chave === 'EM_USO' && (
                                        <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">
                                            WhatsApp em uso
                                        </span>
                                    )}
                                    {situacaoWhatsappAtual.chave === 'COM_PROBLEMA' && (
                                        <span className="px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-700">
                                            Número com problema
                                        </span>
                                    )}
                                    {situacaoWhatsappAtual.chave === 'TEM_CONTA' && (
                                        // NÃO escrever "Número verificado": este campo só diz que o
                                        // WhatsApp respondeu que EXISTE conta naquele número — nunca que
                                        // o número é DO CLIENTE. Aqui é o pior lugar para prometer a
                                        // mais: é a ficha que o vendedor abre COM O CLIENTE NA FRENTE,
                                        // e "verificado" faz ele deixar de conferir o número.
                                        // Redação idêntica à de PendenciasWhatsapp.jsx/QualidadeWhatsapp.jsx
                                        // de propósito — foi por as telas divergirem que isto escapou da 1ª limpeza.
                                        <span className="text-xs text-gray-500"
                                            title="O WhatsApp respondeu que existe uma conta neste número. NÃO quer dizer que o número seja do cliente — isso continua sendo conferido com ele.">
                                            Tem conta de WhatsApp
                                        </span>
                                    )}
                                </div>
                            )}
                            {situacaoWhatsappAtual.chave === 'COM_PROBLEMA' && situacaoWhatsappAtual.seloMotivo && (
                                <p className="text-xs text-red-600 mt-1 leading-snug">{situacaoWhatsappAtual.seloMotivo}</p>
                            )}
                            {situacaoWhatsappAtual.chave === 'DISPENSADO' && (
                                <p className="text-xs text-amber-700 mt-1 leading-snug">
                                    Dispensado do WhatsApp: {rotuloMotivo(situacaoWhatsappAtual.dispensaMotivo)}
                                    {situacaoWhatsappAtual.dispensaPorNome ? ` · por ${situacaoWhatsappAtual.dispensaPorNome}` : ''}
                                    {fmtDataBr(situacaoWhatsappAtual.dispensaEm) ? ` · em ${fmtDataBr(situacaoWhatsappAtual.dispensaEm)}` : ''}
                                    {/* dispensaValidaAte vem do backend; dispensa antiga sem o campo cai
                                        no cálculo pela config, e sem nenhum dos dois o prazo é omitido */}
                                    {fmtDataBr(calcularValidaAte(situacaoWhatsappAtual.dispensaValidaAte, situacaoWhatsappAtual.dispensaEm, diasValidadeDispensa))
                                        ? <b> · dispensado até {fmtDataBr(calcularValidaAte(situacaoWhatsappAtual.dispensaValidaAte, situacaoWhatsappAtual.dispensaEm, diasValidadeDispensa))}</b>
                                        : ''}
                                </p>
                            )}
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Inscrição Estadual</label>
                            <input id="campo-ie-cliente" type="text" inputMode="numeric" maxLength={14}
                                className={`block w-full border rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent ${erroIe ? 'border-red-500' : 'border-gray-200'}`}
                                placeholder={(formData.End_Estado || '').toUpperCase() === 'SC' ? '9 dígitos (SC)' : 'Só números'}
                                value={formData.Inscricao_Estadual}
                                onChange={(e) => { setFormData({ ...formData, Inscricao_Estadual: e.target.value.replace(/\D/g, '') }); setErroIe(''); }}
                            />
                            {erroIe && <p className="mt-1 text-xs font-medium text-red-600" role="alert">{erroIe}</p>}
                            <button type="button" onClick={abrirSintegra}
                                className="mt-1 inline-flex items-center text-xs text-blue-500 hover:text-blue-700 font-medium">
                                <ExternalLink className="h-3 w-3 mr-1" /> Consultar Sintegra SC
                            </button>
                        </div>
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Indicador de IE</label>
                            <SelectBusca
                                className="w-full"
                                value={indicadorIeParaExibir(formData.Indicador_Inscricao_Estadual)}
                                onChange={(e) => { setFormData({ ...formData, Indicador_Inscricao_Estadual: e.target.value }); setErroIe(''); }}
                            >
                                <option value="">— Selecionar —</option>
                                {opcoesIndicadorIe(formData.Documento, formData.Indicador_Inscricao_Estadual).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </SelectBusca>
                        </div>
                        {clienteEhPJ(cliente) && (
                            <div className="sm:col-span-2 lg:col-span-3">
                                <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Regime tributário</label>
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                    <SeloRegime regimeFiscal={cliente.regimeFiscal} />
                                    {fmtDataBr(cliente.regimeFiscal?.consultadoEm) && (
                                        <span className="text-xs text-gray-500">consultado em {fmtDataBr(cliente.regimeFiscal.consultadoEm)}</span>
                                    )}
                                    {cliente.regimeFiscal?.regime === 'NORMAL' && fmtDataPuraBr(cliente.regimeFiscal?.dataExclusaoSimples) && (
                                        <span className="text-xs text-gray-500">saiu do Simples em {fmtDataPuraBr(cliente.regimeFiscal.dataExclusaoSimples)}</span>
                                    )}
                                    {podeAtualizarRegime && (
                                        <button type="button" onClick={atualizarRegime} disabled={atualizandoRegime}
                                            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm disabled:opacity-60">
                                            <RefreshCw className={`h-4 w-4 ${atualizandoRegime ? 'animate-spin' : ''}`} />
                                            {atualizandoRegime ? 'Consultando...' : 'Atualizar regime'}
                                        </button>
                                    )}
                                </div>
                                {cliente.regimeFiscal?.erro && (
                                    <p className="text-xs text-amber-700 mt-1">A última consulta falhou; mostrando o regime anterior.</p>
                                )}
                            </div>
                        )}
                    </div>
                    {/* Telefone fixo + WhatsApps vinculados */}
                    <div className="mt-4 pt-4 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">Telefone Fixo</label>
                            <input type="tel" inputMode="numeric" maxLength={10}
                                className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                placeholder="4733334444"
                                value={formData.Telefone}
                                onChange={(e) => setFormData({ ...formData, Telefone: e.target.value.replace(/\D/g, '') })}
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">WhatsApps do cliente</label>
                            <CampoWhatsapps
                                numeros={formData.Whatsapps}
                                onChange={(nums) => setFormData({ ...formData, Whatsapps: nums })}
                                inputClassName="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                            />
                        </div>
                    </div>
                </SectionCard>

                <ContatosCliente clienteId={uuid} podeEditar={!!podeEditarCadastroCA} />

                <TelefonesPreferenciaCliente clienteId={uuid} podeEditar={!!podeEditarCadastroCA} />

                {/* ─── CARD: OBSERVAÇÕES ─── */}
                <SectionCard icon={FileText} title="Observações Gerais">
                    <textarea
                        className="block w-full border border-gray-200 rounded-lg p-2.5 bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm resize-none"
                        rows="4"
                        placeholder="Observações sobre o cliente..."
                        value={formData.Observacoes_Gerais}
                        onChange={(e) => setFormData({ ...formData, Observacoes_Gerais: e.target.value })}
                    />
                </SectionCard>

                {/* ─── CARD: INFORMAÇÕES DO CADASTRO (editável 100% pelo app) ─── */}
                <SectionCard icon={Building} title="Informações do Cadastro"
                    badge={podeEditarCadastroCA && normalizarDoc(formData.Documento).length === 14 ? (
                        <button type="button" onClick={handleAtualizarPeloCnpj} disabled={consultandoCnpj}
                            className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-700 font-medium disabled:opacity-50">
                            <RefreshCw className={`h-3 w-3 ${consultandoCnpj ? 'animate-spin' : ''}`} />
                            {consultandoCnpj ? 'Consultando...' : 'Atualizar pela Receita/SEFAZ'}
                        </button>
                    ) : null}
                >
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-5 text-sm">
                        {/* Identificação — editável */}
                        {podeEditarCadastroCA ? (
                            <>
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">{rotulosNome(formData.Documento).nome}</label>
                                    <input type="text" id="campo-nome-cliente"
                                        className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        value={formData.Nome}
                                        onChange={(e) => setFormData({ ...formData, Nome: e.target.value })}
                                    />
                                </div>
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">{rotulosNome(formData.Documento).fantasia}</label>
                                    <input type="text" id="campo-fantasia-cliente"
                                        className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        value={formData.NomeFantasia}
                                        onChange={(e) => setFormData({ ...formData, NomeFantasia: e.target.value })}
                                    />
                                </div>
                                <div className="col-span-2">
                                    <label className="block text-xs font-medium text-gray-500 mb-1.5 uppercase tracking-wide">CNPJ / CPF</label>
                                    <input type="text"
                                        className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 font-mono focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        value={mascaraDoc(formData.Documento)}
                                        onChange={(e) => setFormData({ ...formData, Documento: normalizarDoc(e.target.value) })}
                                    />
                                </div>
                                <div className="col-span-2 flex items-center justify-between gap-3 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5">
                                    <div>
                                        <span className="block text-sm text-gray-700 font-medium">É cliente</span>
                                        <span className="block text-xs text-gray-400">Aparece nas telas de venda, rota e dashboards e pode receber pedidos</span>
                                    </div>
                                    <Toggle checked={formData.ehCliente} onChange={(v) => setFormData({ ...formData, ehCliente: v })} />
                                </div>
                                <div className="col-span-2 flex items-center justify-between gap-3 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2.5">
                                    <div>
                                        <span className="block text-sm text-gray-700 font-medium">Também é fornecedor</span>
                                        <span className="block text-xs text-gray-400">Aparece no Contas a Pagar e nas Notas de Entrada</span>
                                    </div>
                                    <Toggle checked={formData.tambemFornecedor} onChange={(v) => setFormData({ ...formData, tambemFornecedor: v })} />
                                </div>
                                {!formData.ehCliente && (
                                    <div className={`col-span-2 text-xs rounded-lg px-3 py-2 border ${formData.tambemFornecedor ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-red-50 border-red-200 text-red-700'}`}>
                                        {formData.tambemFornecedor
                                            ? 'Ao salvar, este cadastro vira SÓ FORNECEDOR: sai das listas de clientes, rotas e dashboards, mas continua no Contas a Pagar e nas Notas de Entrada. O histórico fica preservado.'
                                            : 'Ao salvar, este cadastro fica INATIVO por completo (nem cliente, nem fornecedor). O histórico fica preservado e dá para reativar depois.'}
                                    </div>
                                )}
                            </>
                        ) : null}
                        <div>
                            <span className="block text-xs text-gray-400 uppercase tracking-wide mb-1">Tipo Pessoa</span>
                            <span className="font-medium text-gray-900">{cliente.Tipo_Pessoa || '-'}</span>
                        </div>
                        <div>
                            <span className="block text-xs text-gray-400 uppercase tracking-wide mb-1">Código</span>
                            <span className="font-medium text-gray-900">{cliente.Codigo || '-'}</span>
                        </div>
                        <div className="col-span-2">
                            <span className="block text-xs text-gray-400 uppercase tracking-wide mb-1">Perfis</span>
                            <div className="flex flex-wrap gap-1.5">
                                {(() => {
                                    let perfis = [];
                                    try { perfis = JSON.parse(cliente.Perfis || '[]'); } catch { perfis = cliente.Perfis ? [cliente.Perfis] : []; }
                                    if (!Array.isArray(perfis) || perfis.length === 0) return <span className="text-gray-500">-</span>;
                                    return perfis.map((p, i) => <span key={i} className="px-2.5 py-0.5 bg-blue-50 text-blue-700 text-xs font-medium rounded-full border border-blue-100">{typeof p === 'object' ? (p.perfil || JSON.stringify(p)) : p}</span>);
                                })()}
                            </div>
                        </div>

                        {/* Endereço — full width */}
                        <div className="col-span-2 sm:col-span-3 lg:col-span-4 pt-4 border-t border-gray-100">
                            <span className="block text-xs text-gray-400 uppercase tracking-wide mb-1.5 flex items-center gap-1"><MapPin className="h-3 w-3" /> Endereço <span className="normal-case font-normal">(obrigatório p/ emitir NF-e)</span></span>
                            {podeEditarCadastroCA ? (
                                <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                                    <div className="col-span-2 md:col-span-4">
                                        <label className="block text-xs text-gray-400 mb-0.5">Logradouro</label>
                                        <input type="text" className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            value={formData.End_Logradouro} onChange={(e) => setFormData({ ...formData, End_Logradouro: e.target.value })} />
                                    </div>
                                    <div className="col-span-2 md:col-span-2">
                                        <label className="block text-xs text-gray-400 mb-0.5">Número</label>
                                        <input type="text" className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            value={formData.End_Numero} onChange={(e) => setFormData({ ...formData, End_Numero: e.target.value })} />
                                    </div>
                                    <div className="col-span-2 md:col-span-3">
                                        <label className="block text-xs text-gray-400 mb-0.5">Complemento</label>
                                        <input type="text" className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            value={formData.End_Complemento} onChange={(e) => setFormData({ ...formData, End_Complemento: e.target.value })} />
                                    </div>
                                    <div className="col-span-2 md:col-span-3">
                                        <label className="block text-xs text-gray-400 mb-0.5">Bairro</label>
                                        <input type="text" className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            value={formData.End_Bairro} onChange={(e) => setFormData({ ...formData, End_Bairro: e.target.value })} />
                                    </div>
                                    <div className="col-span-2 md:col-span-3">
                                        <label className="block text-xs text-gray-400 mb-0.5">Cidade</label>
                                        <CampoCidade value={formData.End_Cidade} onChange={(v) => { setFormData({ ...formData, End_Cidade: v }); setCidadeInvalida(false); }}
                                            invalido={cidadeInvalida} ufSugerida={formData.End_Estado || 'SC'} abrirCadastroCom={abrirCadastroCidade} />
                                    </div>
                                    <div className="col-span-1">
                                        <label className="block text-xs text-gray-400 mb-0.5">UF</label>
                                        <SelectBusca className="w-full" value={formData.End_Estado} onChange={(e) => setFormData({ ...formData, End_Estado: e.target.value })}>
                                            <option value="">—</option>
                                            {['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'].map(uf => <option key={uf} value={uf}>{uf}</option>)}
                                        </SelectBusca>
                                    </div>
                                    <div className="col-span-1 md:col-span-2">
                                        <label className="block text-xs text-gray-400 mb-0.5">CEP</label>
                                        <input type="text" inputMode="numeric" maxLength={8} className="block w-full border border-gray-200 rounded-lg p-2.5 text-sm bg-white text-gray-900 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            value={formData.End_CEP} onChange={(e) => setFormData({ ...formData, End_CEP: e.target.value.replace(/\D/g, '') })} />
                                    </div>
                                </div>
                            ) : (
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                    <div>
                                        <span className="block text-xs text-gray-400 mb-0.5">Logradouro</span>
                                        <span className="text-gray-900">{[cliente.End_Logradouro, cliente.End_Numero].filter(Boolean).join(', ') || '-'}</span>
                                        {cliente.End_Complemento && <p className="text-gray-600 text-xs">{cliente.End_Complemento}</p>}
                                    </div>
                                    <div>
                                        <span className="block text-xs text-gray-400 mb-0.5">Bairro / Cidade</span>
                                        <span className="text-gray-900">{[cliente.End_Bairro, cliente.End_Cidade].filter(Boolean).join(' · ') || '-'}</span>
                                        {cliente.End_Estado && <p className="text-gray-600 text-xs">{cliente.End_Estado}</p>}
                                    </div>
                                    <div>
                                        <span className="block text-xs text-gray-400 mb-0.5">CEP</span>
                                        <span className="text-gray-900">{cliente.End_CEP || '-'}</span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Financeiro */}
                        <div className="col-span-2 sm:col-span-3 lg:col-span-4 pt-4 border-t border-gray-100">
                            <span className="block text-xs text-gray-400 uppercase tracking-wide mb-2 flex items-center gap-1"><DollarSign className="h-3 w-3" /> Financeiro</span>
                            <div className="grid grid-cols-2 gap-3">
                                {[
                                    { label: 'Pagamentos Mês', value: cliente.Pagamentos_Mes_Atual, alert: false },
                                    { label: 'Recebimentos Mês', value: cliente.Recebimentos_Mes_Atual, alert: false },
                                ].map(({ label, value, alert }) => {
                                    const hasValue = Number(value) > 0;
                                    const isAlert = alert && hasValue;
                                    return (
                                        <div key={label} className={`p-3 rounded-xl border ${isAlert ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-100'}`}>
                                            <span className="block text-xs text-gray-400 mb-0.5">{label}</span>
                                            <div className="flex items-center gap-1">
                                                <span className={`font-semibold ${isAlert ? 'text-red-600' : 'text-gray-900'}`}>{value || '0'}</span>
                                                {isAlert && <AlertTriangle className="h-3.5 w-3.5 text-red-500" />}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Auditoria + UUID */}
                        <div className="col-span-2 sm:col-span-3 lg:col-span-4 pt-4 border-t border-gray-100 grid grid-cols-2 sm:grid-cols-3 gap-3">
                            <div>
                                <span className="block text-xs text-gray-400 uppercase tracking-wide mb-0.5">Criação</span>
                                <span className="text-gray-900">{cliente.Data_Criacao ? new Date(cliente.Data_Criacao).toLocaleDateString('pt-BR') : '-'}</span>
                            </div>
                            <div>
                                <span className="block text-xs text-gray-400 uppercase tracking-wide mb-0.5">Última alteração</span>
                                <span className="text-gray-900">{cliente.Data_Alteracao ? new Date(cliente.Data_Alteracao).toLocaleDateString('pt-BR') : '-'}</span>
                            </div>
                            <div className="col-span-2 sm:col-span-1">
                                <span className="block text-xs text-gray-400 uppercase tracking-wide mb-0.5">UUID</span>
                                <span className="text-gray-500 font-mono text-xs break-all">{cliente.UUID}</span>
                            </div>
                        </div>
                    </div>
                </SectionCard>

                {/* ─── CARD: OUTRA LOJA PARA ENTREGA (flag `editor`; quem edita o cadastro) ─── */}
                <CartaoOutraLoja clienteUuid={uuid} clienteNome={cliente.NomeFantasia || cliente.Nome || ''} podeEditar={!!podeEditarCadastroCA} cadastroCidade={cliente.End_Cidade || ''} cadastroPonto={cliente.Ponto_GPS || ''} />

                {/* ─── BARRA DE AÇÕES (sticky rodapé) ─── */}
                <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-sm border-t border-gray-200 shadow-lg px-4 sm:px-6 py-3 flex justify-end gap-3">
                    <button onClick={handleCancel}
                        className="px-5 py-2.5 rounded-lg border border-gray-200 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors flex items-center gap-2">
                        <X className="h-4 w-4" /> Descartar
                    </button>
                    <button onClick={handleSave}
                        className="px-7 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 active:scale-95 transition-all flex items-center gap-2 shadow-sm">
                        <Save className="h-4 w-4" /> Salvar Alterações
                    </button>
                </div>

              </div>
            )}

            {/* ============================= ABA: ADMIN ============================= */}
            {abaAtiva === 'admin' && (
                <div className="bg-white rounded-lg p-6 border border-purple-200 shadow-sm">
                    <div className="flex justify-between items-center mb-5">
                        <h2 className="text-lg font-semibold text-purple-800 flex items-center">
                            <Sparkles className="h-5 w-5 mr-2 text-purple-600" />
                            [Admin] Motor Analítico (Inteligência Comercial)
                        </h2>
                        <button
                            onClick={handleRecalcularInsight}
                            disabled={recalculandoInsight}
                            className="flex items-center px-3 py-1.5 bg-white border border-gray-300 rounded text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors"
                        >
                            <RefreshCw className={`h-4 w-4 mr-1 ${recalculandoInsight ? 'animate-spin' : ''}`} />
                            {recalculandoInsight ? 'Recalculando...' : 'Forçar Recálculo'}
                        </button>
                    </div>
                    {!insight ? (
                        <p className="text-sm text-gray-500">Nenhum cálculo efetuado para este cliente ainda.</p>
                    ) : (
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
                            <div className="p-3 bg-white border rounded">
                                <span className="block text-xs text-gray-500 mb-1">Status Recompra</span>
                                <span className={`font-semibold ${insight.statusRecompra === 'NO_PRAZO' ? 'text-green-600' : insight.statusRecompra === 'ATENCAO' ? 'text-yellow-600' : insight.statusRecompra === 'ATRASADO' ? 'text-orange-600' : insight.statusRecompra === 'CRITICO' ? 'text-red-600' : 'text-gray-600'}`}>{insight.statusRecompra}</span>
                                <div className="text-xs text-gray-500 mt-1">Ciclo: {insight.cicloReferenciaDias}d ({insight.origemCiclo})<br />Dias s/ compra: {insight.diasSemComprar ?? '-'}</div>
                            </div>
                            <div className="p-3 bg-white border rounded">
                                <span className="block text-xs text-gray-500 mb-1">Ticket Médio</span>
                                <span className="font-semibold text-gray-800">R$ {Number(insight.ticketMedioBase || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                <div className="text-xs text-gray-500 mt-1">Recente: R$ {Number(insight.ticketMedioRecente || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}<br />Variação: <span className={Number(insight.variacaoTicketPct) < 0 ? 'text-red-600' : 'text-green-600'}>{Number(insight.variacaoTicketPct || 0).toFixed(1)}%</span></div>
                            </div>
                            <div className="p-3 bg-white border rounded">
                                <span className="block text-xs text-gray-500 mb-1">Oportunidade (Upsell)</span>
                                <span className="font-semibold text-gray-800">Score: {insight.scoreOportunidade}/100</span>
                                <div className="text-xs text-gray-500 mt-1">{insight.produtoAusenteId ? <span className="text-purple-600">Produto Parou de Sair</span> : 'Sem oportunidade clara'}</div>
                            </div>
                            <div className="p-3 bg-white border rounded">
                                <span className="block text-xs text-gray-500 mb-1">Risco (Churn)</span>
                                <span className="font-semibold text-gray-800">Score: {insight.scoreRisco}/100</span>
                                <div className="text-xs text-gray-500 mt-1 flex flex-col gap-0.5">
                                    {insight.teveDevolucaoRecente && <span className="text-red-600">• Teve devolução (30d)</span>}
                                    {insight.qtdAtendimentosSemPedido30d > 1 && <span className="text-orange-600">• {insight.qtdAtendimentosSemPedido30d} visitas s/ pedido</span>}
                                    {(!insight.teveDevolucaoRecente && insight.qtdAtendimentosSemPedido30d <= 1) && <span>Risco baixo aparente</span>}
                                </div>
                            </div>
                            <div className="col-span-2 lg:col-span-4 p-2 bg-gray-100 rounded text-xs text-gray-500 flex justify-between items-center">
                                <span>Painel de debug. O vendedor não verá estes dados desta forma.</span>
                                <span>Último cálculo: {new Date(insight.recalculadoEm).toLocaleString('pt-BR')}</span>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default DetalheCliente;
