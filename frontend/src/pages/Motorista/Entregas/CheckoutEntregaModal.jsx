import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { X, CheckCircle, Package, ArrowRight, Save, Navigation, DollarSign, AlertCircle, Trash2, Plus, Mic, MicOff, MessageSquare, QrCode, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import entregasService from '../../../services/entregasService';
import formasPagamentoService from '../../../services/formasPagamentoService';
import tabelaPrecoService from '../../../services/tabelaPrecoService';
import asaasService from '../../../services/asaasService';
import { useAuth } from '../../../contexts/AuthContext';
import AlertaGpsFaltante from '../../../components/AlertaGpsFaltante';
import ClientePopup from '../../Rota/ClientePopup';
import PixAsaasModal from './PixAsaasModal';
import NaPortaGpsModal from './NaPortaGpsModal';
import SelectBusca from '../../../components/SelectBusca';
import vendedorService from '../../../services/vendedorService';
import { somenteAtivos } from '../../../utils/vendedoresFiltro';
import inadimplenciaService from '../../../services/inadimplenciaService';
import useInadimplenciaLote from '../../../hooks/useInadimplenciaLote';
import CampoNumero from '../../../components/CampoNumero';
import { foraDoCadastro } from '../../../components/LocalEntrega/lojaUtils';
import { nomeSaida } from '../../../utils/nomeCliente';

// "RAZÃO (Fantasia)" para textos corridos; fallback se o cliente vier sem nome
const textoRazaoFantasia = (cliente, fallback) => {
    const n = nomeSaida(cliente, fallback);
    return n.secundario ? `${n.principal} (${n.secundario})` : n.principal;
};

const CheckoutEntregaModal = ({ pedido, onClose, onSuccess }) => {
    const { user } = useAuth();
    const [step, setStep] = useState(1); // 1 = Status Físico, 2 = Devoluções (Se Parcial), 3 = Caixa (Dinheiro), 4 = GPS e Conclusão
    const [statusFinal, setStatusFinal] = useState(''); // ENTREGUE, ENTREGUE_PARCIAL, DEVOLVIDO
    const [alertaGpsDismissed, setAlertaGpsDismissed] = useState(false);
    const [naPortaInfo, setNaPortaInfo] = useState(null); // pergunta "está na porta?" pós-conclusão
    const [showClientePopupGps, setShowClientePopupGps] = useState(false);
    const [confirmaConversao, setConfirmaConversao] = useState(false); // confirmação ZZ + Pix comum

    // Faixa informativa de cliente em atraso (só se a chave "motorista vê o atraso" estiver ligada).
    // NÃO bloqueia a entrega: o motorista só fica sabendo e pode oferecer o recebimento na hora.
    const clienteIdInad = pedido.clienteId || pedido.cliente?.UUID || null;
    const inadMotorista = useInadimplenciaLote(useMemo(() => (clienteIdInad ? [clienteIdInad] : []), [clienteIdInad]));
    const [motoristaVeAtraso, setMotoristaVeAtraso] = useState(false);
    useEffect(() => {
        let vivo = true;
        inadimplenciaService.getConfig().then(c => { if (vivo) setMotoristaVeAtraso(c?.motoristaVeAtraso === true); }).catch(() => {});
        return () => { vivo = false; };
    }, []);
    const situacaoInad = clienteIdInad ? inadMotorista[clienteIdInad] : null;

    // Carrinho Reverso
    const [itensDevolvidos, setItensDevolvidos] = useState([]);

    // Caixa Financeiro
    const [pagamentos, setPagamentos] = useState([]);
    const [formasDisp, setFormasDisp] = useState([]);
    const [loadingFormas, setLoadingFormas] = useState(false);

    // Motivo de Devolução
    const [motivoDevolucao, setMotivoDevolucao] = useState('');
    const [gravandoVoz, setGravandoVoz] = useState(false);
    const recognitionRef = useRef(null);

    // Geolocation
    const [gpsCoords, setGpsCoords] = useState(null);
    const [capturingGps, setCapturingGps] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const enviandoRef = useRef(false); // trava SÍNCRONA contra clique duplo (o estado só atualiza no próximo render)

    // Diversos
    const [divergencia, setDivergencia] = useState(false);

    // Vendedores para o seletor de "Vendedor responsável".
    // SÓ OS ATIVOS: o servidor recusa a entrega inteira (400) se o id apontar para alguém
    // inativo — e o motorista travaria na porta do cliente. Por isso aqui é `listarAtivos`
    // (critério de FORMULÁRIO), nunca `listarParaFiltro` (que inclui inativos de propósito).
    // `vendedoresStatus`: 'carregando' | 'ok' | 'erro'. O motorista está no 4G da rua, na
    // porta do cliente — a lista FALHAR é cenário normal, não exceção. Sem este estado a
    // tela oferecia o botão "Vendedor" e abria um menu vazio: ele escolhia o papel, não
    // conseguia escolher ninguém e não conseguia finalizar até descobrir sozinho que
    // precisava voltar para "Eu mesmo".
    const [vendedoresAtivos, setVendedoresAtivos] = useState([]);
    const [vendedoresStatus, setVendedoresStatus] = useState('carregando');

    // PIX na entrega (Asaas) — QR Code com confirmação bancária na hora
    const [asaasDisponivel, setAsaasDisponivel] = useState(false);
    const [showPixModal, setShowPixModal] = useState(false);

    // Recarregável: o botão "Tentar de novo" chama a MESMA função, sem fechar o modal
    // (fechar faria o motorista refazer todo o fechamento da entrega).
    const carregarVendedores = useCallback(async () => {
        setVendedoresStatus('carregando');
        try {
            const lista = await vendedorService.listarAtivos();
            // `somenteAtivos` é rede de segurança: a rota já filtra, mas se um dia devolver
            // um inativo o servidor recusaria a entrega inteira com 400, na rua.
            const ativos = somenteAtivos(lista);
            setVendedoresAtivos(ativos);
            // Lista vazia vale como indisponível: oferecer um menu sem ninguém dentro é o
            // mesmo beco sem saída da falha de rede.
            setVendedoresStatus(ativos.length > 0 ? 'ok' : 'erro');
        } catch {
            setVendedoresAtivos([]);
            setVendedoresStatus('erro');
        }
    }, []);

    useEffect(() => { carregarVendedores(); }, [carregarVendedores]);

    useEffect(() => {
        asaasService.status()
            .then(s => setAsaasDisponivel(!!s.configurado))
            .catch(() => setAsaasDisponivel(false));
    }, []);

    // Regras da condição de pagamento do pedido
    const [regrasCondicao, setRegrasCondicao] = useState({ permiteDevolucaoTotal: true, permiteDevolucaoParcial: true, formasRecebimentoPermitidas: [], debitaCaixa: true });

    useEffect(() => {
        const fetchF = async () => {
            setLoadingFormas(true);
            try {
                const [customForms, tabelaForms] = await Promise.all([
                    formasPagamentoService.listar(),
                    tabelaPrecoService.listar(true)
                ]);
                // Formas de entrega personalizadas (Escritório, Vendedor responsável, etc.)
                const ativas = customForms.filter(f => f.ativo).map(f => ({
                    _selectId: f.id,
                    nome: f.nome,
                    formaPagamentoEntregaId: f.id,
                    permiteVendedorResponsavel: f.permiteVendedorResponsavel,
                    permiteEscritorioResponsavel: f.permiteEscritorioResponsavel,
                    _grupo: 'Formas de Entrega'
                }));
                // Condições de pagamento padrão (Dinheiro, PIX, Boleto, etc.) da tabela de preços
                // Filtrar condições que já existem como Formas de Entrega (evitar duplicação)
                const nomesFormas = new Set(ativas.map(f => f.nome.toLowerCase().trim()));
                const tabelas = tabelaForms
                    .filter(t => !nomesFormas.has(t.nomeCondicao.toLowerCase().trim()))
                    .map(t => ({
                        _selectId: 'tabela_' + t.idCondicao,
                        nome: t.nomeCondicao,
                        descricao: t.tipoPagamento || '',
                        debitaCaixa: !!t.debitaCaixa,
                        formaPagamentoEntregaId: null,
                        permiteVendedorResponsavel: false,
                        permiteEscritorioResponsavel: false,
                        _grupo: 'Condições de Pagamento'
                    }));
                // Extrair regras da condição do pedido
                let todasFormas = [...tabelas, ...ativas];
                // Detectar se o pedido é boleto pelo nome da condição ou tipoPagamento
                const nomeCond = (pedido.nomeCondicaoPagamento || pedido.opcaoCondicaoPagamento || '').toLowerCase();
                const tipoPed = (pedido.tipoPagamento || '').toLowerCase();
                const pedidoEhBoleto = nomeCond.includes('boleto') || tipoPed.includes('boleto');

                // Resolver a condição do pedido: prioriza nome exato (resolve ambiguidade entre boletos que têm mesmo opcaoCondicao="1x")
                let condicaoPedido = null;
                if (pedido.nomeCondicaoPagamento) {
                    condicaoPedido = tabelaForms.find(t => t.nomeCondicao === pedido.nomeCondicaoPagamento);
                }
                if (!condicaoPedido && pedido.idCondicaoResolvido) {
                    condicaoPedido = tabelaForms.find(t => t.idCondicao === pedido.idCondicaoResolvido);
                }
                if (!condicaoPedido && (pedido.tipoPagamento || pedido.opcaoCondicaoPagamento)) {
                    const chavePedido = `${pedido.tipoPagamento || ''}|${pedido.opcaoCondicaoPagamento || ''}`;
                    condicaoPedido = tabelaForms.find(t => `${t.tipoPagamento || ''}|${t.opcaoCondicao || ''}` === chavePedido)
                        || tabelaForms.find(t => t.opcaoCondicao === pedido.opcaoCondicaoPagamento);
                }

                const idCondicaoResolvido = condicaoPedido?.idCondicao || pedido.idCondicaoResolvido || null;

                if (condicaoPedido) {
                    setRegrasCondicao({
                        permiteDevolucaoTotal: condicaoPedido.permiteDevolucaoTotal !== false,
                        permiteDevolucaoParcial: condicaoPedido.permiteDevolucaoParcial !== false,
                        formasRecebimentoPermitidas: condicaoPedido.formasRecebimentoPermitidas || [],
                        debitaCaixa: !pedidoEhBoleto
                    });
                    // Filtrar formas disponíveis se há restrição explícita
                    if (condicaoPedido.formasRecebimentoPermitidas?.length > 0) {
                        const permitidas = condicaoPedido.formasRecebimentoPermitidas;
                        todasFormas = todasFormas.filter(f => permitidas.includes(f._selectId));
                    }
                } else {
                    // Sem condição resolvida (ex: "Funcionário")
                    setRegrasCondicao(prev => ({ ...prev, debitaCaixa: !pedidoEhBoleto }));
                }
                // Filtro automático pelo nome:
                // À vista/Dinheiro/Pix/Cartão → remove condições com "boleto" no nome
                // Boleto → remove condições sem "boleto" no nome
                // Formas de Entrega (Escritório, Vendedor) são mantidas sempre
                // A condição do próprio pedido é SEMPRE preservada (fonte de verdade, ignora filtro por nome)
                const selectIdPedido = idCondicaoResolvido ? 'tabela_' + idCondicaoResolvido : null;
                todasFormas = todasFormas.filter(f => {
                    if (f._grupo !== 'Condições de Pagamento') return true;
                    if (selectIdPedido && f._selectId === selectIdPedido) return true;
                    const tabelaItem = tabelaForms.find(t => 'tabela_' + t.idCondicao === f._selectId);
                    if (pedido.especial && tabelaItem && !tabelaItem.permiteEspecial) return false;
                    if (pedido.bonificacao && tabelaItem && !tabelaItem.permiteBonificacao) return false;
                    const nomeLower = f.nome.toLowerCase();
                    if (pedidoEhBoleto) return nomeLower.includes('boleto');
                    return !nomeLower.includes('boleto');
                });
                setFormasDisp(todasFormas);
            } catch (error) {
                toast.error('Erro ao buscar Formas de Pagamento.');
            } finally {
                setLoadingFormas(false);
            }
        };
        fetchF();

        // Inicializa o carrinho reverso com os totais de itens zerados pra devolução
        const devs = pedido.itens.map(it => ({
            produtoId: it.produto.id,
            nomeProduto: it.produto.nome,
            quantidadeDevolvida: 0,
            maximo: Number(it.quantidade),
            valorBaseItem: Number(it.valor)
        }));
        setItensDevolvidos(devs);
    }, [pedido]);

    // Guarda o valor-alvo do caixa pra usar quando formasDisp carregar
    const [valorAlvoCaixa, setValorAlvoCaixa] = useState(null);

    // Acha o melhor _selectId default: nome exato > idCondicaoResolvido > primeira condição > primeira forma
    const getDefaultSelectId = () => {
        if (formasDisp.length === 0) return null;
        // Prioridade 1: match exato por nome da condição do pedido (resolve ambiguidade entre boletos)
        const nomePedido = (pedido.nomeCondicaoPagamento || '').toLowerCase().trim();
        if (nomePedido) {
            const matchNome = formasDisp.find(f => f._grupo === 'Condições de Pagamento' && f.nome.toLowerCase().trim() === nomePedido);
            if (matchNome) return matchNome._selectId;
        }
        // Prioridade 2: idCondicaoResolvido (pode ser ambíguo p/ boletos, mas funciona p/ outros)
        if (pedido.idCondicaoResolvido) {
            const match = formasDisp.find(f => f._selectId === 'tabela_' + pedido.idCondicaoResolvido);
            if (match) return match._selectId;
        }
        // Fallback: primeira condição de pagamento
        const primeiraCondicao = formasDisp.find(f => f._grupo === 'Condições de Pagamento');
        if (primeiraCondicao) return primeiraCondicao._selectId;
        // Último recurso: primeira forma disponível
        return formasDisp[0]._selectId;
    };

    // Helper: pré-popula o primeiro pagamento com a forma prevista no pedido
    const autoPopularPagamento = (valorInicial) => {
        const valorArredondado = Number(Number(valorInicial).toFixed(2));
        setValorAlvoCaixa(valorArredondado);
        if (formasDisp.length === 0) return; // useEffect abaixo cuidará quando carregar
        setPagamentos([{ idLocal: Date.now(), _selectId: getDefaultSelectId(), valor: valorArredondado }]);
    };

    // Quando formasDisp carregar e já tem valor-alvo pendente, auto-popula
    useEffect(() => {
        if (formasDisp.length > 0 && valorAlvoCaixa !== null && pagamentos.length === 0 && (step === 3 || step === 4)) {
            setPagamentos([{ idLocal: Date.now(), _selectId: getDefaultSelectId(), valor: valorAlvoCaixa }]);
        }
    }, [formasDisp, valorAlvoCaixa, step]);

    // Verifica se a condição de pagamento é fixa (Boleto) e não precisa de seleção manual
    const isCondicaoFixa = () => !regrasCondicao.debitaCaixa;

    // Navegação Status Físico
    const handleSelectStatus = (s) => {
        setStatusFinal(s);
        if (s === 'ENTREGUE') {
            setItensDevolvidos(itensDevolvidos.map(i => ({ ...i, quantidadeDevolvida: 0 })));
            autoPopularPagamento(totalBrutoOriginal);
            // Boleto e condições que não debitam caixa: pula direto pro GPS (Step 4)
            if (isCondicaoFixa()) {
                setStep(4);
            } else {
                setStep(3);
            }
        } else if (s === 'DEVOLVIDO') {
            setItensDevolvidos(itensDevolvidos.map(i => ({ ...i, quantidadeDevolvida: i.maximo })));
            setStep(5); // Step 5 = Motivo obrigatório
        } else if (s === 'ENTREGUE_PARCIAL') {
            setStep(2);
        }
    };

    // Devoluções Parciais - Carrinho
    const handleIncrementDevolucao = (index) => {
        const newD = [...itensDevolvidos];
        if (newD[index].quantidadeDevolvida < newD[index].maximo) {
            newD[index].quantidadeDevolvida++;
        }
        setItensDevolvidos(newD);
    };

    const handleDecrementDevolucao = (index) => {
        const newD = [...itensDevolvidos];
        if (newD[index].quantidadeDevolvida > 0) {
            newD[index].quantidadeDevolvida--;
        }
        setItensDevolvidos(newD);
    };

    const avancarParaCaixa = () => {
        const temDevolucao = itensDevolvidos.some(i => i.quantidadeDevolvida > 0);
        if (!temDevolucao) {
            return toast.error('Se você marcou PARCIAL, deve registrar ao menos 1 item devolvido ou riscado.');
        }
        if (!motivoDevolucao.trim()) {
            return toast.error('Informe o motivo da devolução antes de avançar.');
        }
        const saldoPos = Number((totalBrutoOriginal - itensDevolvidos.reduce((a, i) => a + (i.quantidadeDevolvida * i.valorBaseItem), 0)).toFixed(2));
        autoPopularPagamento(saldoPos);
        // Boleto e condições fixas: pula direto pro GPS
        if (isCondicaoFixa()) {
            setStep(4);
        } else {
            setStep(3);
        }
    };

    // Bloco Financeiro (Caixa)
    // Calcula a Meta de Recebimento Base do Total do Pedido MENOS (-) as Devoluções Físicas
    const totalBrutoOriginal = pedido.itens.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0);
    const totalDescontoDevolucao = itensDevolvidos.reduce((acc, i) => acc + (i.quantidadeDevolvida * i.valorBaseItem), 0);
    const saldoLiquidoDevedor = Number((totalBrutoOriginal - totalDescontoDevolucao).toFixed(2));

    // Calcula o que já foi apontado no carrinho de Pagamentos
    const totalApontado = pagamentos.reduce((acc, pg) => acc + Number(pg.valor), 0);
    const saldoRestante = Number((saldoLiquidoDevedor - totalApontado).toFixed(2));

    // PIX Asaas: quanto ainda dá pra cobrar por PIX (saldo líquido menos PIX já confirmados)
    const totalPixConfirmado = pagamentos.filter(p => p._cobrancaAsaasId).reduce((a, p) => a + Number(p.valor), 0);
    const pixSugerido = Number(Math.max(0, saldoLiquidoDevedor - totalPixConfirmado).toFixed(2));

    // PIX confirmado entra como linha travada e abate as linhas comuns (a conta continua fechando)
    const handlePixRecebido = (cobranca) => {
        setShowPixModal(false);
        const valorPix = Number(cobranca.valorRecebido ?? cobranca.valor);
        setPagamentos(prev => {
            let restanteADescontar = valorPix;
            const ajustadas = [];
            for (const p of prev) {
                if (p._cobrancaAsaasId) { ajustadas.push(p); continue; }
                const v = Number(p.valor) || 0;
                const abate = Math.min(v, restanteADescontar);
                restanteADescontar -= abate;
                const novoValor = Number((v - abate).toFixed(2));
                if (novoValor > 0.001) ajustadas.push({ ...p, valor: novoValor });
            }
            return [...ajustadas, {
                idLocal: Date.now(),
                _selectId: '_pix_asaas',
                valor: valorPix,
                _cobrancaAsaasId: cobranca.id
            }];
        });
    };

    const handleAddPagamento = () => {
        if (formasDisp.length === 0) return toast.error('Nenhuma forma de pagamento configurada no painel web.');
        const defaultId = pagamentos.length === 0 ? getDefaultSelectId() : '';
        setPagamentos([...pagamentos, { idLocal: Date.now(), _selectId: defaultId, valor: saldoRestante > 0 ? saldoRestante : 0 }]);
    };

    const handleRemovePagamento = (idL) => {
        setPagamentos(pagamentos.filter(p => p.idLocal !== idL));
    };

    const updatePagamento = (idL, field, value) => {
        setPagamentos(pagamentos.map(p => {
            if (p.idLocal === idL) {
                return { ...p, [field]: value };
            }
            return p;
        }));
    };

    // ─────────────────────────────────────────────────────────────────────────
    // RESPONSÁVEL PELA COBRANÇA — o motorista ESCOLHE (08/2026)
    // ─────────────────────────────────────────────────────────────────────────
    // Até 08/2026 esta tela mandava `user.id` (o próprio motorista) na coluna do
    // VENDEDOR, guiada pelas caixinhas da forma de pagamento — o cadastro invertido de
    // uma forma bastava para a dívida sair no nome errado, e o motorista nunca via.
    //
    // Agora quem lança ESCOLHE o papel, os três aparecem (inclusive ele mesmo) e a tela
    // MOSTRA o que vai ser gravado. O controle é a aprovação de quem confere o caixa, não
    // uma trava aqui.
    //
    // As caixinhas da forma (`permiteVendedorResponsavel` / `permiteEscritorioResponsavel`)
    // NÃO decidem mais QUEM é o responsável — sobraram com um papel só: dizer se a linha
    // é de responsável (ou seja, se NÃO entra dinheiro agora). Qual das duas está marcada
    // é indiferente.
    const formaAceitaResponsavel = (formaConfig) =>
        !!(formaConfig?.permiteVendedorResponsavel || formaConfig?.permiteEscritorioResponsavel);

    const linhaAceitaResponsavel = (pg) => !pg._cobrancaAsaasId
        && formaAceitaResponsavel(formasDisp.find(f => f._selectId === pg._selectId));

    // Padrão = MOTORISTA (o caso comum: ele mesmo vai cobrar depois). Os outros dois
    // ficam a um toque. De propósito NÃO herdamos o padrão das caixinhas da forma: era
    // exatamente o cadastro invertido que escrevia dívida de motorista como "vendedor".
    const trocarForma = (idL, selectId) => {
        const aceita = formaAceitaResponsavel(formasDisp.find(f => f._selectId === selectId));
        setPagamentos(pagamentos.map(p => {
            if (p.idLocal !== idL) return p;
            if (!aceita) return { ...p, _selectId: selectId, _papel: null, _vendedorId: null };
            return { ...p, _selectId: selectId, _papel: p._papel || 'MOTORISTA' };
        }));
    };

    // Papel EFETIVO da linha. A linha pré-preenchida automaticamente não passa por
    // `trocarForma`, então o padrão MOTORISTA é resolvido aqui — assim tela, validação e
    // payload leem sempre o mesmo valor.
    const papelDaLinha = (pg) => {
        if (!linhaAceitaResponsavel(pg)) return null;
        return pg._papel || 'MOTORISTA';
    };

    const nomeVendedorDaLinha = (pg) =>
        vendedoresAtivos.find(v => v.id === pg._vendedorId)?.nome || null;

    // Só dá para pendurar no vendedor se existir lista para escolher.
    const podeEscolherVendedor = vendedoresStatus === 'ok' && vendedoresAtivos.length > 0;

    const escolherPapel = (idL, papel) => {
        // Trava de segurança: mesmo que o botão escape (renderização antiga, toque duplo),
        // ninguém entra no estado "VENDEDOR sem lista" — que é o beco sem saída.
        if (papel === 'VENDEDOR' && !podeEscolherVendedor) {
            toast.error('Sem conexão para carregar a lista de vendedores. Toque em "Tentar de novo".');
            return;
        }
        setPagamentos(pagamentos.map(p => p.idLocal === idL
            ? { ...p, _papel: papel, _vendedorId: papel === 'VENDEDOR' ? p._vendedorId : null }
            : p));
    };

    const avancarParaGPS = () => {
        // Se a entrega é DEVOLVIDO 100%, já pode ir! (Isso não chega aqui pq Pula do Step 1 pro 4, mas garantia)
        if (statusFinal === 'DEVOLVIDO') {
            setStep(4);
            return;
        }

        // Bloquear pagamentos sem forma selecionada
        const semForma = pagamentos.find(p => !p._selectId);
        if (semForma) {
            return toast.error('Selecione a forma de pagamento em todas as linhas antes de continuar.');
        }

        // Bloquear pagamentos com valor zerado ou negativo
        const pgtoZerado = pagamentos.find(p => Number(p.valor) <= 0);
        if (pgtoZerado) {
            return toast.error('Remova pagamentos com valor R$ 0,00. Cada linha precisa ter um valor real.');
        }

        // Bloquear condição de pagamento duplicada (linhas de PIX Asaas ficam de fora: pode haver mais de um QR pago)
        const selectIds = pagamentos.filter(p => !p._cobrancaAsaasId).map(p => p._selectId);
        const duplicado = selectIds.find((id, i) => selectIds.indexOf(id) !== i);
        if (duplicado) {
            const nomeDuplicado = formasDisp.find(f => f._selectId === duplicado)?.nome || duplicado;
            return toast.error(`"${nomeDuplicado}" foi usada mais de uma vez. Cada forma de pagamento só pode aparecer uma vez.`);
        }

        // "Vendedor responsável" SEM vendedor escolhido: o servidor recusa a entrega
        // inteira com 400 e o motorista trava na porta do cliente. A tela já sabe disso
        // aqui — então nem deixa passar do caixa.
        const semVendedor = pagamentos.find(p => papelDaLinha(p) === 'VENDEDOR' && !p._vendedorId);
        if (semVendedor) {
            return toast.error('Escolha QUAL vendedor fica responsável por cobrar este valor.');
        }

        // Validação Matemática RIGOROSA (Travada de Segurança contra Calote Cego)
        if (Math.abs(saldoRestante) > 0.05) {
            return toast.error(`Feche o Caixa! Faltam R$ ${saldoRestante.toFixed(2)} para registrar (ou sobrou R$).`);
        }

        // Verifica Divergência do original?
        // O Pedido original tem fields (id_forma_pagamento) mas a API Mobile tem as Formas de Entrega.
        // O sistema pede pro motorista marcar um switch manual se ele notou que a forma mudou.
        setStep(4);
    };

    // Submissão
    const capturarGPS = () => {
        if (!navigator.geolocation) {
            toast.error('Geolocalização não suportada no seu celular/browser.');
            return setGpsCoords('0,0'); // Bypass se for pc desktop sem modulo
        }

        setCapturingGps(true);
        navigator.geolocation.getCurrentPosition(
            (position) => {
                setGpsCoords(`${position.coords.latitude},${position.coords.longitude}`);
                setCapturingGps(false);
                toast.success('Ponto Localizado!');
            },
            (err) => {
                console.warn(err);
                if (err.code === 1) toast.error('Ative o GPS do celular!');
                else toast.error('Sinal de GPS Fraco.');
                setCapturingGps(false);
                // Permite seguir sem GPS rigoroso no pior caso? Melhor botar um dummy se falhar por timeout longo
                setGpsCoords('FalhaSinal');
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
    };

    // Pedido ESPECIAL pago com Pix comum (chave/QR fora do Asaas) vira pedido normal pendente de NF-e.
    // MESMA regra do backend (inadimplenciaService.classificarFormaApontada): nome sem acento/caixa;
    // boleto primeiro; dinheiro/espécie antes de pix; "pix asaas ... estornado" não é Pix.
    // Não conta o PIX Asaas confirmado (aviso próprio no modal do QR) nem linha de responsável.
    const ehPixComum = (p) => {
        if (p._cobrancaAsaasId || linhaAceitaResponsavel(p)) return false;
        const n = String(formasDisp.find(f => f._selectId === p._selectId)?.nome || '')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
        if (!n) return false;
        if (n.includes('boleto')) return false;
        if (n.includes('dinheiro') || n.includes('especie')) return false;
        if (n.includes('pix asaas') && n.includes('estornado')) return false;
        return n.includes('pix');
    };
    const vaiVirarNota = !!pedido.especial && statusFinal !== 'DEVOLVIDO' && pagamentos.some(ehPixComum);

    const AvisoPixViraNota = () => (
        <div className="bg-red-50 border-2 border-red-600 rounded-xl p-3.5 text-left" data-testid="aviso-pix-nota">
            <p className="flex items-center gap-2 font-bold text-red-800 text-sm">
                <AlertTriangle className="h-5 w-5 shrink-0" /> Este pedido vai virar pedido com NOTA FISCAL
            </p>
            <p className="text-xs text-red-900 mt-1.5">
                Pedido ESPECIAL pago com Pix é <b>convertido em pedido normal</b> e o escritório emite a NF-e.
                Se o cliente não quiser nota, receba em dinheiro.
            </p>
        </div>
    );

    const handleFinalizar = async (confirmado = false) => {
        if (!gpsCoords) return toast.error('Aperte no botão para obter sua Localização Geográfica da Entrega (Obrigatório).');
        if (vaiVirarNota && confirmado !== true) { setConfirmaConversao(true); return; }
        if (enviandoRef.current) return;
        enviandoRef.current = true;
        setConfirmaConversao(false);

        try {
            setSubmitting(true);

            // Formatando o Payload
            const payload = {
                statusEntrega: statusFinal,
                gpsEntrega: gpsCoords,
                divergenciaPagamento: divergencia,
                motivoDevolucao: motivoDevolucao.trim() || null,
                pagamentos: [],
                itensDevolvidos: []
            };

            if (statusFinal !== 'DEVOLVIDO') {
                payload.pagamentos = pagamentos.map(p => {
                    // PIX Asaas confirmado pelo banco: vai com o vínculo da cobrança
                    if (p._cobrancaAsaasId) {
                        return {
                            formaPagamentoEntregaId: null,
                            formaPagamentoNome: 'PIX Asaas',
                            valor: p.valor,
                            responsavelPapel: null,
                            vendedorResponsavelId: null,
                            cobrancaAsaasId: p._cobrancaAsaasId
                        };
                    }
                    const formaConfig = formasDisp.find(f => f._selectId === p._selectId);
                    // Papel EXPLÍCITO, escolhido pelo motorista. MOTORISTA → o servidor usa
                    // o usuário logado (id do payload é ignorado); ESCRITORIO → sem pessoa;
                    // VENDEDOR → a pessoa escolhida na lista (só ativos).
                    const papel = papelDaLinha(p);
                    return {
                        formaPagamentoEntregaId: formaConfig?.formaPagamentoEntregaId || null,
                        formaPagamentoNome: formaConfig?.nome || p._selectId,
                        valor: p.valor,
                        responsavelPapel: papel,
                        vendedorResponsavelId: papel === 'VENDEDOR' ? p._vendedorId : null
                    };
                });
            }

            if (statusFinal === 'ENTREGUE_PARCIAL') {
                payload.itensDevolvidos = itensDevolvidos
                    .filter(i => i.quantidadeDevolvida > 0)
                    .map(i => ({
                        produtoId: i.produtoId,
                        quantidade: i.quantidadeDevolvida,
                        valorBaseItem: i.valorBaseItem
                    }));
            }

            // Manda pro Cloud
            const respConcluir = await entregasService.concluirEntrega(pedido.id, payload);

            if (respConcluir?.convertido?.numeroNovo != null) {
                toast.success(`Pedido virou #${respConcluir.convertido.numeroNovo} — o escritório emite a NF-e.`);
            }

            // Entrega concluída longe do ponto do cliente (ou cliente sem ponto):
            // pergunta se o motorista está na porta — resposta corrige o cadastro.
            if (respConcluir?.gps?.perguntarNaPorta && respConcluir?.gps?.clienteUuid) {
                setNaPortaInfo({ ...respConcluir.gps, ponto: gpsCoords });
                return; // onSuccess sai quando o modal da pergunta fechar
            }

            // Aciona o painel anterior p/ sumir
            onSuccess();
        } catch (error) {
            const msgErro = String(error.response?.data?.error || '');
            if (error.response?.status === 400) {
                // 2ª conclusão simultânea (corrida): o backend já registrou a 1ª — trata como sucesso
                if (msgErro.includes('acabou de ser registrada')) {
                    toast('Entrega já registrada.', { icon: 'ℹ️' });
                    onSuccess();
                    return;
                }
                // Pedido que OUTRO usuário já finalizou (pode ter sido DEVOLVIDO): nada foi registrado
                // agora — avisa o status real e só recarrega a lista (sem fluxo de sucesso).
                const m = msgErro.match(/já foi finalizado anteriormente como\s+([A-Z_]+)/);
                if (m) {
                    toast(`Esta entrega já tinha sido finalizada como ${m[1]}.`, { icon: 'ℹ️', duration: 6000 });
                    onSuccess();
                    return;
                }
            }
            enviandoRef.current = false; // libera só no erro (no sucesso o modal sai de cena)
            toast.error(error.response?.data?.error || 'Erro Crítico no fechamento do caixa.');
        } finally {
            setSubmitting(false);
        }
    };

    // Descrição legível da condição de pagamento do pedido
    const descricaoCondicao = pedido.nomeCondicaoPagamento
        || (pedido.tipoPagamento ? `${pedido.tipoPagamento}${pedido.intervaloDias ? ` ${pedido.qtdParcelas || 1}x de ${pedido.intervaloDias}d` : ''}` : null);

    return (
        <>
        {confirmaConversao && (
            <div className="fixed inset-0 z-[70] bg-black/60 flex items-end sm:items-center justify-center p-3" data-testid="confirma-conversao">
                <div className="bg-white rounded-2xl w-full max-w-sm p-4 space-y-3 shadow-xl">
                    <AvisoPixViraNota />
                    <p className="text-xs text-gray-700">A conversão em nota fiscal <b>não pode ser desfeita</b>. Confirma o recebimento em Pix?</p>
                    <div className="flex gap-2">
                        <button onClick={() => setConfirmaConversao(false)} className="flex-1 min-h-[44px] rounded-full border border-gray-300 text-sm font-bold text-gray-700 bg-white active:bg-gray-100">Voltar e trocar a forma</button>
                        <button onClick={() => handleFinalizar(true)} disabled={submitting} className="flex-1 min-h-[44px] rounded-full text-sm font-bold text-white bg-red-600 active:bg-red-700 disabled:opacity-50">{submitting ? 'Enviando...' : 'Confirmar Pix'}</button>
                    </div>
                </div>
            </div>
        )}
        {naPortaInfo && (
            <NaPortaGpsModal
                clienteUuid={naPortaInfo.clienteUuid}
                clienteNome={textoRazaoFantasia(pedido.cliente, 'o cliente')}
                distanciaM={naPortaInfo.distanciaM}
                status={naPortaInfo.status}
                ponto={naPortaInfo.ponto}
                pedidoId={pedido.id}
                onFechar={() => { setNaPortaInfo(null); onSuccess(); }}
            />
        )}
        {!pedido.cliente?.Ponto_GPS && !foraDoCadastro(pedido.localEntrega) && !alertaGpsDismissed && (
            <AlertaGpsFaltante
                nomeCliente={textoRazaoFantasia(pedido.cliente, '')}
                onAbrirClientePopup={() => { setAlertaGpsDismissed(true); setShowClientePopupGps(true); }}
                onContinuar={() => setAlertaGpsDismissed(true)}
            />
        )}
        {showClientePopupGps && pedido.cliente && (
            <ClientePopup
                cliente={pedido.cliente}
                onClose={() => setShowClientePopupGps(false)}
                onAtualizado={() => setShowClientePopupGps(false)}
            />
        )}
        {showPixModal && (
            <PixAsaasModal
                pedido={pedido}
                valorSugerido={pixSugerido}
                valorMaximo={pixSugerido}
                onRecebido={handlePixRecebido}
                onClose={() => setShowPixModal(false)}
            />
        )}
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900 bg-opacity-95 p-2">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg h-[90vh] flex flex-col overflow-hidden relative">

                {/* Cabeçalho */}
                <div className="px-4 py-4 border-b border-gray-100 flex items-center justify-between bg-house text-white rounded-t-xl">
                    <div className="flex flex-col flex-1 min-w-0">
                        <span className="text-xs uppercase font-bold text-white/60 tracking-wider">Check-in de Doca</span>
                        <h3 className="text-lg font-bold break-words leading-tight">{nomeSaida(pedido.cliente).principal}</h3>
                        {nomeSaida(pedido.cliente).secundario && (
                            <p className="text-sm font-semibold text-white/90 break-words leading-tight">{nomeSaida(pedido.cliente).secundario}</p>
                        )}
                        <p className="text-xs text-white/70 font-mono">Ped #{pedido.numero || 'X'} / Emb: #{pedido.embarque?.numero}</p>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                            <span className="text-sm font-black text-white">R$ {pedido.itens.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0).toFixed(2)}</span>
                            {descricaoCondicao && (
                                <span className="text-[10px] bg-white/15 text-white/90 px-2 py-0.5 rounded-full font-bold">{descricaoCondicao}</span>
                            )}
                        </div>
                        {(pedido.vendedor || pedido.usuarioLancamento) && (
                            <p className="text-[10px] text-white/60 mt-0.5 truncate">
                                {pedido.vendedor && <>Vend: {pedido.vendedor.nome}</>}
                                {pedido.vendedor && pedido.usuarioLancamento && ' · '}
                                {pedido.usuarioLancamento && <>Lanç: {pedido.usuarioLancamento.nome}</>}
                            </p>
                        )}
                    </div>
                    <button onClick={onClose} className="p-2 ml-2 bg-white/15 hover:bg-white/25 rounded-full text-white">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                {/* STEPS INDICATOR */}
                <div className="flex border-b border-gray-100">
                    <div className={`flex-1 h-1 ${step >= 1 ? 'bg-primary' : 'bg-gray-200'}`}></div>
                    <div className={`flex-1 h-1 ${step >= 2 ? 'bg-primary' : 'bg-gray-200'}`}></div>
                    <div className={`flex-1 h-1 ${step >= 3 ? 'bg-primary' : 'bg-gray-200'}`}></div>
                    <div className={`flex-1 h-1 ${step >= 4 ? 'bg-primary' : 'bg-gray-200'}`}></div>
                </div>

                {/* Cliente em atraso: aviso amarelo, informativo, em TODAS as etapas
                    (a etapa de pagamentos é pulada em condição fixa, ex.: Boleto 7 dias) */}
                {motoristaVeAtraso && situacaoInad?.inadimplente && (
                    <div data-faixa-motorista-atraso className="bg-amber-50 border-b border-amber-300 px-4 py-2.5 flex items-start gap-2 text-amber-900">
                        <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                        <p className="text-sm font-medium leading-snug">
                            Este cliente tem {Number(situacaoInad.totalVencido).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em atraso
                            {situacaoInad.parcelasVencidas != null ? ` (${situacaoInad.parcelasVencidas} ${Number(situacaoInad.parcelasVencidas) === 1 ? 'parcela' : 'parcelas'})` : ''}.
                            {' '}Ofereça receber agora.
                        </p>
                    </div>
                )}

                <div className="flex-1 overflow-y-auto bg-gray-50 flex flex-col relative">

                    {/* =========== STEP 1: STATUS DA ENTREGA =========== */}
                    {step === 1 && (
                        <div className="p-6 space-y-4 animate-in fade-in slide-in-from-right-4">
                            <h4 className="text-xl font-bold text-gray-800 text-center mb-6">O que aconteceu no cliente?</h4>

                            <button
                                onClick={() => handleSelectStatus('ENTREGUE')}
                                className="w-full flex items-center p-4 bg-white border-2 border-green-200 hover:border-green-500 rounded-xl shadow-sm transition-all focus:outline-none"
                            >
                                <CheckCircle className="h-8 w-8 text-green-500 mr-4 flex-shrink-0" />
                                <div className="text-left">
                                    <h5 className="font-bold text-green-800 text-lg">Entregou Tudo! (100%)</h5>
                                    <p className="text-xs text-gray-500 leading-tight mt-1">Nenhum produto rejeitado. Vai p/ Acerto de Contas ($).</p>
                                </div>
                            </button>

                            <button
                                onClick={() => regrasCondicao.permiteDevolucaoParcial ? handleSelectStatus('ENTREGUE_PARCIAL') : toast.error('Esta condição de pagamento não permite devolução parcial.')}
                                className={`w-full flex items-center p-4 bg-white border-2 rounded-xl shadow-sm transition-all focus:outline-none ${regrasCondicao.permiteDevolucaoParcial ? 'border-amber-200 hover:border-amber-500' : 'border-gray-200 opacity-50 cursor-not-allowed'}`}
                            >
                                <Package className={`h-8 w-8 mr-4 flex-shrink-0 ${regrasCondicao.permiteDevolucaoParcial ? 'text-amber-500' : 'text-gray-400'}`} />
                                <div className="text-left">
                                    <h5 className={`font-bold text-lg ${regrasCondicao.permiteDevolucaoParcial ? 'text-amber-800' : 'text-gray-400'}`}>Entregou Parcial</h5>
                                    <p className="text-xs text-gray-500 leading-tight mt-1">
                                        {regrasCondicao.permiteDevolucaoParcial ? 'Cliente não quis 1 ou mais caixas. Abrirei o Carrinho Reverso.' : 'Bloqueado para esta condição de pagamento.'}
                                    </p>
                                </div>
                            </button>

                            <button
                                onClick={() => regrasCondicao.permiteDevolucaoTotal ? handleSelectStatus('DEVOLVIDO') : toast.error('Esta condição de pagamento não permite devolução total.')}
                                className={`w-full flex items-center p-4 bg-white border-2 rounded-xl shadow-sm transition-all focus:outline-none mt-8 ${regrasCondicao.permiteDevolucaoTotal ? 'border-red-200 hover:border-red-500' : 'border-gray-200 opacity-50 cursor-not-allowed'}`}
                            >
                                <ArrowRight className={`h-8 w-8 mr-4 flex-shrink-0 transform rotate-180 ${regrasCondicao.permiteDevolucaoTotal ? 'text-red-500' : 'text-gray-400'}`} />
                                <div className="text-left">
                                    <h5 className={`font-bold text-lg ${regrasCondicao.permiteDevolucaoTotal ? 'text-red-800' : 'text-gray-400'}`}>Voltou Tudo. Rejeitou.</h5>
                                    <p className="text-xs text-gray-500 leading-tight mt-1">
                                        {regrasCondicao.permiteDevolucaoTotal ? 'A loja estava fechada ou ele descartou todo o pedido.' : 'Bloqueado para esta condição de pagamento.'}
                                    </p>
                                </div>
                            </button>
                        </div>
                    )}


                    {/* =========== STEP 2: CARRINHO REVERSO (PARCIAL) =========== */}
                    {step === 2 && (
                        <div className="flex flex-col h-full animate-in fade-in slide-in-from-right-4">
                            <div className="p-4 bg-amber-50 border-b border-amber-200 px-6">
                                <h4 className="font-bold text-amber-800 flex items-center">
                                    <Package className="h-5 w-5 mr-2" /> Devoluções / Faltas
                                </h4>
                                <p className="text-xs text-amber-700 mt-1">Marque a quantidade e quais caixas estão voltando com você no caminhão. O valor Devedor será arrumado sozinho.</p>
                            </div>

                            <div className="flex-1 overflow-y-auto space-y-2 p-4">
                                {itensDevolvidos.map((item, index) => (
                                    <div key={item.produtoId} className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm flex items-center justify-between">
                                        <div className="flex-1 pr-2">
                                            <p className="text-sm font-bold text-gray-800 leading-tight">{item.nomeProduto}</p>
                                            <p className="text-xs text-gray-500">Tinha {item.maximo} original(is) na Nota.</p>
                                        </div>

                                        <div className="flex items-center space-x-3 bg-gray-100 p-1 rounded-lg">
                                            <button
                                                onClick={() => handleDecrementDevolucao(index)}
                                                className="w-8 h-8 rounded-md bg-white text-gray-700 font-bold shadow-sm active:bg-gray-200"
                                            >-</button>
                                            <span className="font-bold text-red-600 w-6 text-center">{item.quantidadeDevolvida}</span>
                                            <button
                                                onClick={() => handleIncrementDevolucao(index)}
                                                disabled={item.quantidadeDevolvida >= item.maximo}
                                                className="w-8 h-8 rounded-md bg-white text-gray-700 font-bold shadow-sm active:bg-gray-200 disabled:opacity-30"
                                            >+</button>
                                        </div>
                                    </div>
                                ))}

                                {/* Campo de Motivo da Devolução Parcial */}
                                <MotivoInput motivo={motivoDevolucao} setMotivo={setMotivoDevolucao} gravandoVoz={gravandoVoz} setGravandoVoz={setGravandoVoz} recognitionRef={recognitionRef} />
                            </div>

                            <div className="p-4 bg-white border-t border-gray-200 px-6">
                                <div className="flex justify-between items-center mb-3">
                                    <span className="text-sm font-bold text-gray-600">Peças Riscadas NF:</span>
                                    <span className="text-xl font-bold text-red-600">
                                        {itensDevolvidos.reduce((acc, i) => acc + i.quantidadeDevolvida, 0)} Voltas
                                    </span>
                                </div>
                                <div className="flex space-x-3">
                                    <button onClick={() => setStep(1)} className="flex-1 py-3 text-sm font-bold text-gray-600 bg-gray-100 rounded-xl active:bg-gray-200">Voltar</button>
                                    <button onClick={avancarParaCaixa} className="flex-[2] py-3 text-sm font-bold text-white bg-primary rounded-xl active:bg-primaryDark shadow-md">Ir para Cobrança</button>
                                </div>
                            </div>
                        </div>
                    )}


                    {/* =========== STEP 3: CAIXA / PAGAMENTOS =========== */}
                    {step === 3 && (
                        <div className="flex flex-col h-full animate-in fade-in slide-in-from-right-4 bg-gray-50">
                            {/* Header Resumo Matemático */}
                            <div className="bg-house text-white p-6 shadow-md z-10">
                                <div className="flex justify-between items-end">
                                    <div>
                                        <p className="text-white/60 text-xs font-bold uppercase tracking-wider mb-1">A Receber Líquido</p>
                                        <h2 className="text-4xl font-black tracking-tighter">
                                            R$ {saldoLiquidoDevedor.toFixed(2)}
                                        </h2>
                                        {totalDescontoDevolucao > 0 && (
                                            <p className="text-white/70 text-xs mt-1">(Desconto R$ {totalDescontoDevolucao.toFixed(2)} por devolução acatado)</p>
                                        )}
                                    </div>
                                    <div className="text-right">
                                        <p className="text-white/60 text-[10px] font-bold uppercase mb-1">Saldo a Registrar</p>
                                        <h3 className={`text-xl font-bold ${saldoRestante < 0 ? 'text-red-300' : saldoRestante === 0 ? 'text-green-300' : 'text-white'}`}>
                                            R$ {saldoRestante.toFixed(2)}
                                        </h3>
                                    </div>
                                </div>
                            </div>

                            <div className="flex-1 overflow-y-auto p-4 space-y-4">

                                {/* Condição prevista no pedido */}
                                {descricaoCondicao && (
                                    <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-2.5 flex items-center gap-2">
                                        <DollarSign className="h-4 w-4 text-blue-500 shrink-0" />
                                        <div>
                                            <span className="text-[10px] font-bold text-blue-500 uppercase tracking-wide">Previsto no Pedido</span>
                                            <p className="text-sm font-bold text-primaryDark">{descricaoCondicao}</p>
                                        </div>
                                    </div>
                                )}

                                {/* Linha informativa de Devolução (quando parcial) */}
                                {totalDescontoDevolucao > 0 && (
                                    <div className="bg-orange-50 border border-orange-200 rounded-xl px-4 py-2.5 flex items-center justify-between">
                                        <div className="flex items-center gap-2">
                                            <Package className="h-4 w-4 text-orange-500 shrink-0" />
                                            <div>
                                                <span className="text-[10px] font-bold text-orange-500 uppercase tracking-wide">Devolução de Mercadoria</span>
                                                <p className="text-xs text-orange-700">Itens retornados ao estoque</p>
                                            </div>
                                        </div>
                                        <span className="text-base font-black text-orange-700">- R$ {totalDescontoDevolucao.toFixed(2)}</span>
                                    </div>
                                )}

                                {pagamentos.length === 0 ? (
                                    <div className="text-center py-10 opacity-70">
                                        <DollarSign className="h-10 w-10 text-gray-400 mx-auto mb-2" />
                                        <p className="text-gray-600 font-medium">Nenhum pagamento registrado.</p>
                                        <p className="text-xs text-gray-400">Pressione + para apontar como ele pagou.</p>
                                    </div>
                                ) : (
                                    pagamentos.map((pg, index) => pg._cobrancaAsaasId ? (
                                        /* PIX Asaas confirmado pelo banco — linha travada (estorno só pelo escritório) */
                                        <div key={pg.idLocal} className="bg-green-50 p-4 rounded-xl border border-green-200 flex items-center justify-between">
                                            <div className="flex items-center gap-3">
                                                <CheckCircle className="h-7 w-7 text-green-600 shrink-0" />
                                                <div>
                                                    <p className="text-sm font-bold text-green-800">PIX Asaas</p>
                                                    <p className="text-[10px] text-green-700 font-bold uppercase tracking-wide">Confirmado pelo banco</p>
                                                </div>
                                            </div>
                                            <span className="text-xl font-black font-mono text-green-700">R$ {Number(pg.valor).toFixed(2)}</span>
                                        </div>
                                    ) : (
                                        <div key={pg.idLocal} className="bg-white p-4 rounded-xl shadow-sm border border-gray-200 relative">
                                            <button onClick={() => handleRemovePagamento(pg.idLocal)} className="absolute top-3 right-3 text-red-400 hover:text-red-600 transform active:scale-95">
                                                <Trash2 className="h-5 w-5" />
                                            </button>

                                            <div className="mb-3 pr-8">
                                                <label className="text-[10px] uppercase font-bold text-gray-500 tracking-wide">Como pagou?</label>
                                                <select
                                                    className="w-full mt-1 border-b-2 border-gray-300 focus:border-primary bg-transparent py-1 text-sm font-bold text-gray-800 focus:outline-none"
                                                    value={pg._selectId}
                                                    onChange={(e) => trocarForma(pg.idLocal, e.target.value)}
                                                >
                                                    {pg._selectId === '' && <option value="">— Escolha a forma —</option>}
                                                    {['Condições de Pagamento', 'Formas de Entrega'].map(grupo => {
                                                        const jaUsados = pagamentos.filter(p => p.idLocal !== pg.idLocal).map(p => p._selectId);
                                                        const itens = formasDisp.filter(f => f._grupo === grupo && !jaUsados.includes(f._selectId));
                                                        if (itens.length === 0) return null;
                                                        return (
                                                            <optgroup key={grupo} label={grupo}>
                                                                {itens.map(f => (
                                                                    <option key={f._selectId} value={f._selectId}>
                                                                        {f.nome}{f.descricao ? ` (${f.descricao})` : ''}
                                                                    </option>
                                                                ))}
                                                            </optgroup>
                                                        );
                                                    })}
                                                </select>
                                            </div>

                                            <div>
                                                <label className="text-[10px] uppercase font-bold text-gray-500 tracking-wide">Valor Recebido (R$)</label>
                                                <CampoNumero
                                                    step="0.01"
                                                    min="0.01"
                                                    className="w-full mt-1 border-b-2 border-mint focus:border-primary bg-mint/40 font-mono text-xl py-2 px-2 text-primaryDark rounded font-bold outline-none"
                                                    value={pg.valor}
                                                    onChange={(e) => updatePagamento(pg.idLocal, 'valor', e.target.value)}
                                                />
                                            </div>

                                            {/* QUEM VAI COBRAR — só aparece na forma que não entra dinheiro agora.
                                                Três toques possíveis, com "Eu" já marcado (caso comum). */}
                                            {linhaAceitaResponsavel(pg) && (() => {
                                                const papel = papelDaLinha(pg);
                                                const opcoes = [
                                                    { valor: 'MOTORISTA', texto: 'Eu mesmo', ativa: true },
                                                    { valor: 'ESCRITORIO', texto: 'Escritório', ativa: true },
                                                    { valor: 'VENDEDOR', texto: 'Vendedor', ativa: podeEscolherVendedor }
                                                ];
                                                return (
                                                    <div className="mt-4 pt-3 border-t border-gray-100">
                                                        <label className="text-[10px] uppercase font-bold text-gray-500 tracking-wide">
                                                            Quem vai cobrar este valor?
                                                        </label>
                                                        <div className="grid grid-cols-3 gap-2 mt-2">
                                                            {opcoes.map(op => (
                                                                <button
                                                                    key={op.valor}
                                                                    type="button"
                                                                    disabled={!op.ativa}
                                                                    onClick={() => escolherPapel(pg.idLocal, op.valor)}
                                                                    className={`min-h-[44px] px-2 py-2 rounded-full text-xs font-bold border transition-colors ${papel === op.valor
                                                                        ? 'bg-primary border-primary text-white shadow-sm'
                                                                        : !op.ativa
                                                                            ? 'bg-gray-100 border-gray-200 text-gray-400'
                                                                            : 'bg-white border-gray-300 text-gray-700 active:bg-gray-100'}`}
                                                                >
                                                                    {op.texto}
                                                                </button>
                                                            ))}
                                                        </div>

                                                        {/* A lista de vendedores não veio (4G ruim na porta do cliente).
                                                            "Eu mesmo" e "Escritório" continuam funcionando — ele NUNCA
                                                            fica sem caminho — e dá para tentar de novo sem sair daqui. */}
                                                        {!podeEscolherVendedor && (
                                                            <div className="mt-2 flex items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                                                                <p className="text-xs text-amber-800">
                                                                    {vendedoresStatus === 'carregando'
                                                                        ? 'Carregando a lista de vendedores...'
                                                                        : 'Sem conexão para carregar a lista de vendedores. Use "Eu mesmo" ou "Escritório" — o escritório corrige depois.'}
                                                                </p>
                                                                {vendedoresStatus === 'erro' && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={carregarVendedores}
                                                                        className="shrink-0 min-h-[44px] px-3 rounded-full text-xs font-bold bg-white border border-amber-300 text-amber-800 active:bg-amber-100"
                                                                    >
                                                                        Tentar de novo
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}

                                                        {papel === 'VENDEDOR' && (
                                                            <div className="mt-3">
                                                                <label className="text-[10px] uppercase font-bold text-gray-500 tracking-wide">
                                                                    Qual vendedor?
                                                                </label>
                                                                <SelectBusca
                                                                    className="w-full mt-1"
                                                                    value={pg._vendedorId || ''}
                                                                    onChange={(e) => updatePagamento(pg.idLocal, '_vendedorId', e.target.value || null)}
                                                                >
                                                                    <option value="">Escolha o vendedor...</option>
                                                                    {vendedoresAtivos.map(v => (
                                                                        <option key={v.id} value={v.id}>{v.nome}</option>
                                                                    ))}
                                                                </SelectBusca>
                                                                {!pg._vendedorId && (
                                                                    <p className="text-xs font-semibold text-red-600 mt-1">
                                                                        Escolha o vendedor para poder finalizar.
                                                                    </p>
                                                                )}
                                                            </div>
                                                        )}

                                                        {/* O que vai ser gravado, em português — o motorista confere na hora */}
                                                        <p className="text-xs text-gray-600 mt-2">
                                                            {papel === 'MOTORISTA' && `Fica no seu nome${user?.nome ? ` (${user.nome})` : ''} para cobrar depois.`}
                                                            {papel === 'ESCRITORIO' && 'Fica com o escritório para cobrar depois.'}
                                                            {papel === 'VENDEDOR' && (nomeVendedorDaLinha(pg)
                                                                ? `Fica no nome de ${nomeVendedorDaLinha(pg)} para cobrar depois.`
                                                                : 'Escolha o vendedor que fica responsável.')}
                                                        </p>
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    ))
                                )}

                                {vaiVirarNota && <AvisoPixViraNota />}

                                {/* Cobrar via PIX com QR Code (Asaas) — confirmação bancária na hora */}
                                {asaasDisponivel && pixSugerido > 0.01 && (
                                    <button
                                        onClick={() => setShowPixModal(true)}
                                        className="w-full py-4 bg-primary hover:bg-primaryDark active:bg-primaryDark text-white font-bold rounded-xl flex items-center justify-center gap-2 shadow-md"
                                    >
                                        <QrCode className="h-5 w-5" /> Receber com PIX (QR Code)
                                    </button>
                                )}

                                {saldoRestante > 0.01 && (
                                    <button
                                        onClick={handleAddPagamento}
                                        className="w-full py-4 border-2 border-dashed border-primary/40 text-primary font-bold rounded-xl flex items-center justify-center hover:bg-mint/30 active:bg-mint/60 transition-colors"
                                    >
                                        <Plus className="h-5 w-5 mr-1" /> Adicionar Forma de Pagamento
                                    </button>
                                )}

                                <div className="mt-6 bg-amber-50 rounded-xl p-4 border border-amber-200">
                                    <label className="flex items-start cursor-pointer">
                                        <input
                                            type="checkbox"
                                            className="mt-1 h-5 w-5 text-amber-600 rounded border-gray-300 focus:ring-amber-500"
                                            checked={divergencia}
                                            onChange={(e) => setDivergencia(e.target.checked)}
                                        />
                                        <div className="ml-3">
                                            <span className="text-sm font-bold text-amber-900">Mudar a Previsão Original do Pedido?</span>
                                            <p className="text-[10px] text-amber-700 mt-1 leading-tight">Marque aqui se o cliente havia combinado de pagar Prazo Boleto, mas no guichê pegou e te pagou em PIX por exemplo (Alerte o Administrativo).</p>
                                        </div>
                                    </label>
                                </div>
                            </div>

                            <div className="p-4 bg-white border-t border-gray-200 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]">
                                <div className="flex space-x-3">
                                    <button onClick={() => statusFinal === 'ENTREGUE_PARCIAL' ? setStep(2) : setStep(1)} className="flex-1 py-3 text-sm font-bold text-gray-600 bg-gray-100 rounded-xl active:bg-gray-200">
                                        Voltar
                                    </button>
                                    <button
                                        onClick={avancarParaGPS}
                                        className={`flex-[2] py-3 text-sm font-bold text-white rounded-xl shadow-md transition-all ${saldoRestante === 0 ? 'bg-green-600 active:bg-green-700 cursor-pointer animate-pulse' : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                            }`}
                                    >
                                        {saldoRestante === 0 ? 'Bateu! Ir p/ Concluir' : 'Arrume os Valores!'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}


                    {/* =========== STEP 4: GEOLOCALIZAÇÃO E ENVIO FINAL =========== */}
                    {step === 4 && (
                        <div className="flex flex-col h-full animate-in fade-in slide-in-from-right-4">
                            <div className="p-6 bg-white flex-1 flex flex-col items-center justify-center text-center space-y-6">
                                <div className="bg-mint w-24 h-24 rounded-full flex items-center justify-center">
                                    <Navigation className="h-10 w-10 text-primary" />
                                </div>
                                <div>
                                    <h4 className="text-2xl font-black text-gray-800">Verificação Final GPS</h4>
                                    <p className="text-sm text-gray-500 mt-2 px-6">
                                        O Sistema Logístico Hardt requer que você dispare um "Localizador de Trajeto" neste momento de frente ao estabelecimento.
                                    </p>
                                </div>
                                <div className="w-full">
                                    {gpsCoords ? (
                                        <div className="bg-green-50 border border-green-200 p-4 rounded-xl flex items-center justify-center text-green-700 font-mono text-xs font-bold shadow-sm">
                                            <CheckCircle className="h-4 w-4 mr-2" /> Geo Capturado: {gpsCoords}
                                        </div>
                                    ) : (
                                        <button onClick={capturarGPS} disabled={capturingGps} className="w-full bg-mint text-primaryDark font-bold py-4 rounded-xl border border-primary/30 flex items-center justify-center active:bg-mint/70 transition-colors shadow-sm">
                                            {capturingGps ? 'Pescando Satélites...' : '1. Obter Localização Exata (MAPS)'}
                                        </button>
                                    )}
                                </div>
                            </div>
                            {vaiVirarNota && <div className="px-4 pb-3 bg-white"><AvisoPixViraNota /></div>}
                            <div className="p-4 bg-gray-50 border-t border-gray-200">
                                <div className="flex space-x-3">
                                    <button onClick={() => statusFinal === 'DEVOLVIDO' ? setStep(5) : isCondicaoFixa() ? (statusFinal === 'ENTREGUE_PARCIAL' ? setStep(2) : setStep(1)) : setStep(3)} className="w-1/3 py-4 text-sm font-bold text-gray-600 bg-white border border-gray-300 rounded-xl active:bg-gray-100">Voltar</button>
                                    <button onClick={() => handleFinalizar()} disabled={submitting || !gpsCoords} className="w-2/3 py-4 text-lg font-black text-white bg-green-500 rounded-xl flex items-center justify-center active:bg-green-600 shadow-xl disabled:opacity-50 disabled:bg-gray-400 disabled:shadow-none transition-all">
                                        {submitting ? 'Transmitindo...' : '2. FINALIZAR Rota'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}


                    {/* =========== STEP 5: MOTIVO DA DEVOLUÇÃO TOTAL =========== */}
                    {step === 5 && (
                        <div className="flex flex-col h-full animate-in fade-in slide-in-from-right-4">
                            <div className="p-5 bg-red-50 border-b border-red-200">
                                <h4 className="font-bold text-red-800 text-lg flex items-center gap-2">
                                    <ArrowRight className="h-5 w-5 transform rotate-180" /> Devolução Total
                                </h4>
                                <p className="text-xs text-red-700 mt-1">Informe o motivo pelo qual o pedido não foi entregue. Você pode digitar ou usar o microfone.</p>
                            </div>
                            <div className="flex-1 p-5">
                                <MotivoInput motivo={motivoDevolucao} setMotivo={setMotivoDevolucao} gravandoVoz={gravandoVoz} setGravandoVoz={setGravandoVoz} recognitionRef={recognitionRef} />
                            </div>
                            <div className="p-4 bg-white border-t border-gray-200">
                                <div className="flex space-x-3">
                                    <button onClick={() => setStep(1)} className="flex-1 py-3 text-sm font-bold text-gray-600 bg-gray-100 rounded-xl active:bg-gray-200">Voltar</button>
                                    <button
                                        onClick={() => {
                                            if (!motivoDevolucao.trim()) return toast.error('Informe o motivo da devolução.');
                                            setStep(4);
                                        }}
                                        className="flex-[2] py-3 text-sm font-bold text-white bg-red-600 rounded-xl active:bg-red-700 shadow-md"
                                    >
                                        Ir para Finalização
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
        </>
    );
};

// Componente auxiliar: Campo de Motivo com Microfone
const MotivoInput = ({ motivo, setMotivo, gravandoVoz, setGravandoVoz, recognitionRef }) => {
    const iniciarGravacao = () => {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) return toast.error('Reconhecimento de voz não suportado neste dispositivo.');
        const recognition = new SpeechRecognition();
        recognition.lang = 'pt-BR';
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        recognition.onresult = (event) => {
            const transcript = event.results[0][0].transcript;
            setMotivo(prev => prev ? prev + ' ' + transcript : transcript);
            setGravandoVoz(false);
        };
        recognition.onerror = () => setGravandoVoz(false);
        recognition.onend = () => setGravandoVoz(false);
        recognitionRef.current = recognition;
        recognition.start();
        setGravandoVoz(true);
    };

    const pararGravacao = () => {
        if (recognitionRef.current) recognitionRef.current.stop();
        setGravandoVoz(false);
    };

    return (
        <div className="bg-white border-2 border-orange-200 rounded-xl p-4 mt-2">
            <div className="flex items-center gap-2 mb-2">
                <MessageSquare className="h-4 w-4 text-orange-500" />
                <span className="text-xs font-bold text-orange-700 uppercase tracking-wide">Motivo da Devolução *</span>
            </div>
            <textarea
                className="w-full text-sm text-gray-800 bg-orange-50 border border-orange-100 rounded-lg p-3 min-h-[90px] resize-none focus:outline-none focus:border-primary"
                placeholder="Ex: Cliente não estava, disse que não pediu, produto errado, sem dinheiro..."
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
            />
            <button
                onClick={gravandoVoz ? pararGravacao : iniciarGravacao}
                className={`mt-2 w-full flex items-center justify-center gap-2 py-2.5 rounded-lg font-bold text-sm transition-colors ${gravandoVoz
                    ? 'bg-red-100 text-red-700 border-2 border-red-400 animate-pulse'
                    : 'bg-orange-100 text-orange-700 border border-orange-300 hover:bg-orange-200'
                    }`}
            >
                {gravandoVoz ? <><MicOff className="h-4 w-4" /> Parar Gravação</> : <><Mic className="h-4 w-4" /> Falar pelo Microfone</>}
            </button>
        </div>
    );
};

export default CheckoutEntregaModal;
