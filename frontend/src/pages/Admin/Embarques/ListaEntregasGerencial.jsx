import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search, Filter, RefreshCw, X, Truck, Calendar, User, AlertTriangle } from 'lucide-react';
import entregasService from '../../../services/entregasService';
import vendedorService from '../../../services/vendedorService';
import SelectBusca from '../../../components/SelectBusca';
import { opcoesVendedorFiltro } from '../../../utils/vendedoresFiltro';
import ModalDetalheEntrega from './ModalDetalheEntrega';
import { useFiltroSalvo } from '../../../hooks/useFiltrosSalvos';
import { cidadeDaEntrega, foraDoCadastro, rotuloDaFaixa } from '../../../components/LocalEntrega/lojaUtils';
import NomeClienteSaida from '../../../components/NomeClienteSaida';

// Chip "OUTRA LOJA" / "OUTRO ENDEREÇO" ao lado da cidade — só quando a entrega não vai ao endereço do cadastro
const ChipLocal = ({ entrega }) => (foraDoCadastro(entrega.localEntrega) ? (
    <span className="text-[10px] font-bold text-orange-900 bg-orange-100 border border-orange-300 px-1.5 py-0.5 rounded-full whitespace-nowrap" data-testid="chip-local-entrega">
        {rotuloDaFaixa(entrega.localEntrega)}
    </span>
) : null);

const ListaEntregasGerencial = () => {
    const [searchParams, setSearchParams] = useSearchParams();
    const [entregaSelecionada, setEntregaSelecionada] = useState(null);

    const [entregas, setEntregas] = useState([]);
    const [vendedores, setVendedores] = useState([]);
    const [entregadores, setEntregadores] = useState([]); // Podemos pegar os usuarios se houver um service, ou extraimos dos vendedores
    const [loading, setLoading] = useState(true);
    const [totalRegistros, setTotalRegistros] = useState(0);
    const [totalPages, setTotalPages] = useState(1);

    // Filter states (persistidos por usuário; a URL tem prioridade — ver effect abaixo)
    const [search, setSearch] = useState(searchParams.get('search') || ''); // busca livre — não persiste
    const [dataInicio, setDataInicio] = useFiltroSalvo('entregas-gerencial:dataInicio', '');
    const [dataFim, setDataFim] = useFiltroSalvo('entregas-gerencial:dataFim', '');
    const [vendedorId, setVendedorId] = useFiltroSalvo('entregas-gerencial:vendedorId', '');
    const [entregadorId, setEntregadorId] = useFiltroSalvo('entregas-gerencial:entregadorId', '');
    const [status, setStatus] = useFiltroSalvo('entregas-gerencial:status', '');
    const [page, setPage] = useState(parseInt(searchParams.get('page')) || 1);
    const [limit, setLimit] = useFiltroSalvo('entregas-gerencial:limit', 20);
    const [showFilters, setShowFilters] = useState(false);

    // Se a URL veio com filtros (link compartilhado), eles têm prioridade sobre o salvo
    useEffect(() => {
        if (searchParams.get('dataInicio') !== null) setDataInicio(searchParams.get('dataInicio'));
        if (searchParams.get('dataFim') !== null) setDataFim(searchParams.get('dataFim'));
        if (searchParams.get('vendedorId') !== null) setVendedorId(searchParams.get('vendedorId'));
        if (searchParams.get('entregadorId') !== null) setEntregadorId(searchParams.get('entregadorId'));
        if (searchParams.get('status') !== null) setStatus(searchParams.get('status'));
        if (searchParams.get('limit') !== null) setLimit(parseInt(searchParams.get('limit')) || 20);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Carregar vendedores ao montar
    useEffect(() => {
        const fetchVendedores = async () => {
            try {
                // Filtro de consulta: inclui inativos (entrega antiga é do vendedor de antes).
                const dados = await vendedorService.listarParaFiltro();
                setVendedores(dados);
                // Temporário: Usar os mesmos na lista de entregadores caso haja coincidencia,
                // Idealmente teríamos usuarioService.listarEntregadores()
                setEntregadores(dados);
            } catch (error) {
                console.error("Erro ao carregar vendedores", error);
            }
        };
        fetchVendedores();
    }, []);

    // Atualiza URL (a persistência dos filtros fica por conta do useFiltroSalvo)
    useEffect(() => {
        const params = {};
        if (search) params.search = search;
        if (dataInicio) params.dataInicio = dataInicio;
        if (dataFim) params.dataFim = dataFim;
        if (vendedorId) params.vendedorId = vendedorId;
        if (entregadorId) params.entregadorId = entregadorId;
        if (status) params.status = status;
        if (page > 1) params.page = page;
        if (limit !== 20) params.limit = limit;
        setSearchParams(params, { replace: true });
    }, [search, dataInicio, dataFim, vendedorId, entregadorId, status, page, limit, setSearchParams]);

    const fetchEntregas = async () => {
        setLoading(true);
        try {
            const result = await entregasService.getGerencial({
                search, dataInicio, dataFim, vendedorId, entregadorId, status, page, limit
            });
            setEntregas(result.data || []);
            setTotalRegistros(result.meta?.total || 0);
            setTotalPages(result.meta?.totalPages || 1);
        } catch (error) {
            console.error('Erro ao buscar entregas', error);
        } finally {
            setLoading(false);
        }
    };

    // Debounce
    useEffect(() => {
        const timeout = setTimeout(() => {
            fetchEntregas();
        }, 400);
        return () => clearTimeout(timeout);
    }, [search, dataInicio, dataFim, vendedorId, entregadorId, status, page, limit]);

    const handleClearFilters = () => {
        setSearch('');
        setDataInicio('');
        setDataFim('');
        setVendedorId('');
        setEntregadorId('');
        setStatus('');
        setPage(1);
    };

    const getStatusStyle = (st) => {
        switch (st) {
            case 'ENTREGUE': return 'bg-green-100 text-green-800';
            case 'ENTREGUE_PARCIAL': return 'bg-amber-100 text-amber-800';
            case 'DEVOLVIDO': return 'bg-red-100 text-red-800';
            case 'PENDENTE': return 'bg-gray-100 text-gray-800';
            default: return 'bg-gray-100 text-gray-800';
        }
    };

    return (
        <>
            {/* Topbar */}
            <div className="flex items-center gap-3 mb-5">
                <div className="bg-sky-100 p-2 rounded-lg">
                    <Truck className="h-5 w-5 text-sky-600" />
                </div>
                <div>
                    <h1 className="text-lg font-bold text-gray-900">Histórico de Entregas</h1>
                    <p className="text-xs text-gray-500">Visão gerencial de todas as viagens e baixas logísticas.</p>
                </div>
            </div>

            {/* Filtros */}
            <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-200 mb-5 space-y-4 sticky top-16 z-40">
                <div className="flex items-center gap-4">
                    <div className="relative flex-1">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                            <Search className="h-5 w-5 text-gray-400" />
                        </div>
                        <input
                            type="text"
                            className="block w-full pl-10 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-primary focus:border-primary"
                            placeholder="Buscar cliente, CNPJ/CPF..."
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                        />
                    </div>
                    <button
                        onClick={() => setShowFilters(!showFilters)}
                        className="md:hidden p-2 border border-gray-300 rounded-lg text-gray-600 hover:bg-gray-50 flex items-center"
                    >
                        <Filter className="h-5 w-5" />
                    </button>
                </div>

                <div className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 xl:grid-cols-6 gap-4 ${showFilters ? 'block' : 'hidden md:grid'}`}>
                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
                        <SelectBusca
                            className="w-full"
                            value={status}
                            onChange={(e) => { setStatus(e.target.value); setPage(1); }}
                        >
                            <option value="">Apenas Finalizadas</option>
                            <option value="ENTREGUE">Entregue</option>
                            <option value="ENTREGUE_PARCIAL">Entregue Parcial</option>
                            <option value="DEVOLVIDO">Devolvido Total</option>
                            <option value="PENDENTE">Apenas Pendentes</option>
                        </SelectBusca>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Data Início</label>
                        <input
                            type="date"
                            className="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-primary focus:border-primary"
                            value={dataInicio}
                            onChange={(e) => { setDataInicio(e.target.value); setPage(1); }}
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Data Fim</label>
                        <input
                            type="date"
                            className="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-primary focus:border-primary"
                            value={dataFim}
                            onChange={(e) => { setDataFim(e.target.value); setPage(1); }}
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Vendedor</label>
                        <SelectBusca
                            className="w-full"
                            value={vendedorId}
                            onChange={(e) => { setVendedorId(e.target.value); setPage(1); }}
                        >
                            <option value="">Todos</option>
                            {opcoesVendedorFiltro(vendedores)}
                        </SelectBusca>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-700 mb-1">Entregador</label>
                        <SelectBusca
                            className="w-full"
                            value={entregadorId}
                            onChange={(e) => { setEntregadorId(e.target.value); setPage(1); }}
                        >
                            <option value="">Todos</option>
                            {opcoesVendedorFiltro(entregadores)}
                        </SelectBusca>
                    </div>

                    <div className="flex items-end">
                        <button
                            onClick={handleClearFilters}
                            className="w-full py-2 text-sm font-medium text-gray-600 border border-gray-300 rounded-md bg-white hover:bg-gray-50 flex items-center justify-center gap-2"
                        >
                            <RefreshCw className="h-4 w-4" /> Limpar
                        </button>
                    </div>
                </div>
            </div>

            {/* Tabela Desktop */}
            <div className="hidden md:block bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                        <tr>
                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Data Fechamento</th>
                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Cliente / Local</th>
                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Resp. Entrega / Embarque</th>
                            <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Vendedor</th>
                            <th className="px-6 py-3 text-center text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                            <th className="px-6 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Ação</th>
                        </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                        {loading ? (
                            <tr><td colSpan="6" className="py-10">
                                <div className="flex items-center justify-center gap-2 text-gray-500">
                                    <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-sky-600"></div>
                                    <span className="text-sm">Buscando histórico…</span>
                                </div>
                            </td></tr>
                        ) : entregas.length === 0 ? (
                            <tr><td colSpan="6" className="py-10">
                                <div className="flex flex-col items-center gap-2 text-gray-400">
                                    <Truck className="h-10 w-10 text-gray-200" />
                                    <span className="text-sm">Nenhuma entrega encontrada para estes filtros.</span>
                                </div>
                            </td></tr>
                        ) : (
                            entregas.map((entrega) => (
                                <tr key={entrega.id} className="hover:bg-gray-50 transition-colors">
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                                        {entrega.dataEntrega ? new Date(entrega.dataEntrega).toLocaleString('pt-BR') : '-'}
                                    </td>
                                    <td className="px-6 py-4">
                                        <NomeClienteSaida cliente={entrega.cliente} as="div" className="text-sm font-bold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                                        <div className={`flex ${foraDoCadastro(entrega.localEntrega) ? 'flex-wrap ' : ''}gap-2 items-center mt-1`}>
                                            <span className="text-[11px] font-mono bg-gray-100 px-1 rounded text-gray-500">{entrega.cliente?.Documento || 'Sem Documento'}</span>
                                            {cidadeDaEntrega(entrega) && <span className="text-[11px] text-gray-500">{cidadeDaEntrega(entrega)}</span>}
                                            <ChipLocal entrega={entrega} />
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        {entrega.seloEntrega ? (<>
                                            {/* Sem carga: no lugar do motorista vai quem recebeu */}
                                            <div className="text-sm font-medium text-gray-900">{entrega.entregaDireta?.usuarioNome || 'Sem Responsável'}</div>
                                            <span className="inline-block mt-1 text-[10px] font-bold text-sky-800 bg-sky-100 px-1.5 py-0.5 rounded">{entrega.seloEntrega}</span>
                                        </>) : (<>
                                            <div className="text-sm font-medium text-gray-900 flex items-center gap-1">
                                                <Truck className="h-4 w-4 text-gray-400" />
                                                {entrega.embarque?.responsavel?.nome || 'Sem Responsável'}
                                            </div>
                                            <div className="text-xs text-gray-500 font-mono mt-1">EMB #{entrega.embarque?.numero || 'Avulso'}</div>
                                        </>)}
                                    </td>
                                    <td className="px-6 py-4 text-sm text-gray-600">
                                        <div className="flex items-center gap-1">
                                            <User className="h-4 w-4 text-gray-400" />
                                            {entrega.vendedor?.nome || 'N/A'}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-center">
                                        <span className={`px-2.5 py-1 text-xs font-bold rounded-full ${getStatusStyle(entrega.statusEntrega)}`}>
                                            {entrega.statusEntrega}
                                        </span>
                                        {entrega.divergenciaPagamento && (
                                            <div className="mt-1 flex items-center justify-center gap-1 text-[10px] text-amber-600 font-bold" title="Divergência Financeira">
                                                <AlertTriangle className="h-3 w-3" /> FIADO / EXCEÇÃO
                                            </div>
                                        )}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                                        <button
                                            onClick={() => setEntregaSelecionada(entrega.id)}
                                            className="text-primary hover:text-blue-900 font-semibold"
                                        >
                                            Ver Detalhes
                                        </button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden space-y-3">
                {loading && (
                    <div className="flex items-center justify-center gap-2 py-10 text-gray-500">
                        <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-sky-600"></div>
                        <span className="text-sm">Buscando histórico…</span>
                    </div>
                )}
                {!loading && entregas.length === 0 && (
                    <div className="flex flex-col items-center gap-2 py-10 text-gray-400">
                        <Truck className="h-10 w-10 text-gray-200" />
                        <span className="text-sm">Nenhuma entrega encontrada.</span>
                    </div>
                )}

                {entregas.map((entrega) => (
                    <div key={entrega.id} className="bg-white p-4 rounded-xl shadow-sm border border-gray-200">
                        <div className="flex justify-between items-start mb-2">
                            <span className={`px-2 py-0.5 text-[10px] font-bold rounded ${getStatusStyle(entrega.statusEntrega)}`}>
                                {entrega.statusEntrega}
                            </span>
                            <span className="text-[11px] text-gray-500 flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                {entrega.dataEntrega ? new Date(entrega.dataEntrega).toLocaleDateString('pt-BR') : '-'}
                            </span>
                        </div>

                        <NomeClienteSaida cliente={entrega.cliente} as="h3" className="font-bold text-gray-900 text-[15px] leading-tight" fantasiaClassName="text-sm font-semibold text-gray-700 leading-tight" />
                        <div className="mb-1" />
                        {cidadeDaEntrega(entrega) && (
                            foraDoCadastro(entrega.localEntrega) ? (
                                <p className="text-[11px] text-gray-500 mb-2.5 flex flex-wrap items-center gap-1.5">
                                    <span className="min-w-0 break-words">{cidadeDaEntrega(entrega)}</span>
                                    <ChipLocal entrega={entrega} />
                                </p>
                            ) : (
                                <p className="text-[11px] text-gray-500 mb-2.5">{cidadeDaEntrega(entrega)}</p>
                            )
                        )}

                        <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-100">
                            {entrega.seloEntrega ? (<>
                                <span className="text-[10px] font-bold text-sky-800 bg-sky-100 px-1.5 py-1 rounded">{entrega.seloEntrega}</span>
                                {entrega.entregaDireta?.usuarioNome && (
                                    <span className="text-[11px] text-gray-600 bg-gray-50 p-1 rounded break-words">Caixa de {entrega.entregaDireta.usuarioNome}</span>
                                )}
                            </>) : (
                                <span className="flex items-center gap-1 text-[11px] text-gray-600 bg-gray-50 p-1 rounded">
                                    <Truck className="h-3.5 w-3.5 text-gray-400" /> {entrega.embarque?.responsavel?.nome?.split(' ')[0] || 'N/A'}
                                </span>
                            )}
                            <span className="flex items-center gap-1 text-[11px] text-gray-600 bg-gray-50 p-1 rounded">
                                <User className="h-3.5 w-3.5 text-gray-400" /> {entrega.vendedor?.nome?.split(' ')[0] || 'N/A'}
                            </span>
                        </div>

                        <button
                            onClick={() => setEntregaSelecionada(entrega.id)}
                            className="mt-3 w-full bg-blue-50 text-blue-700 py-1.5 rounded-lg text-xs font-bold border border-blue-100"
                        >
                            Ver Detalhes
                        </button>
                    </div>
                ))}
            </div>

            {/* Paginação */}
            <div className="flex flex-col md:flex-row justify-between items-center mt-6 gap-4">
                <p className="text-sm text-gray-600">Mostrando {entregas.length} de {totalRegistros}</p>

                <div className="flex items-center gap-2">
                    <button
                        disabled={page === 1}
                        onClick={() => setPage(page - 1)}
                        className="px-3 py-1.5 border border-gray-300 rounded-xl text-sm bg-white hover:bg-gray-50 disabled:opacity-50 transition-colors"
                    >
                        Anterior
                    </button>
                    <span className="text-sm px-2">Página {page} de {totalPages || 1}</span>
                    <button
                        disabled={page >= totalPages}
                        onClick={() => setPage(page + 1)}
                        className="px-3 py-1.5 border border-gray-300 rounded-xl text-sm bg-white hover:bg-gray-50 disabled:opacity-50 transition-colors"
                    >
                        Próxima
                    </button>
                </div>
            </div>

            {entregaSelecionada && (
                <ModalDetalheEntrega
                    entregaId={entregaSelecionada}
                    onClose={() => setEntregaSelecionada(null)}
                />
            )}
        </>
    );
};

export default ListaEntregasGerencial;
