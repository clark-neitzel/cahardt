import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import caixaService from '../../services/caixaService';
import { Link, useNavigate } from 'react-router-dom';
import {
    Wallet, Truck, Fuel, Package, CheckCircle, AlertTriangle,
    Lock, Printer, ClipboardCheck, ChevronDown, ChevronUp, ReceiptText, Plus, Undo2, FlaskConical, Edit3, RotateCcw, Home, MapPin, DollarSign, Loader2, RefreshCcw, Ban
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';
import NovaDespesaModal from './NovaDespesaModal';
import VeiculoFicha from '../Veiculos/VeiculoFicha';
import SeloChecklist from '../../components/ChecklistVeiculo/SeloChecklist';
import ModalDevolucao from '../Pedidos/ModalDevolucao';
import CaixaPilulasDia from './CaixaPilulasDia';
import ConferenciaDevolucaoCard from './ConferenciaDevolucaoCard';
import ConferenciaDinheiroCard from './ConferenciaDinheiroCard';
import CobrancasRotaCard from './CobrancasRotaCard';
import { ehLinhaResponsavel as ehLinhaResponsavelUtil } from '../../utils/responsavelCobranca';
import SeloInadimplencia from '../../components/SeloInadimplencia';
import PopupContasEmAberto from '../../components/PopupContasEmAberto';
import useInadimplenciaLote from '../../hooks/useInadimplenciaLote';
import CampoNumero from '../../components/CampoNumero';
import AtendimentosPendentesCaixa from './AtendimentosPendentesCaixa';
import { diaMes } from '../../utils/entregaCaixa';
import NomeClienteSaida, { textoNomeSaida } from '../../components/NomeClienteSaida';

const SESSION_KEY = '@CAHardt:CaixaFiltros';

// Selo de GPS da entrega: só um emoji ao lado do cliente (📍✅ concluída no ponto ·
// 📍❗ concluída longe do ponto cadastrado · 📍➖ sem GPS na hora · 📍❓ cliente sem
// ponto). Tocar mostra o detalhe com a distância.
const fmtDistancia = (m) => m == null ? '' : (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);
// Formata 'YYYY-MM-DD' ou Date em dd/mm sem depender do fuso do navegador
const fmtDataCurtaSemFuso = (data) => {
    if (!data) return '';
    if (typeof data === 'string') {
        const m = data.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[3]}/${m[2]}`;
    }
    const d = new Date(data);
    if (isNaN(d.getTime())) return '';
    return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
// 'dd/mm HH:mm' no fuso de São Paulo (vazio se a data vier ausente/inválida)
const fmtDiaHora = (valor) => {
    if (!valor) return '';
    const d = new Date(valor);
    if (isNaN(d.getTime())) return '';
    const dia = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' });
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
    return `${dia} ${hora}`;
};
const SeloGps = ({ selo }) => {
    if (!selo?.status) return null;
    const noLocal = selo.alvo === 'LOCAL'; // entrega em outra loja/outro endereço: compara com o ponto do LOCAL, não do cadastro
    const mapa = {
        NO_PONTO: { emoji: '📍✅', texto: noLocal ? `Entrega concluída no ponto do local de entrega${selo.distanciaM != null ? ` (a ${fmtDistancia(selo.distanciaM)} do ponto do local)` : ''}.` : `Entrega concluída no ponto do cliente${selo.distanciaM != null ? ` (a ${fmtDistancia(selo.distanciaM)} do cadastro)` : ''}.` },
        FORA: { emoji: '📍❗', texto: noLocal ? `Atenção: entrega concluída a ${fmtDistancia(selo.distanciaM)} do ponto do local de entrega.` : `Atenção: entrega concluída a ${fmtDistancia(selo.distanciaM)} do ponto cadastrado do cliente.` },
        SEM_GPS: { emoji: '📍➖', texto: 'O aparelho do motorista não informou GPS ao concluir esta entrega.' },
        SEM_PONTO: { emoji: '📍❓', texto: noLocal ? 'O local de entrega ainda não tem ponto GPS.' : 'Este cliente ainda não tem ponto GPS cadastrado.' },
    };
    const info = mapa[selo.status];
    if (!info) return null;
    return (
        <button
            type="button"
            onClick={() => toast(info.texto, { duration: 5000, icon: info.emoji.slice(0, 2) })}
            title={info.texto}
            className="text-[13px] leading-none shrink-0"
        >
            {info.emoji}
        </button>
    );
};

// ── Entrega SEM carga (Delivery/balcão) — campos opcionais do GET /caixa/resumo ──
// O selo vem pronto do servidor (`seloEntrega`); entrega de carga não tem nenhum destes campos.
const SeloSemCarga = ({ e }) => e.seloEntrega
    ? <span className="text-[10px] font-bold text-sky-800 bg-sky-100 px-1.5 py-0.5 rounded whitespace-nowrap" data-selo-sem-carga>{e.seloEntrega}</span>
    : null;
// Entrega antiga lançada pelo botão "Lançar no caixa": mostra quem lançou e quando foi entregue
const LancadoDepois = ({ e }) => {
    if (e.origemEntrega !== 'ACERTO' || !e.entregaDireta) return null;
    const { lancadoPorNome, entregueEm } = e.entregaDireta;
    return (
        <div className="text-[11px] font-normal text-gray-600 mt-0.5 break-words">
            Lançado depois{lancadoPorNome ? ` por ${lancadoPorNome}` : ''}{entregueEm ? ` · entregue em ${diaMes(entregueEm)}` : ''}
        </div>
    );
};
const pagoAntesPeloBanco = (e) => !!e.entregaDireta && !(e.pagamentos?.length > 0) && Number(e.entregaDireta.valorJaPago) > 0;
// Devolução registrada fora da entrega do motorista (essa já aparece em `valorDevolvido`)
const devolvidoRegistrado = (e) => (Number(e.valorDevolvido) > 0 ? 0 : Number(e.valorDevolvidoRegistrado || 0));

const STATUS_BADGES = {
    ABERTO: { label: 'Aberto', class: 'bg-green-100 text-green-800' },
    FECHADO: { label: 'Fechado', class: 'bg-yellow-100 text-yellow-800' },
    CONFERIDO: { label: 'Conferido', class: 'bg-blue-100 text-blue-800' },
    // Passos da conferência do dinheiro (só aparecem com a regra ligada)
    A_CONFERIR: { label: 'A conferir', class: 'bg-amber-100 text-amber-700' },
    A_FECHAR: { label: 'A fechar', class: 'bg-mint text-primaryDark' },
    // Devolução registrada no dia ainda esperando conferência no Caixa (estadoDoCaixa)
    DEVOLUCAO_PENDENTE: { label: 'Devolução pendente', class: 'bg-red-100 text-red-800' }
};

// Desde 08/2026 a entrega do pedido especial NÃO quita mais o título — ele nasce em
// aberto e a baixa acontece aqui, na conferência do Caixa. Sem selo, a linha ficava
// "sem nada" e o operador não sabia se já tinha sido tratada.
//
// MAS o selo "A CONFERIR" só pode aparecer quando existe DINHEIRO DE VERDADE a conferir.
// No fiado puro (nada recebido na entrega) e no "fica com o responsável" (Vendedor/
// Escritório responsável), o botão Processar não baixa nada — o resultado sai SEM BAIXA —
// e o selo prometia uma conferência que nunca aconteceria.
//
// Critério de "é responsável" — MESMO do backend
// (recebimentoEntregaService.ehResponsavelPelaCobranca), reaproveitado do ponto único do
// frontend em `utils/responsavelCobranca`. Cada item de `e.pagamentos` (GET /caixa/diario,
// routes/caixa.js) traz `responsavelPapel` (VENDEDOR | ESCRITORIO | MOTORISTA), os campos
// legados e o `responsavelRotulo` já pronto para exibir.
// ⚠️ Não testar os campos crus aqui: linha de MOTORISTA não tem nada de diferente de uma
// de vendedor nos campos antigos, e o rótulo montado na mão saía como "vendedor".
const ehLinhaResponsavel = (p) => ehLinhaResponsavelUtil(p);
const valorLinha = (p) => Number(p?.valor || 0);

// Especial ainda em aberto (o título não foi baixado e o pedido não foi devolvido)
const especialEmAberto = (e) => !!e.especial && !e.quitado && e.statusEntrega !== 'DEVOLVIDO';

// Nada mais a fazer nesta tela: o título já foi baixado/alterado, ou o pedido foi devolvido.
// 'DEVOLVIDO'/'CANCELADO' ainda NÃO são devolvidos pelo backend em `quitado` (ele só manda
// QUITADO/PARCIAL/ALTERADO); ficam aqui para a tela já tratar certo assim que o campo vier.
const baixaJaResolvida = (e) => e.statusEntrega === 'DEVOLVIDO'
    || ['QUITADO', 'ALTERADO', 'DEVOLVIDO', 'CANCELADO'].includes(e.quitado);

// Houve recebimento próprio na entrega (dinheiro/pix/cartão que passou pelo motorista) —
// é isto que a conferência do Caixa vai baixar.
const temRecebimentoProprio = (e) => (e.pagamentos || []).some(p => !ehLinhaResponsavel(p) && valorLinha(p) > 0);

// Só há o que conferir quando entrou dinheiro que não é linha de responsável.
const aguardaConferencia = (e) => especialEmAberto(e) && temRecebimentoProprio(e);

// Especial em aberto SEM recebimento próprio, mas com valor lançado no nome de um
// responsável: a cobrança fica com o vendedor/escritório e a Baixa CA não age aqui.
// Selo cinza (design system: cinza = pendente / nada a fazer nesta tela).
// Fiado puro (nada recebido, nem responsável) fica SEM selo de propósito: é um título em
// aberto igual a qualquer outro, e o selo "ESP." já identifica o pedido especial.
const cobrancaComResponsavel = (e) => especialEmAberto(e) && !temRecebimentoProprio(e)
    && (e.pagamentos || []).some(p => ehLinhaResponsavel(p) && valorLinha(p) > 0);

const fmtMoeda = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });

// Texto vindo do backend traz valor de `toFixed(2)` ("R$ 100.00"), que fica ao lado do
// "R$ 100,00" do resto da tela. Aqui o ponto vira vírgula (com separador de milhar) só na
// EXIBIÇÃO — não depende de o backend mudar o texto. "R$ 1.234,56" já correto não casa
// com a expressão (o dígito depois dos centavos derruba o match), então não é reformatado.
const abrasileirarMoeda = (txt) => String(txt ?? '').replace(
    /R\$\s*(\d+)\.(\d{2})(?!\d)/g,
    (_, inteiro, centavos) => `R$ ${fmtMoeda(`${inteiro}.${centavos}`)}`
);

// O detalhe pode vir como array (`detalhes`, formato novo) ou como string única separada
// por " | " (formato atual). Aceita os dois e devolve sempre uma lista de linhas.
const linhasDetalhe = (r) => {
    const bruto = r?.detalhes ?? r?.detalhe;
    if (Array.isArray(bruto)) return bruto.filter(Boolean).map(t => abrasileirarMoeda(t));
    if (typeof bruto === 'string') return bruto.split(' | ').map(t => abrasileirarMoeda(t.trim())).filter(Boolean);
    return [];
};

// Baixa parcial NÃO é quitação — é o engano mais perigoso da tela. Preferimos o campo
// `parcial` do backend; enquanto ele não estiver no ar, caímos no texto do `detalhe`
// ("Baixa parcial: R$ X de R$ Y — saldo ..."), para a tela funcionar nos dois casos.
const ehBaixaParcial = (r) => r?.parcial ?? /baixa parcial/i.test(linhasDetalhe(r).join(' | '));

// Pix comum/cartão informado no Caixa não quita mais sozinho (09/2026) — fica
// "aguardando conciliação bancária", o título continua em aberto. O backend manda essa
// frase dentro de `detalhes`; aqui só detectamos o texto para destacar em âmbar — não
// dependemos de nenhum valor específico de `status` (o item pode continuar "OK" porque o
// registro no caixa deu certo, só a quitação é que ainda não aconteceu).
const ehAguardandoConciliacao = (r) => /aguardando concilia/i.test(linhasDetalhe(r).join(' | '));

// Saldo que continua em aberto depois da baixa (campo novo do backend; sem ele, a
// informação continua aparecendo dentro do texto do detalhe)
const saldoEmAberto = (r) => (typeof r?.saldoRestante === 'number' ? r.saldoRestante : null);

// Como cada situação devolvida pelo backend aparece na tela (cores semânticas do
// design system: verde = baixado, âmbar = atenção, cinza = nada a fazer, vermelho = erro)
const RESULTADO_BAIXA_ESTILO = {
    OK: { rotulo: 'BAIXADO', badge: 'bg-green-100 text-green-800', box: 'bg-green-50 border-green-200' },
    PARCIAL: { rotulo: 'BAIXA PARCIAL', badge: 'bg-amber-100 text-amber-700', box: 'bg-amber-50 border-amber-200' },
    AGUARDANDO_PIX: { rotulo: 'AGUARDANDO PIX', badge: 'bg-amber-100 text-amber-700', box: 'bg-amber-50 border-amber-200' },
    SEM_BAIXA: { rotulo: 'SEM BAIXA', badge: 'bg-amber-100 text-amber-700', box: 'bg-amber-50 border-amber-200' },
    JA_QUITADO: { rotulo: 'JÁ QUITADO', badge: 'bg-gray-100 text-gray-700', box: 'bg-gray-50 border-gray-200' },
    ERRO: { rotulo: 'ERRO', badge: 'bg-red-100 text-red-700', box: 'bg-red-50 border-red-200' }
};

// Painel com o resultado da Baixa. Existe porque o backend passou a devolver
// situações que o operador precisa LER inteiras (baixa parcial com saldo em aberto,
// valor de responsável que não quita, condição recusada com a lista de formas
// liberadas) — texto longo demais para toast, que some antes de ser lido.
const ResultadoBaixaPainel = ({ dados, onFechar }) => {
    if (!dados) return null;
    const { resultados, ok, erros, jaQuitados, avisos, totalBaixado, parciais } = dados;
    // Contado por texto do `detalhes`, não por `status` — funciona qualquer que seja o
    // valor de status que o backend escolher devolver para o item (ver comentário de
    // `ehAguardandoConciliacao`).
    const aguardandoPix = resultados.filter(r => r.status !== 'ERRO' && !ehBaixaParcial(r) && ehAguardandoConciliacao(r));
    return (
        <div className="mb-3 rounded-lg border border-gray-200 bg-white shadow-sm overflow-hidden">
            <div className="flex items-start justify-between gap-2 px-3 py-2 border-b border-gray-100 bg-gray-50">
                <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-widest text-gray-600">Resultado da Baixa</p>
                    <p className="text-xs text-gray-600 mt-1 break-words">
                        <span className="font-semibold text-green-700">{ok.length} baixada(s) — R$ {fmtMoeda(totalBaixado)}</span>
                        {parciais.length > 0 && <span className="text-amber-700"> · {parciais.length} parcial(is)</span>}
                        {aguardandoPix.length > 0 && <span className="text-amber-700"> · {aguardandoPix.length} aguardando Pix</span>}
                        {avisos.length > 0 && <span className="text-amber-700"> · {avisos.length} sem baixa</span>}
                        {jaQuitados.length > 0 && <span className="text-gray-500"> · {jaQuitados.length} já quitada(s)</span>}
                        {erros.length > 0 && <span className="text-red-700"> · {erros.length} com erro</span>}
                    </p>
                    {(parciais.length > 0 || avisos.length > 0 || aguardandoPix.length > 0) && (
                        <p className="text-[11px] text-amber-700 mt-1 break-words">
                            Atenção: valor baixado não é o total — o que sobrou (inclusive Pix/cartão aguardando o banco) continua em aberto para cobrança.
                        </p>
                    )}
                </div>
                <button
                    type="button"
                    onClick={onFechar}
                    className="shrink-0 min-h-[44px] min-w-[44px] px-3 text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 text-xs font-semibold"
                >
                    Fechar
                </button>
            </div>
            <div className="p-2 space-y-2 max-h-80 overflow-y-auto">
                {resultados.map((r, i) => {
                    const parcial = r.status === 'OK' && ehBaixaParcial(r);
                    // "OK" só como Pix/cartão aguardando (nenhuma parte confirmada de fato)
                    // não pode aparecer com o mesmo verde de uma baixa de verdade.
                    const aguardando = !parcial && r.status === 'OK' && ehAguardandoConciliacao(r);
                    const chave = parcial ? 'PARCIAL' : aguardando ? 'AGUARDANDO_PIX' : r.status;
                    const detalhes = linhasDetalhe(r);
                    const saldo = saldoEmAberto(r);
                    // Status desconhecido (backend novo, tela antiga): mostra neutro com o
                    // nome cru — nunca engana o operador dizendo "baixado" ou "erro".
                    const estilo = RESULTADO_BAIXA_ESTILO[chave]
                        || { rotulo: String(r.status || 'INDEFINIDO'), badge: 'bg-gray-100 text-gray-700', box: 'bg-gray-50 border-gray-200' };
                    return (
                        <div key={`${r.pedidoId}-${i}`} className={`rounded-lg border p-2 ${estilo.box}`}>
                            <div className="flex flex-wrap items-center gap-1.5">
                                <span className={`px-2 py-0.5 text-[10px] font-semibold rounded-full ${estilo.badge}`}>
                                    {estilo.rotulo}
                                </span>
                                <span className="text-xs font-mono text-gray-500">#{r.numero}</span>
                                <NomeClienteSaida dados={r} antigo={r.cliente} className="text-xs font-medium text-gray-900" fantasiaClassName="text-[11px] font-semibold text-gray-600" />
                                {r.status === 'OK' && (
                                    <span className="text-xs font-semibold text-gray-700 tabular-nums whitespace-nowrap">
                                        R$ {fmtMoeda(r.valor)}
                                    </span>
                                )}
                            </div>
                            {r.erro && (
                                <p className="text-[11px] text-gray-700 mt-1 break-words whitespace-pre-line" title={abrasileirarMoeda(r.erro)}>
                                    {abrasileirarMoeda(r.erro)}
                                </p>
                            )}
                            {detalhes.length > 0 && (
                                <ul className="mt-1 space-y-0.5" title={detalhes.join(' | ')}>
                                    {detalhes.map((linha, j) => {
                                        const linhaAguardando = /aguardando concilia/i.test(linha);
                                        return (
                                            <li key={j} className={`text-[11px] break-words ${linhaAguardando ? 'text-amber-700 font-semibold' : 'text-gray-600'}`}>• {linha}</li>
                                        );
                                    })}
                                </ul>
                            )}
                            {saldo != null && saldo > 0.01 && (
                                <p className="text-[11px] font-semibold text-amber-700 mt-1">
                                    Continua em aberto para cobrança: R$ {fmtMoeda(saldo)}
                                </p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

const CaixaDiarioPage = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const isAdmin = user?.permissoes?.admin || user?.permissoes?.Pode_Editar_Caixa;
    // Editar KM exige admin de verdade — o backend (PUT /diarios/:id/km) só aceita perms.admin,
    // e isAdmin acima também libera quem só tem Pode_Editar_Caixa (front precisa espelhar o back exatamente).
    const podeEditarKm = user?.permissoes?.admin === true;
    // Permissão específica para definir adiantamento (admin ou quem tiver a flag)
    const podeDefinirAdiantamento = user?.permissoes?.admin
        || user?.permissoes?.Pode_Editar_Caixa
        || user?.permissoes?.Pode_Definir_Adiantamento;
    // Permissão para ver caixas de outros dias (sem essa flag, o usuário vê APENAS hoje)
    const podeVerHistorico = user?.permissoes?.admin
        || user?.permissoes?.Pode_Editar_Caixa
        || user?.permissoes?.Pode_Ver_Historico_Caixa;
    const podeReverter = user?.permissoes?.admin || user?.permissoes?.Pode_Reverter_Caixa;

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

    // Restaurar filtros da sessão se existirem
    const restoreSession = () => {
        try {
            const saved = sessionStorage.getItem(SESSION_KEY);
            if (saved) return JSON.parse(saved);
        } catch { }
        return null;
    };

    const session = restoreSession();
    // Vindo da agenda ("Conferir"/"Fechar" de um caixa): a URL manda o dia e a pessoa.
    const urlParams = new URLSearchParams(window.location.search);
    const dataUrl = urlParams.get('data');
    const vendedorUrl = urlParams.get('vendedorId');
    // Se pode ver histórico, restaura data salva; caso contrário, sempre hoje
    const [data, setData] = useState(
        podeVerHistorico ? (dataUrl || session?.data || today) : today
    );
    const [vendedorId, setVendedorId] = useState(
        // Não-admin: SEMPRE o próprio user.id — nunca restaura da sessão
        // Admin (ou quem veio da agenda conferir/fechar): usa o da URL/sessão
        isAdmin ? (vendedorUrl || session?.vendedorId || '')
            : (vendedorUrl && podeVerHistorico ? vendedorUrl : (user?.id || ''))
    );
    const [vendedores, setVendedores] = useState([]);
    const [resumo, setResumo] = useState(null);
    const [loading, setLoading] = useState(false);
    // Contador que a faixa de pílulas (CaixaPilulasDia) usa como gatilho de recarga.
    // NÃO usar o objeto `resumo` para isso: ele é recriado a cada fetchResumo(), inclusive
    // quando só o vendedor selecionado muda (clique numa pílula) — usar `resumo` como sinal
    // disparava /resumo-dia à toa a cada clique de pílula e 2x na troca de data. Só incrementa
    // explicitamente nas ações que de fato mudam o STATUS do caixa (ver `bumpPilulas` abaixo).
    const [pilulasReload, setPilulasReload] = useState(0);
    const bumpPilulas = () => setPilulasReload(t => t + 1);
    // Mesmo refresh de sempre (fetchResumo) + o gatilho da faixa de pílulas, para os cards
    // cujas ações internas (conferir devolução, enviar/conferir/desfazer dinheiro) mudam o
    // status do caixa mas chamam um único callback genérico "algo mudou".
    const aoMudarStatusCaixa = () => { fetchResumo(); bumpPilulas(); };
    const [adiantamento, setAdiantamento] = useState('');
    const [savingAdiantamento, setSavingAdiantamento] = useState(false);
    const [expandedEntregas, setExpandedEntregas] = useState(false);
    const [expandedAmostras, setExpandedAmostras] = useState(false);
    const [expandedAtendimentos, setExpandedAtendimentos] = useState(false);
    const [showFinalizarAtend, setShowFinalizarAtend] = useState(false); // modal "Clientes sem atendimento"
    const [desfazendoAtend, setDesfazendoAtend] = useState(null); // clienteId em desfazer
    const [showDespesaModal, setShowDespesaModal] = useState(false);
    const [veiculoFichaId, setVeiculoFichaId] = useState(null);
    const [editandoKm, setEditandoKm] = useState(false);
    const [kmInicialEdit, setKmInicialEdit] = useState('');
    const [kmFinalEdit, setKmFinalEdit] = useState('');
    const [erroKmEdit, setErroKmEdit] = useState('');
    const [salvandoKm, setSalvandoKm] = useState(false);
    // Baixa CA
    const podeBaixarCaixa = user?.permissoes?.admin || user?.permissoes?.Pode_Editar_Caixa || user?.permissoes?.Pode_Baixar_Caixa;
    const [selectedBaixa, setSelectedBaixa] = useState(new Set());
    const [quitandoCA, setQuitandoCA] = useState(false);
    // Resultado da última Baixa CA (fica na tela até o operador fechar — as mensagens
    // do backend são longas demais para caber num toast e o operador PRECISA lê-las:
    // baixa parcial, valor de "responsável" que não quita, conta financeira faltando).
    const [resultadoBaixa, setResultadoBaixa] = useState(null);
    // Fechar Caixa
    const podeFecharCaixa = user?.permissoes?.admin || user?.permissoes?.Pode_Editar_Caixa || user?.permissoes?.Pode_Fechar_Caixa;
    // Devolução
    const podeFazerDevolucao = user?.permissoes?.admin || user?.permissoes?.Pode_Fazer_Devolucao;
    const [modalDevolucao, setModalDevolucao] = useState(null); // { pedidoId, ... }
    const [baixandoDanfeDev, setBaixandoDanfeDev] = useState(null); // notaId da DANFE sendo aberta
    // Selo de inadimplência por cliente (hooks ficam ANTES de qualquer return antecipado)
    const idsClientesCaixa = useMemo(
        () => [...new Set((resumo?.entregas || []).map(e => e.clienteId).filter(Boolean))],
        [resumo]
    );
    const inadMapCaixa = useInadimplenciaLote(idsClientesCaixa);
    const [popupInad, setPopupInad] = useState(null); // { id, nome }

    // DANFE da NF de devolução (emitida pelo app) — abre o PDF para imprimir e arquivar.
    // Mesmo padrão da aba Pedidos → Devoluções (PDF em blob).
    const abrirDanfeDevolucao = async (nota) => {
        setBaixandoDanfeDev(nota.notaId);
        try {
            const resp = await api.get(`/notas-fiscais/${nota.notaId}/danfe`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([resp.data], { type: 'application/pdf' }));
            window.open(url, '_blank');
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (e) {
            toast.error('Erro ao abrir a DANFE da devolução.');
        } finally {
            setBaixandoDanfeDev(null);
        }
    };

    // Persistir filtros na sessão sempre que mudarem
    useEffect(() => {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify({ data, vendedorId }));
    }, [data, vendedorId]);

    // Seletor de vendedor: só ativos; inativo aparece apenas se teve movimento no dia escolhido
    useEffect(() => {
        if (isAdmin && data) {
            caixaService.getVendedoresDoDia(data).then(res => setVendedores(res || [])).catch(() => { });
        }
    }, [isAdmin, data]);

    useEffect(() => {
        if (vendedorId && data) fetchResumo();
    }, [vendedorId, data]);

    const fetchResumo = async () => {
        try {
            setLoading(true);
            const res = await caixaService.getResumo(data, vendedorId);
            // Sábado/domingo não têm caixa: o dia cai no caixa da segunda seguinte.
            if (res?.diaSemCaixa && res.dataSugerida) {
                toast(res.mensagem || 'Sábado e domingo não têm caixa.', { icon: '📅', duration: 6000 });
                setData(res.dataSugerida);
                return;
            }
            setResumo(res);
            setAdiantamento(String(res.caixa?.adiantamento || '0'));
        } catch (error) {
            console.error('Erro ao buscar resumo:', error);
            toast.error('Erro ao carregar caixa.');
        } finally {
            setLoading(false);
        }
    };

    const handleSaveAdiantamento = async () => {
        const novoValor = parseFloat(adiantamento) || 0;
        const valorAtual = Number(resumo?.caixa?.adiantamento || 0);

        // Diminuir/zerar um adiantamento já lançado exige confirmação explícita
        // (caso real: R$ 200 zerados sem querer no fechamento do dia 16/07)
        if (valorAtual > 0 && novoValor < valorAtual) {
            const quem = resumo?.caixa?.adiantamentoPorNome ? ` (lançado por ${resumo.caixa.adiantamentoPorNome})` : '';
            const msg = novoValor === 0
                ? `EXCLUIR o adiantamento de R$ ${valorAtual.toFixed(2)}${quem}?\n\nO motorista deixará de dever esse valor no caixa.`
                : `O adiantamento atual é R$ ${valorAtual.toFixed(2)}${quem}.\n\nTem certeza que deseja DIMINUIR para R$ ${novoValor.toFixed(2)}?`;
            if (!confirm(msg)) {
                setAdiantamento(String(valorAtual));
                return;
            }
        }

        try {
            setSavingAdiantamento(true);
            await caixaService.setAdiantamento({ vendedorId, data, valor: novoValor });
            toast.success('Adiantamento atualizado!');
            fetchResumo();
            bumpPilulas();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao salvar adiantamento.', { duration: 7000 });
        } finally {
            setSavingAdiantamento(false);
        }
    };

    const handleFechar = async () => {
        // Pendência de baixa: QUEM DECIDE É O SERVIDOR. Cada linha do GET /caixa/resumo
        // vem com `pendenteBaixaCaixa` — a MESMA regra que o backend usa para aceitar ou
        // recusar o fechamento. A tela não pode ter opinião própria aqui: quando tinha
        // (filtro por `isElegivelBaixa`, que é outra pergunta — "esta linha PODE ser
        // marcada?" — e inclui parcial e linha de responsável), o botão habilitava, o
        // operador clicava e levava um toast vermelho sem o servidor sequer ser chamado.
        const pendentes = resumo?.entregas?.filter(e => e.pendenteBaixaCaixa) || [];
        if (pendentes.length > 0) {
            // Pedido especial não tem número — sem o fallback sai "#null" na cara do usuário.
            const lista = pendentes.map(e => `#${e.numero || '?'} ${textoNomeSaida({ dados: e, antigo: e.clienteNome })}`).join(', ');
            toast.error(`${pendentes.length} baixa(s) de recebimento pendente(s):\n${lista}`, { duration: 8000 });
            return;
        }

        // Alerta (não bloqueante) sobre assinaturas não conferidas
        const naoConferidas = resumo?.entregas?.filter(e => !e.conferido) || [];
        if (naoConferidas.length > 0) {
            const msg = `${naoConferidas.length} entrega(s) sem conferência de assinatura. Deseja fechar mesmo assim?`;
            if (!confirm(msg)) return;
        } else {
            if (!confirm('Fechar o caixa do dia? Isso salvará os totais atuais.')) return;
        }

        try {
            await caixaService.fecharCaixa({ vendedorId, data });
            toast.success('Caixa fechado!');
            fetchResumo();
            bumpPilulas();
        } catch (error) {
            const resp = error.response?.data;
            if (resp?.pendencias?.length > 0) {
                toast.error(resp.pendencias.join('\n'), { duration: 8000 });
            } else {
                toast.error(resp?.error || 'Erro ao fechar caixa.', { duration: 8000 });
            }
            // 409: entrou ou saiu uma entrega (ex.: marcada no Delivery) enquanto fechava
            if (error.response?.status === 409) { fetchResumo(); bumpPilulas(); }
        }
    };

    const handleToggleEntregaConferida = async (pedidoId, conferido) => {
        try {
            await caixaService.conferirEntrega({ caixaId: resumo.caixa.id, pedidoId, conferido });
            fetchResumo();
        } catch (error) {
            toast.error('Erro ao marcar entrega.');
        }
    };

    const handleReverterConferencia = async () => {
        if (!confirm('Reverter a conferência deste caixa? O status voltará para FECHADO.')) return;
        try {
            await caixaService.reverterConferencia(resumo.caixa.id);
            toast.success('Conferência revertida!');
            fetchResumo();
            bumpPilulas();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao reverter conferência.');
        }
    };

    const handleReabrirCaixa = async () => {
        // Caixa fechado não se altera: reabrir exige motivo e devolve o caixa
        // para quem confere o dinheiro (a conferência anterior perde a validade).
        const exigeConf = !!resumo?.conferenciaDinheiro?.exigida;
        let motivo = null;
        if (exigeConf) {
            motivo = window.prompt(
                'Reabrir o caixa cancela a conferência do dinheiro — ele volta para quem confere.\n\nMotivo da reabertura:'
            );
            if (motivo === null) return;
            if (!motivo.trim()) { toast.error('Informe o motivo da reabertura.'); return; }
        } else if (!confirm('Reabrir este caixa? O status voltará para ABERTO e os totais serão recalculados ao fechar novamente.')) {
            return;
        }
        try {
            await caixaService.reabrirCaixa(resumo.caixa.id, motivo);
            toast.success(exigeConf ? 'Caixa reaberto — voltou para conferência do dinheiro.' : 'Caixa reaberto!');
            fetchResumo();
            bumpPilulas();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao reabrir caixa.');
        }
    };

    // Imprimir a folha = prestação de contas: manda o caixa para a fila de
    // conferência do dinheiro. 2ª via não reenvia (idempotente no backend).
    const handleImprimir = async () => {
        const conf = resumo?.conferenciaDinheiro;
        const irParaImpressao = () => navigate(`/caixa/impressao?data=${data}&vendedorId=${vendedorId}`);

        if (!conf || conf.conferido || conf.enviadoEm) { irParaImpressao(); return; }

        const enviar = window.confirm(
            'Ao imprimir, este caixa vai para a conferência do dinheiro.\n\n' +
            'OK = imprimir e enviar para conferência\n' +
            'Cancelar = só imprimir (2ª via, não envia)'
        );
        if (enviar) {
            try {
                const res = await caixaService.enviarParaConferencia({ vendedorId: vendedorId || user?.id, data, origem: 'IMPRESSAO' });
                // 10/2026: caixa sem movimento nenhum não entra na fila — o backend não
                // grava nada e avisa com enviado:false. Impressão segue normal do mesmo jeito.
                if (res?.enviado === false && res?.motivo === 'SEM_MOVIMENTO') {
                    toast('Caixa sem movimento — não precisa de conferência do dinheiro.', { icon: 'ℹ️' });
                } else {
                    toast.success('Caixa enviado para conferência do dinheiro.');
                }
                bumpPilulas();
            } catch (e) {
                // Impressão nunca pode ser bloqueada por isso
                console.error('Falha ao enviar para conferência:', e);
            }
        }
        irParaImpressao();
    };

    // Desfaz a finalização "sem atendimento" de um cliente (volta a ser pendente do dia)
    const desfazerFinalizacao = async (c) => {
        if (desfazendoAtend) return;
        const nome = textoNomeSaida({ dados: c, antigo: c?.clienteNome, fallback: 'este cliente' });
        if (!confirm(`Desfazer a finalização de ${nome}? Ele volta a aparecer como cliente sem atendimento e como pendência de rota do vendedor.`)) return;
        setDesfazendoAtend(c.clienteId);
        try {
            await caixaService.desfazerFinalizacaoAtendimento({ vendedorId: vendedorId || user?.id, data, clienteId: c.clienteId });
            toast.success('Finalização desfeita.');
            fetchResumo();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao desfazer a finalização.');
        } finally {
            setDesfazendoAtend(null);
        }
    };

    // Abre a lista de entregas e rola até ela (usado pelos avisos de pendência,
    // para o usuário achar o botão "Devolução" sem procurar)
    const irParaEntregas = () => {
        setExpandedEntregas(true);
        setTimeout(() => {
            document.getElementById('card-entregas')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 100);
    };

    // Quais linhas o operador PODE marcar na coluna CA (checkbox individual):
    // - dinheiro/pix/cartão → cria baixa ou altera condição no CA
    // - vendedor/escritório responsável → pedido CA: altera a forma para OUTRO;
    //   pedido especial: nada é baixado e o Processar responde SEM BAIXA, explicando
    //   que a cobrança ficou com o responsável. Antes o checkbox simplesmente não
    //   existia nesse caso e o operador ficava sem resposta nenhuma na tela.
    const isElegivelBaixa = (entrega) => {
        if (baixaJaResolvida(entrega)) return false;
        const n = (p) => (p.formaNome || '').toLowerCase();
        return entrega.pagamentos?.some(p => {
            if (ehLinhaResponsavel(p)) return true;
            return n(p).includes('dinheiro') || n(p).includes('pix') || n(p).includes('cartão') || n(p).includes('cartao');
        });
    };

    // O que o botão "Selecionar À Vista" marca. Fica de FORA o especial cujo valor
    // ficou 100% no nome do responsável: ele nunca vira baixa, e marcá-lo todo dia
    // encheria o painel de avisos SEM BAIXA — o operador pararia de ler o painel.
    // Quem quiser a explicação marca a linha à mão (o checkbox está lá).
    const isElegivelBaixaLote = (entrega) => isElegivelBaixa(entrega) && !cobrancaComResponsavel(entrega);

    const handleToggleBaixa = (pedidoId) => {
        setSelectedBaixa(prev => {
            const next = new Set(prev);
            if (next.has(pedidoId)) next.delete(pedidoId);
            else next.add(pedidoId);
            return next;
        });
    };

    const handleSelectAllDinheiro = () => {
        if (!resumo?.entregas) return;
        const dinheiroIds = resumo.entregas.filter(isElegivelBaixaLote).map(e => e.pedidoId);
        setSelectedBaixa(prev => {
            const allSelected = dinheiroIds.length > 0 && dinheiroIds.every(id => prev.has(id));
            if (allSelected) return new Set();
            return new Set(dinheiroIds);
        });
    };

    const handleQuitarCA = async () => {
        if (selectedBaixa.size === 0) {
            toast.error('Selecione ao menos uma entrega para quitar.');
            return;
        }
        const ids = Array.from(selectedBaixa);
        const nomes = resumo.entregas?.filter(e => ids.includes(e.pedidoId)).map(e => textoNomeSaida({ dados: e, antigo: e.clienteNome })).join(', ');
        if (!confirm(`Quitar ${ids.length} entrega(s) no caixa?\n\n${nomes}`)) return;

        try {
            setQuitandoCA(true);
            setResultadoBaixa(null);
            const result = await caixaService.quitarCA(ids, data);
            const resultados = result.resultados || [];
            const ok = resultados.filter(r => r.status === 'OK');
            const erros = resultados.filter(r => r.status === 'ERRO');
            const jaQuitados = resultados.filter(r => r.status === 'JA_QUITADO');
            // Aviso: o backend processou, mas NADA foi baixado (ex.: só valor de
            // "vendedor/escritório responsável"). Não é sucesso nem erro.
            const avisos = resultados.filter(r => r.status === 'SEM_BAIXA');
            // `valor` agora é o que REALMENTE virou baixa (não o total das parcelas)
            const totalBaixado = ok.reduce((s, r) => s + Number(r.valor || 0), 0);
            const parciais = ok.filter(ehBaixaParcial);

            setResultadoBaixa({ resultados, ok, erros, jaQuitados, avisos, totalBaixado, parciais });

            if (ok.length > 0) {
                toast.success(
                    `${ok.length} baixa(s) — R$ ${fmtMoeda(totalBaixado)}` +
                    (parciais.length > 0 ? ` (${parciais.length} parcial(is), veja o detalhe)` : ''),
                    { duration: 6000 }
                );
            }
            if (jaQuitados.length > 0) toast(`${jaQuitados.length} já quitada(s).`, { icon: 'ℹ️' });
            if (avisos.length > 0) {
                toast(`${avisos.length} sem baixa — título continua em aberto. Veja o detalhe abaixo.`,
                    { icon: '⚠️', duration: 7000 });
            }
            if (erros.length > 0) {
                toast.error(`${erros.length} com erro. Veja o detalhe abaixo.`, { duration: 6000 });
            }

            setSelectedBaixa(new Set());
            aoMudarStatusCaixa();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao quitar.');
        } finally {
            setQuitandoCA(false);
        }
    };

    if (!vendedorId && !isAdmin) {
        return (
            <div className="w-full px-4 py-6 text-center text-gray-500">
                Nenhum vendedor vinculado a este usuário.
            </div>
        );
    }

    const caixa = resumo?.caixa;
    // Com a conferência do dinheiro ligada, o selo mostra o passo real do dia
    // (A CONFERIR / A FECHAR) em vez de só "Aberto".
    const estadoConf = resumo?.conferenciaDinheiro?.estado;
    const statusBadge = caixa
        ? (resumo?.conferenciaDinheiro?.ativa && STATUS_BADGES[estadoConf])
            || STATUS_BADGES[caixa.status] || STATUS_BADGES.ABERTO
        : null;
    const isAberto = caixa?.status === 'ABERTO';
    // Campo de topo do /resumo (fonte única: temMovimentoNoDia no backend). Se vier
    // undefined (deploy em andamento, backend antigo ainda respondendo), o lado seguro
    // é tratar como TEM movimento — nunca esconder a conferência do dinheiro à toa.
    // Selo "deve +R$ X": o que o cliente deve ALÉM da entrega que está sendo conferida.
    // `saldoVencidoPedido` (quando o servidor informa) é a parte do atraso que é desta própria entrega.
    const seloDeve = (e) => (
        <SeloInadimplencia situacao={inadMapCaixa[e.clienteId]} compacto deve descontar={Number(e.saldoVencidoPedido || 0)}
            onClick={() => setPopupInad({ id: e.clienteId, nome: textoNomeSaida({ dados: e, antigo: e.clienteNome }) })} />
    );

    const temMovimentoCaixa = resumo?.temMovimento !== undefined ? !!resumo.temMovimento : true;
    // Dia "pronto" = KM/entregas/atendimentos OK + conferência de devoluções feita.
    // Só então mostramos o VALOR A PRESTAR e liberamos a impressão (senão o pessoal
    // pulava a conferência e imprimia com o valor). A nota de devolução do faturamento
    // (devolucoesNaoFeitas) segue travando apenas o Fechar Caixa, como sempre foi.
    const diaPronto = resumo
        && !resumo.finalizacaoDia?.precisaFinalizar
        && !resumo.pendencias?.conferenciaDevolucaoPendente;

    return (
        <div className="w-full px-4 py-6">
            {/* Header */}
            <div className="flex flex-col gap-3 mb-6">
                <div className="flex items-center space-x-3">
                    <Wallet className="h-7 w-7 text-amber-600" />
                    <h1 className="text-2xl font-bold text-gray-800">Caixa Diário</h1>
                    {statusBadge && (
                        <span className={`px-3 py-1 rounded-full text-xs font-bold ${statusBadge.class}`}>
                            {statusBadge.label}
                        </span>
                    )}
                </div>

                {/* Navegação de data + faixa de pílulas (dev-backend: GET /caixa/resumo-dia) */}
                <CaixaPilulasDia
                    data={data}
                    onChangeData={setData}
                    vendedorId={vendedorId}
                    onChangeVendedor={setVendedorId}
                    podeVerHistorico={podeVerHistorico}
                    podeVerOutros={isAdmin}
                    today={today}
                    vendedoresDoDia={vendedores}
                    refreshSignal={pilulasReload}
                />
            </div>

            {loading ? (
                <div className="flex justify-center items-center py-20">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mr-3"></div>
                    Carregando caixa...
                </div>
            ) : !resumo ? (
                <div className="text-center text-gray-400 py-20">Selecione vendedor e data para abrir o caixa.</div>
            ) : (
                <div className="space-y-6">
                    {/* Card Header: Veículo + Adiantamento + Média */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        {/* Veículo / Diário */}
                        <div
                            className={`bg-white rounded-lg shadow-sm border border-gray-200 p-4 ${resumo.diario?.veiculoId ? 'cursor-pointer hover:border-sky-300 hover:bg-sky-50/40' : ''}`}
                            onClick={() => resumo.diario?.veiculoId && setVeiculoFichaId(resumo.diario.veiculoId)}
                            title={resumo.diario?.veiculoId ? 'Abrir resumo do veículo' : ''}
                        >
                            <div className="flex items-center justify-between mb-2">
                                <div className="flex items-center space-x-2">
                                    <Truck className="h-5 w-5 text-sky-600" />
                                    <h3 className="text-sm font-semibold text-gray-700">Diário do Dia</h3>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                {resumo.diario?.modo === 'PRESENCIAL' && (
                                    <span onClick={e => { e.stopPropagation(); if (resumo.diario?.veiculoId) setVeiculoFichaId(resumo.diario.veiculoId); }}>
                                        <SeloChecklist checklist={resumo.diario?.checklist} esperado={resumo.diario?.checklistEsperado === true} />
                                    </span>
                                )}
                                {resumo.diario?.modo && (
                                    <span className={`inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full ${
                                        resumo.diario.modo === 'PRESENCIAL'
                                            ? 'bg-green-100 text-green-700'
                                            : 'bg-blue-100 text-blue-700'
                                    }`}>
                                        {resumo.diario.modo === 'PRESENCIAL'
                                            ? <><MapPin className="h-3 w-3" /> Presencial</>
                                            : <><Home className="h-3 w-3" /> Home Office</>
                                        }
                                    </span>
                                )}
                                </div>
                            </div>
                            {resumo.diario ? (
                                <div className="text-sm text-gray-600">
                                    {resumo.diario.placa ? (
                                        <p className="font-medium text-gray-900">{resumo.diario.placa} — {resumo.diario.modelo}</p>
                                    ) : (
                                        <p className="text-gray-400 italic text-xs">Sem veículo (Home Office)</p>
                                    )}
                                    {resumo.diario.modo === 'PRESENCIAL' && (
                                        <>
                                            {editandoKm && podeEditarKm ? (
                                                <div className="mt-1" onClick={e => e.stopPropagation()}>
                                                    <div className="flex flex-wrap items-end gap-2">
                                                        <label className="flex flex-col text-[11px] text-gray-500 font-medium">
                                                            Inicial
                                                            <CampoNumero
                                                                className="w-24 min-h-[44px] border border-gray-300 rounded px-2 py-1 text-sm font-mono focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                                                value={kmInicialEdit}
                                                                onChange={e => { setKmInicialEdit(e.target.value); setErroKmEdit(''); }}
                                                                autoFocus />
                                                        </label>
                                                        {resumo.diario.kmFinal != null && (
                                                            <label className="flex flex-col text-[11px] text-gray-500 font-medium">
                                                                Final
                                                                <CampoNumero
                                                                    className="w-24 min-h-[44px] border border-gray-300 rounded px-2 py-1 text-sm font-mono focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                                                    value={kmFinalEdit}
                                                                    onChange={e => { setKmFinalEdit(e.target.value); setErroKmEdit(''); }} />
                                                            </label>
                                                        )}
                                                        <button disabled={salvandoKm}
                                                            className="min-h-[44px] px-3 text-xs font-semibold bg-primary hover:bg-primaryDark disabled:opacity-60 text-white rounded-full"
                                                            onClick={async () => {
                                                                const kmIni = parseInt(kmInicialEdit, 10);
                                                                const temFinal = resumo.diario.kmFinal != null;
                                                                const kmFim = temFinal ? parseInt(kmFinalEdit, 10) : null;
                                                                if (!Number.isInteger(kmIni)) {
                                                                    setErroKmEdit('Informe um KM inicial válido.');
                                                                    return;
                                                                }
                                                                if (temFinal && !Number.isInteger(kmFim)) {
                                                                    setErroKmEdit('Informe um KM final válido.');
                                                                    return;
                                                                }
                                                                if (temFinal && kmFim <= kmIni) {
                                                                    setErroKmEdit('O KM final precisa ser maior que o inicial.');
                                                                    return;
                                                                }
                                                                setSalvandoKm(true);
                                                                try {
                                                                    const payload = { kmInicial: kmIni };
                                                                    if (temFinal) payload.kmFinal = kmFim;
                                                                    const { data } = await api.put(`/diarios/${resumo.diario.id}/km`, payload);
                                                                    toast.success('KM atualizado!');
                                                                    if (data?.anteriorCorrigido) {
                                                                        const ac = data.anteriorCorrigido;
                                                                        const dataFmt = fmtDataCurtaSemFuso(ac.dataReferencia);
                                                                        toast(`O KM final de ${dataFmt} também foi corrigido: ${Number(ac.kmFinalAntigo).toLocaleString('pt-BR')} → ${Number(ac.kmFinalNovo).toLocaleString('pt-BR')}`, { duration: 8000 });
                                                                    } else if (data?.anteriorAmbiguo) {
                                                                        const aa = data.anteriorAmbiguo;
                                                                        const dataFmt = fmtDataCurtaSemFuso(aa.dataReferencia);
                                                                        toast.error(`Havia ${aa.quantidade} usos do veículo em ${dataFmt} — o KM final desse dia não foi alterado. Corrija na Ficha do Veículo.`, { icon: '⚠️', duration: 10000 });
                                                                    }
                                                                    setEditandoKm(false);
                                                                    setErroKmEdit('');
                                                                    fetchResumo();
                                                                } catch (e) {
                                                                    toast.error(e.response?.data?.error || 'Erro ao salvar KM.');
                                                                } finally {
                                                                    setSalvandoKm(false);
                                                                }
                                                            }}>OK</button>
                                                        <button className="min-h-[44px] px-2 text-xs text-gray-500 hover:text-gray-700"
                                                            onClick={() => { setEditandoKm(false); setErroKmEdit(''); }}>✕</button>
                                                    </div>
                                                    {erroKmEdit && <p className="text-xs text-red-600 mt-1">{erroKmEdit}</p>}
                                                </div>
                                            ) : (
                                                <p className="text-xs mt-1">
                                                    KM: {resumo.diario.kmInicial || '—'} → {resumo.diario.kmFinal || '—'}
                                                    {resumo.diario.totalKm > 0 && <span className="ml-1 font-medium">({resumo.diario.totalKm} km)</span>}
                                                    {podeEditarKm && resumo.diario.id && (
                                                        <button className="ml-2 text-primary hover:text-primaryDark" title="Editar KM"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setKmInicialEdit(String(resumo.diario.kmInicial ?? ''));
                                                                setKmFinalEdit(String(resumo.diario.kmFinal ?? ''));
                                                                setErroKmEdit('');
                                                                setEditandoKm(true);
                                                            }}>
                                                            <Edit3 className="h-3 w-3 inline" />
                                                        </button>
                                                    )}
                                                </p>
                                            )}
                                        </>
                                    )}
                                    {resumo.diario.veiculoId && (
                                        <p className="text-[11px] text-sky-700 mt-2">Clique para ver Resumo, Documentos, Manutenção e Checklists</p>
                                    )}
                                    {isAdmin && resumo.diario.id && (
                                        <button
                                            className="mt-2 inline-flex items-center gap-1 text-xs text-red-500 hover:text-red-700 font-medium"
                                            title="Apagar diário para que o vendedor possa iniciar novamente"
                                            onClick={async (e) => {
                                                e.stopPropagation();
                                                if (!confirm('Reiniciar o diário deste vendedor? Ele precisará escolher o modo novamente (Home Office / Presencial).')) return;
                                                try {
                                                    await api.delete(`/diarios/${resumo.diario.id}`);
                                                    toast.success('Diário reiniciado! O vendedor poderá escolher o modo novamente.');
                                                    fetchResumo();
                                                } catch (err) {
                                                    toast.error(err.response?.data?.error || 'Erro ao reiniciar diário.');
                                                }
                                            }}
                                        >
                                            <RotateCcw className="h-3 w-3" /> Reiniciar Diário
                                        </button>
                                    )}
                                </div>
                            ) : (
                                <p className="text-sm text-gray-400">Sem diário iniciado no dia</p>
                            )}
                        </div>

                        {/* Adiantamento */}
                        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
                            <h3 className="text-sm font-semibold text-gray-700 mb-2">Adiantamento (R$)</h3>
                            {podeDefinirAdiantamento ? (
                                <>
                                <div className="flex items-center space-x-2">
                                    <CampoNumero
                                        step="0.01"
                                        value={adiantamento}
                                        onChange={(e) => setAdiantamento(e.target.value)}
                                        disabled={!isAberto}
                                        className="flex-1 border border-gray-300 rounded-md px-3 py-2 text-sm shadow-sm disabled:bg-gray-100 bg-white text-gray-900"
                                    />
                                    {isAberto && (
                                        <button
                                            onClick={handleSaveAdiantamento}
                                            disabled={savingAdiantamento}
                                            className="px-3 py-2 bg-amber-600 text-white rounded-md text-sm font-medium hover:bg-amber-700 disabled:opacity-50"
                                        >
                                            {savingAdiantamento ? '...' : 'Salvar'}
                                        </button>
                                    )}
                                </div>
                                {Number(resumo.caixa?.adiantamento || 0) > 0 && resumo.caixa?.adiantamentoPorNome && (
                                    <p className="text-xs text-gray-500 mt-1.5">
                                        Lançado por {resumo.caixa.adiantamentoPorNome}
                                        {resumo.caixa.adiantamentoEm ? ` · ${new Date(resumo.caixa.adiantamentoEm).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${new Date(resumo.caixa.adiantamentoEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}
                                    </p>
                                )}
                                </>
                            ) : (
                                // Sem permissão: apenas exibe o valor, sem editar
                                <div className="flex items-center space-x-2">
                                    <p className="text-2xl font-bold text-gray-900">
                                        R$ {Number(resumo.caixa?.adiantamento || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                    </p>
                                    <span className="text-xs text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">somente leitura</span>
                                </div>
                            )}
                        </div>

                        {/* Média Combustível */}
                        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
                            <div className="flex items-center space-x-2 mb-2">
                                <Fuel className="h-5 w-5 text-orange-500" />
                                <h3 className="text-sm font-semibold text-gray-700">Média Combustível (3 meses)</h3>
                            </div>
                            <p className="text-2xl font-bold text-gray-900">
                                {resumo.mediaCombustivel3Meses ? `${resumo.mediaCombustivel3Meses.toFixed(2)} km/L` : '—'}
                            </p>
                        </div>
                    </div>

                    {/* Card Despesas */}
                    <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
                        <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center space-x-2">
                                <ReceiptText className="h-5 w-5 text-red-500" />
                                <h3 className="text-sm font-semibold text-gray-700">Despesas do Dia</h3>
                            </div>
                            <div className="flex items-center space-x-3">
                                <button
                                    onClick={() => setShowDespesaModal(true)}
                                    className="inline-flex items-center text-xs px-2 py-1 bg-primary text-white rounded font-medium hover:bg-blue-700"
                                >
                                    <Plus className="h-3 w-3 mr-1" /> Nova Despesa
                                </button>
                                <Link
                                    to={`/despesas?data=${data}&vendedorId=${vendedorId}&from=caixa`}
                                    className="text-xs text-primary hover:underline"
                                >
                                    Ver todas →
                                </Link>
                            </div>
                        </div>
                        <p className="text-2xl font-bold text-red-600">
                            R$ {Number(resumo.totalDespesas || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">{resumo.despesas?.length || 0} lançamentos</p>
                        {(() => {
                            const pend = (resumo.despesas || []).filter(d => ['DIVERGENTE', 'RECUSADA', 'IA_INDISPONIVEL', 'SEM_COMPROVANTE'].includes(d.comprovante?.status || 'SEM_COMPROVANTE'));
                            const comRegistro = (resumo.despesas || []).some(d => d.comprovante);
                            if (!comRegistro || pend.length === 0) return null;
                            return (
                                <p className="text-xs font-semibold text-amber-700 mt-1">
                                    {pend.length} {pend.length === 1 ? 'despesa precisa' : 'despesas precisam'} de conferência do comprovante
                                </p>
                            );
                        })()}
                    </div>

                    {/* Card Entregas */}
                    <div id="card-entregas" className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
                        <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center space-x-2">
                                <Package className="h-5 w-5 text-green-600" />
                                <h3 className="text-sm font-semibold text-gray-700">Entregas do Dia</h3>
                            </div>
                            <button
                                onClick={() => setExpandedEntregas(!expandedEntregas)}
                                className="text-xs text-gray-500 flex items-center hover:text-gray-700"
                            >
                                {expandedEntregas ? 'Recolher' : 'Expandir'}
                                {expandedEntregas ? <ChevronUp className="h-4 w-4 ml-1" /> : <ChevronDown className="h-4 w-4 ml-1" />}
                            </button>
                        </div>

                        {/* Contagens */}
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
                            <div className="text-center p-2 bg-gray-50 rounded">
                                <p className="text-lg font-bold text-gray-900">{resumo.contagens?.totalEntregas || 0}</p>
                                <p className="text-xs text-gray-500">Total</p>
                            </div>
                            <div className="text-center p-2 bg-green-50 rounded">
                                <p className="text-lg font-bold text-green-700">{resumo.contagens?.entregues || 0}</p>
                                <p className="text-xs text-green-600">Entregues</p>
                            </div>
                            <div className="text-center p-2 bg-yellow-50 rounded">
                                <p className="text-lg font-bold text-yellow-700">{resumo.contagens?.parciais || 0}</p>
                                <p className="text-xs text-yellow-600">Parciais</p>
                            </div>
                            <div className="text-center p-2 bg-red-50 rounded">
                                <p className="text-lg font-bold text-red-700">{resumo.contagens?.devolvidos || 0}</p>
                                <p className="text-xs text-red-600">Devolvidos</p>
                            </div>
                        </div>

                        {/* Totais Recebidos */}
                        <div className="grid grid-cols-2 gap-4 mb-4">
                            <div className="p-3 bg-green-50 border border-green-200 rounded-lg">
                                <p className="text-xs text-green-600 font-medium">Recebido (Caixa)</p>
                                <p className="text-lg font-bold text-green-800">
                                    R$ {Number(resumo.totalRecebidoCaixa || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                </p>
                            </div>
                            <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                                <p className="text-xs text-blue-600 font-medium">Recebido (Outros)</p>
                                <p className="text-lg font-bold text-blue-800">
                                    R$ {Number(resumo.totalRecebidoOutros || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                </p>
                            </div>
                        </div>

                        {/* Lista de Entregas Expandida */}
                        {expandedEntregas && resumo.entregas && (
                            <div className="border-t border-gray-200 pt-4">
                                {/* Resultado da última Baixa CA (parcial / sem baixa / erro) */}
                                {podeBaixarCaixa && (
                                    <ResultadoBaixaPainel dados={resultadoBaixa} onFechar={() => setResultadoBaixa(null)} />
                                )}
                                {/* Barra de seleção para baixa CA */}
                                {podeBaixarCaixa && (
                                    <div className="flex flex-wrap items-center gap-2 mb-3 p-2 bg-indigo-50 rounded-lg border border-indigo-200">
                                        <DollarSign className="h-4 w-4 text-indigo-600" />
                                        <span className="text-xs font-medium text-indigo-700">Baixa:</span>
                                        <button
                                            onClick={handleSelectAllDinheiro}
                                            className="text-xs px-2 py-1 bg-indigo-100 text-indigo-700 rounded hover:bg-indigo-200 font-medium"
                                        >
                                            {selectedBaixa.size > 0 ? 'Limpar Seleção' : 'Selecionar À Vista'}
                                        </button>
                                        {selectedBaixa.size > 0 && (
                                            <button
                                                onClick={handleQuitarCA}
                                                disabled={quitandoCA}
                                                className="text-xs px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700 font-medium disabled:opacity-50 flex items-center gap-1"
                                            >
                                                {quitandoCA ? <Loader2 className="h-3 w-3 animate-spin" /> : <DollarSign className="h-3 w-3" />}
                                                Processar {selectedBaixa.size} selecionada(s)
                                            </button>
                                        )}
                                        {selectedBaixa.size > 0 && (
                                            <span className="text-xs text-indigo-500">{selectedBaixa.size} selecionada(s)</span>
                                        )}
                                    </div>
                                )}

                                {/* Desktop (>= md) */}
                                <div className="hidden md:block overflow-x-auto">
                                    <table className="min-w-full text-sm">
                                        <thead>
                                            <tr className="text-xs text-gray-500 uppercase border-b bg-gray-50/50">
                                                {isAdmin && <th className="py-2 px-2 text-center w-10">✓</th>}
                                                {podeBaixarCaixa && <th className="py-2 px-2 text-center w-16" title="Selecionar para baixa">Baixa</th>}
                                                <th className="py-2 px-2 text-left w-14">Nº</th>
                                                <th className="py-2 px-2 text-left">Cliente</th>
                                                <th className="py-2 px-2 text-left hidden lg:table-cell whitespace-nowrap">Cond. Pgto</th>
                                                <th className="py-2 px-2 text-right whitespace-nowrap">Valor</th>
                                                <th className="py-2 px-2 text-center w-28 whitespace-nowrap">Status</th>
                                                <th className="py-2 px-2 text-left">Pagamentos</th>
                                                <th className="py-2 px-2 w-10"></th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-100">
                                            {resumo.entregas.map((e) => {
                                                const elegivel = isElegivelBaixa(e);
                                                const podeDev = podeFazerDevolucao && ['ENTREGUE_PARCIAL', 'DEVOLVIDO'].includes(e.statusEntrega) && !e.devolucaoFinalizada;
                                                return (
                                                <tr key={e.pedidoId} className={`hover:bg-gray-50 align-top ${selectedBaixa.has(e.pedidoId) ? 'bg-indigo-50' : ''}`}>
                                                    {isAdmin && (
                                                        <td className="py-2 px-2 text-center">
                                                            <input
                                                                type="checkbox"
                                                                checked={!!e.conferida}
                                                                onChange={(ev) => handleToggleEntregaConferida(e.pedidoId, ev.target.checked)}
                                                                className="h-4 w-4 text-green-600 rounded"
                                                            />
                                                        </td>
                                                    )}
                                                    {podeBaixarCaixa && (
                                                        <td className="py-2 px-2 text-center">
                                                            {elegivel && (
                                                                <input
                                                                    type="checkbox"
                                                                    checked={selectedBaixa.has(e.pedidoId)}
                                                                    onChange={() => handleToggleBaixa(e.pedidoId)}
                                                                    className="h-4 w-4 rounded text-indigo-600"
                                                                    title={cobrancaComResponsavel(e)
                                                                        ? 'Processar esta linha não baixa nada: o valor ficou com o vendedor/escritório responsável (o resultado sai como SEM BAIXA, com o nome dele).'
                                                                        : 'Selecionar para baixa (dinheiro)'}
                                                                />
                                                            )}
                                                        </td>
                                                    )}
                                                    <td className="py-2 px-2 text-gray-500 whitespace-nowrap">{e.numero}</td>
                                                    <td className="py-2 px-2 font-medium text-gray-900 min-w-0">
                                                        <div className="flex flex-wrap items-center gap-1">
                                                            {/* Delivery/balcão não registra GPS: o selo só confundiria */}
                                                            {!e.seloEntrega && <SeloGps selo={e.seloGps} />}
                                                            <div className="max-w-[180px] lg:max-w-[280px] min-w-0"><NomeClienteSaida dados={e} antigo={e.clienteNome} truncar className="font-medium text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-600" /></div>
                                                            {e.clienteId && seloDeve(e)}
                                                            {e.especial && <span className="text-[10px] font-bold text-violet-700 bg-violet-100 px-1.5 py-0.5 rounded">ESP.</span>}
                                                            {aguardaConferencia(e) && (
                                                                <span
                                                                    className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded"
                                                                    title="Título em aberto: a baixa do especial acontece aqui, na conferência do Caixa."
                                                                >
                                                                    A CONFERIR
                                                                </span>
                                                            )}
                                                            {cobrancaComResponsavel(e) && (
                                                                <span
                                                                    className="text-[10px] font-bold text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded"
                                                                    title="Nada a conferir aqui: o valor ficou no nome do vendedor/escritório responsável. O título segue em aberto e é baixado quando o valor for descontado do responsável."
                                                                >
                                                                    COM RESPONSÁVEL
                                                                </span>
                                                            )}
                                                            {e.quitado === 'QUITADO' && <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">QUIT.</span>}
                                                            {e.quitado === 'PARCIAL' && <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">PARC.</span>}
                                                            {e.quitado === 'ALTERADO' && <span className="text-[10px] font-bold text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded">ALT.</span>}
                                                            {(e.devolucaoFinalizada || e.temDevolucao) && <span className="text-[10px] font-bold text-gray-600 bg-gray-200 px-1.5 py-0.5 rounded">DEV.</span>}
                                                        </div>
                                                        {e.seloEntrega && <div className="mt-1"><SeloSemCarga e={e} /></div>}
                                                        <LancadoDepois e={e} />
                                                        <div className="lg:hidden text-xs text-gray-400 mt-0.5 truncate" title={e.condicaoPagamento}>{e.condicaoPagamento}</div>
                                                    </td>
                                                    <td className="py-2 px-2 text-gray-500 hidden lg:table-cell whitespace-nowrap">{e.condicaoPagamento}</td>
                                                    <td className="py-2 px-2 text-right font-medium tabular-nums whitespace-nowrap">
                                                        R$ {Number(e.valorPedido || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                    </td>
                                                    <td className="py-2 px-2 text-center whitespace-nowrap">
                                                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${e.statusEntrega === 'ENTREGUE' ? 'bg-green-100 text-green-700' :
                                                            e.statusEntrega === 'PARCIAL' ? 'bg-yellow-100 text-yellow-700' :
                                                                'bg-red-100 text-red-700'
                                                            }`}>
                                                            {e.statusEntrega}
                                                        </span>
                                                    </td>
                                                    <td className="py-2 px-2 text-xs text-gray-500">
                                                        <div className="flex flex-col gap-0.5">
                                                            {e.pagamentos?.map((p, i) => (
                                                                <span key={i} className={`tabular-nums ${p.debitaCaixa ? 'text-green-700 font-medium' : 'text-gray-500'}`}>
                                                                    {p.formaNome}: R$ {Number(p.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                                    {/* Rótulo PRONTO do servidor — nunca montado aqui */}
                                                                    {p.responsavelRotulo && (
                                                                        <span className="text-gray-500"> · {p.responsavelRotulo}</span>
                                                                    )}
                                                                </span>
                                                            ))}
                                                            {e.valorDevolvido > 0 && (
                                                                <span className="text-red-500 font-medium tabular-nums">
                                                                    Devolvido: R$ {Number(e.valorDevolvido).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                                </span>
                                                            )}
                                                            {devolvidoRegistrado(e) > 0 && (
                                                                <span className="text-red-600 font-medium tabular-nums">Devolvido: R$ {fmtMoeda(devolvidoRegistrado(e))}</span>
                                                            )}
                                                            {pagoAntesPeloBanco(e) && <span className="text-gray-600">Pago antes pelo banco</span>}
                                                        </div>
                                                    </td>
                                                    <td className="py-2 px-2 text-right">
                                                        <div className="flex flex-col items-end gap-1">
                                                            {podeDev && (
                                                                <button
                                                                    onClick={() => setModalDevolucao(e)}
                                                                    className="text-[10px] font-bold text-red-600 bg-red-50 hover:bg-red-100 px-1.5 py-0.5 rounded border border-red-200 whitespace-nowrap"
                                                                >
                                                                    Devolução
                                                                </button>
                                                            )}
                                                            {e.notaDevolucao?.status === 'AUTORIZADO' && e.notaDevolucao.notaId && (
                                                                <button
                                                                    onClick={() => abrirDanfeDevolucao(e.notaDevolucao)}
                                                                    disabled={baixandoDanfeDev === e.notaDevolucao.notaId}
                                                                    className="text-[10px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-1.5 py-0.5 rounded border border-emerald-200 whitespace-nowrap"
                                                                    title={`Imprimir a DANFE da NF de devolução nº ${e.notaDevolucao.numero}`}
                                                                >
                                                                    {baixandoDanfeDev === e.notaDevolucao.notaId ? 'Abrindo…' : `🧾 NF dev. ${e.notaDevolucao.numero}`}
                                                                </button>
                                                            )}
                                                            {e.notaDevolucao?.status === 'PROCESSANDO' && (
                                                                <span className="text-[10px] text-gray-400 whitespace-nowrap">NF dev. emitindo…</span>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>

                                {/* Mobile (< md) */}
                                <div className="md:hidden space-y-2">
                                    {resumo.entregas.map((e) => {
                                        const podeDev = podeFazerDevolucao && ['ENTREGUE_PARCIAL', 'DEVOLVIDO'].includes(e.statusEntrega) && !e.devolucaoFinalizada;
                                        const elegivel = isElegivelBaixa(e);
                                        return (
                                        <div key={e.pedidoId} className={`rounded-lg p-3 border ${selectedBaixa.has(e.pedidoId) ? 'bg-indigo-50 border-indigo-300' : 'bg-white border-gray-200'}`}>
                                            {/* Linha 1: nº + nome + valor */}
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-center gap-1 text-sm">
                                                        <span className="text-gray-400 font-mono">#{e.numero}</span>
                                                        {!e.seloEntrega && <SeloGps selo={e.seloGps} />}
                                                        <div className="min-w-0 flex-1"><NomeClienteSaida dados={e} antigo={e.clienteNome} truncar className="font-medium text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-600" /></div>
                                                        {e.clienteId && seloDeve(e)}
                                                    </div>
                                                    <p className="text-xs text-gray-500 mt-0.5 truncate">{e.condicaoPagamento}</p>
                                                </div>
                                                <div className="text-right flex-shrink-0">
                                                    <p className="font-bold text-gray-900 text-sm tabular-nums whitespace-nowrap">
                                                        R$ {Number(e.valorPedido || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                    </p>
                                                    <span className={`inline-block mt-1 text-[10px] px-2 py-0.5 rounded-full font-medium ${e.statusEntrega === 'ENTREGUE' ? 'bg-green-100 text-green-700' :
                                                        e.statusEntrega === 'PARCIAL' ? 'bg-yellow-100 text-yellow-700' :
                                                            'bg-red-100 text-red-700'
                                                        }`}>
                                                        {e.statusEntrega}
                                                    </span>
                                                </div>
                                            </div>

                                            {/* Badges */}
                                            {(e.especial || e.quitado || e.devolucaoFinalizada || e.temDevolucao || e.seloEntrega) && (
                                                <div className="flex flex-wrap gap-1 mt-2">
                                                    <SeloSemCarga e={e} />
                                                    {e.especial && <span className="text-[10px] font-bold text-violet-700 bg-violet-100 px-1.5 py-0.5 rounded">ESPECIAL</span>}
                                                    {aguardaConferencia(e) && (
                                                        <span
                                                            className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded"
                                                            title="Título em aberto: a baixa do especial acontece na conferência do Caixa."
                                                        >
                                                            A CONFERIR
                                                        </span>
                                                    )}
                                                    {cobrancaComResponsavel(e) && (
                                                        <span
                                                            className="text-[10px] font-bold text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded"
                                                            title="Nada a conferir aqui: o valor ficou no nome do vendedor/escritório responsável. O título segue em aberto e é baixado quando o valor for descontado do responsável."
                                                        >
                                                            COM RESPONSÁVEL
                                                        </span>
                                                    )}
                                                    {e.quitado === 'QUITADO' && <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">QUITADO</span>}
                                                    {e.quitado === 'PARCIAL' && <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">PARCIAL</span>}
                                                    {e.quitado === 'ALTERADO' && <span className="text-[10px] font-bold text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded">ALTERADO</span>}
                                                    {(e.devolucaoFinalizada || e.temDevolucao) && <span className="text-[10px] font-bold text-gray-600 bg-gray-200 px-1.5 py-0.5 rounded">DEV. FEITA</span>}
                                                </div>
                                            )}
                                            <LancadoDepois e={e} />

                                            {/* Pagamentos */}
                                            {(e.pagamentos?.length > 0 || e.valorDevolvido > 0 || devolvidoRegistrado(e) > 0 || pagoAntesPeloBanco(e)) && (
                                                <div className="flex flex-wrap gap-1 mt-2">
                                                    {e.pagamentos?.map((p, i) => (
                                                        <span key={i} className={`text-[11px] px-1.5 py-0.5 rounded tabular-nums ${p.debitaCaixa ? 'bg-green-100 text-green-700 font-medium' : 'bg-gray-100 text-gray-500'}`}>
                                                            {p.formaNome}: R$ {Number(p.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                            {p.responsavelRotulo ? ` · ${p.responsavelRotulo}` : ''}
                                                        </span>
                                                    ))}
                                                    {e.valorDevolvido > 0 && (
                                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-100 text-red-600 font-medium tabular-nums">
                                                            Devolvido: R$ {Number(e.valorDevolvido).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                        </span>
                                                    )}
                                                    {devolvidoRegistrado(e) > 0 && (
                                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium tabular-nums">
                                                            Devolvido: R$ {fmtMoeda(devolvidoRegistrado(e))}
                                                        </span>
                                                    )}
                                                    {pagoAntesPeloBanco(e) && <span className="text-[11px] text-gray-600">Pago antes pelo banco</span>}
                                                </div>
                                            )}

                                            {/* Ações */}
                                            {(isAdmin || (podeBaixarCaixa && elegivel) || podeDev || e.notaDevolucao?.status === 'AUTORIZADO') && (
                                                <div className="flex items-center justify-between gap-2 mt-3 pt-2 border-t border-gray-100">
                                                    <div className="flex items-center gap-3 text-xs">
                                                        {isAdmin && (
                                                            <label className="flex items-center gap-1 text-gray-600">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={!!e.conferida}
                                                                    onChange={(ev) => handleToggleEntregaConferida(e.pedidoId, ev.target.checked)}
                                                                    className="h-4 w-4 text-green-600 rounded"
                                                                />
                                                                Conferir
                                                            </label>
                                                        )}
                                                        {podeBaixarCaixa && elegivel && (
                                                            <label className="flex items-center gap-1 text-indigo-700">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={selectedBaixa.has(e.pedidoId)}
                                                                    onChange={() => handleToggleBaixa(e.pedidoId)}
                                                                    className="h-4 w-4 text-indigo-600 rounded"
                                                                />
                                                                Baixa
                                                            </label>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        {e.notaDevolucao?.status === 'AUTORIZADO' && e.notaDevolucao.notaId && (
                                                            <button
                                                                onClick={() => abrirDanfeDevolucao(e.notaDevolucao)}
                                                                disabled={baixandoDanfeDev === e.notaDevolucao.notaId}
                                                                className="text-[11px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded border border-emerald-200 whitespace-nowrap"
                                                            >
                                                                {baixandoDanfeDev === e.notaDevolucao.notaId ? 'Abrindo…' : `🧾 NF dev. ${e.notaDevolucao.numero}`}
                                                            </button>
                                                        )}
                                                        {podeDev && (
                                                            <button
                                                                onClick={() => setModalDevolucao(e)}
                                                                className="text-[11px] font-bold text-red-600 bg-red-50 hover:bg-red-100 px-2 py-1 rounded border border-red-200 whitespace-nowrap"
                                                            >
                                                                Fazer Devolução
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Card Conferência de Devoluções (aparece só quando o dia tem devolução) */}
                    <ConferenciaDevolucaoCard
                        key={`${data}-${vendedorId}-${resumo.conferenciaDevolucao?.status || ''}-${(resumo.entregas || []).reduce((s, e) => s + (e.itensDevolvidos?.length || 0), 0)}`}
                        data={data}
                        vendedorId={vendedorId}
                        caixaStatus={caixa?.status}
                        podeReverter={podeReverter}
                        onChanged={aoMudarStatusCaixa}
                    />

                    {/* Card Conferência do DINHEIRO — quem recebe o dinheiro conta e assina.
                        Sem essa assinatura o caixa não fecha (com a regra ligada). */}
                    <ConferenciaDinheiroCard
                        conferencia={resumo.conferenciaDinheiro}
                        vendedorId={vendedorId || user?.id}
                        vendedorNome={vendedores.find(v => v.id === (vendedorId || user?.id))?.nome || user?.nome}
                        data={data}
                        valorAPrestar={resumo.valorAPrestar}
                        caixaStatus={caixa?.status}
                        temMovimento={temMovimentoCaixa}
                        onAtualizar={aoMudarStatusCaixa}
                    />

                    {/* Card Cobranças da Rota (títulos cobrados na rua — baixa pelo box) */}
                    <CobrancasRotaCard
                        cobrancas={resumo.cobrancasRota}
                        podeBaixar={podeBaixarCaixa && isAberto}
                        onChanged={aoMudarStatusCaixa}
                    />

                    {/* Card Títulos recebidos — baixa manual de Contas a Receber em espécie.
                        O dinheiro ficou com quem baixou, então entra no "a prestar" deste caixa. */}
                    {(resumo.recebimentosTitulos?.itens?.length > 0) && (
                        <div className="bg-white rounded-lg shadow-sm border border-green-200 p-4">
                            <div className="flex items-center justify-between mb-3">
                                <div className="flex items-center space-x-2">
                                    <DollarSign className="h-5 w-5 text-green-600" />
                                    <h3 className="text-sm font-semibold text-gray-700">Títulos Recebidos</h3>
                                    <span className="bg-green-100 text-green-700 text-xs font-bold px-2 py-0.5 rounded-full">
                                        {resumo.recebimentosTitulos.itens.length}
                                    </span>
                                </div>
                                <span className="text-sm font-bold text-green-700">
                                    R$ {Number(resumo.recebimentosTitulos.total).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                </span>
                            </div>
                            <p className="text-xs text-gray-500 mb-2">
                                Baixas em dinheiro/cheque feitas em Contas a Receber. O valor entra no que você tem a prestar.
                            </p>
                            <div className="space-y-2">
                                {resumo.recebimentosTitulos.itens.map(r => (
                                    <div key={r.id} className="flex items-center justify-between gap-2 border border-gray-100 rounded-lg px-3 py-2">
                                        <div className="min-w-0">
                                            <NomeClienteSaida dados={r} antigo={r.clienteNome} className="text-sm font-medium text-gray-900" />
                                            <p className="text-xs text-gray-500">
                                                {r.pedidoNumero ? `Pedido #${r.pedidoNumero} · ` : ''}
                                                {r.numeroParcela ? `Parcela ${r.numeroParcela}` : 'Parcela'}
                                                {r.formaPagamento ? ` · ${r.formaPagamento}` : ''}
                                            </p>
                                        </div>
                                        <span className="text-sm font-bold text-gray-900 whitespace-nowrap tabular-nums">
                                            R$ {Number(r.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Card Amostras */}
                    {(resumo.amostrasCount > 0) && (
                        <div className="bg-white rounded-lg shadow-sm border border-orange-200 p-4">
                            <div className="flex items-center justify-between mb-3">
                                <div className="flex items-center space-x-2">
                                    <FlaskConical className="h-5 w-5 text-orange-500" />
                                    <h3 className="text-sm font-semibold text-gray-700">Amostras Entregues</h3>
                                    <span className="bg-orange-100 text-orange-700 text-xs font-bold px-2 py-0.5 rounded-full">
                                        {resumo.amostrasCount}
                                    </span>
                                    <span className="text-xs text-gray-400">(sem valor financeiro)</span>
                                </div>
                                <button
                                    onClick={() => setExpandedAmostras(!expandedAmostras)}
                                    className="text-xs text-gray-500 flex items-center hover:text-gray-700"
                                >
                                    {expandedAmostras ? 'Recolher' : 'Expandir'}
                                    {expandedAmostras ? <ChevronUp className="h-4 w-4 ml-1" /> : <ChevronDown className="h-4 w-4 ml-1" />}
                                </button>
                            </div>

                            {expandedAmostras && resumo.amostras && (
                                <div className="border-t border-orange-100 pt-3 space-y-2">
                                    {resumo.amostras.map((am) => (
                                        <div key={am.id} className="bg-orange-50 rounded-lg p-3 border border-orange-100">
                                            <div className="flex items-start justify-between">
                                                <div>
                                                    <p className="font-medium text-gray-900 text-sm">
                                                        AM#{am.numero} — {textoNomeSaida({ dados: am, antigo: am.destinatario })}
                                                    </p>
                                                    <p className="text-xs text-gray-500 mt-0.5">
                                                        Solicitado por: {am.vendedorNome}
                                                    </p>
                                                    {am.itens && am.itens.length > 0 && (
                                                        <div className="mt-1 flex flex-wrap gap-1">
                                                            {am.itens.map((item, i) => (
                                                                <span key={i} className="text-xs bg-white text-orange-700 px-1.5 py-0.5 rounded border border-orange-200">
                                                                    {item.nome} × {item.quantidade}
                                                                </span>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                                <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full font-medium">
                                                    ENTREGUE
                                                </span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Card Atendimentos + Pedidos do Vendedor */}
                    {(() => {
                        const ats = resumo.atendimentos || [];
                        const peds = resumo.pedidosVendedor || [];
                        const linhas = [
                            ...ats.map(a => ({ ...a, _origem: 'atendimento' })),
                            ...peds.map(p => ({
                                tipo: 'PEDIDO',
                                clienteNome: p.clienteNome,
                                clienteRazao: p.clienteRazao,
                                clienteFantasia: p.clienteFantasia,
                                observacao: p.observacao,
                                detalhe: p.bonificacao ? `BN#${p.numero || '—'}` : p.especial ? `ZZ#${p.numero || '—'}` : `#${p.numero || '—'}`,
                                cancelado: p.cancelado,
                                hora: p.createdAt,
                                _origem: 'pedido'
                            }))
                        ].sort((a, b) => new Date(a.hora) - new Date(b.hora));

                        const naoAtend = resumo.clientesNaoAtendidos || [];
                        const finalizadosAtend = resumo.clientesFinalizadosSemAtendimento || [];

                        return (
                            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
                                <div className="flex items-center justify-between mb-3">
                                    <div className="flex items-center space-x-2">
                                        <ClipboardCheck className="h-5 w-5 text-indigo-600" />
                                        <h3 className="text-sm font-semibold text-gray-700">Atendimentos do Dia</h3>
                                        <span className="text-xs bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full font-medium">
                                            {linhas.length}
                                        </span>
                                    </div>
                                    <button
                                        onClick={() => setExpandedAtendimentos(!expandedAtendimentos)}
                                        className="text-xs text-gray-500 flex items-center hover:text-gray-700"
                                    >
                                        {expandedAtendimentos ? 'Recolher' : 'Expandir'}
                                        {expandedAtendimentos ? <ChevronUp className="h-4 w-4 ml-1" /> : <ChevronDown className="h-4 w-4 ml-1" />}
                                    </button>
                                </div>

                                <div className="grid grid-cols-3 gap-3">
                                    <div className="text-center p-2 bg-indigo-50 rounded">
                                        <p className="text-lg font-bold text-indigo-700">{ats.length}</p>
                                        <p className="text-xs text-indigo-600">Atendimentos</p>
                                    </div>
                                    <div className="text-center p-2 bg-blue-50 rounded">
                                        <p className="text-lg font-bold text-blue-700">{peds.length}</p>
                                        <p className="text-xs text-blue-600">Pedidos</p>
                                    </div>
                                    <div className="text-center p-2 bg-red-50 rounded">
                                        <p className="text-lg font-bold text-red-700">{(resumo.clientesNaoAtendidos || []).length}</p>
                                        <p className="text-xs text-red-600">Não atendidos</p>
                                    </div>
                                </div>

                                {/* Aparece mesmo com o card recolhido: quem opera o caixa acha sem expandir */}
                                {naoAtend.length > 0 && (
                                    isAdmin ? (
                                        <button
                                            type="button"
                                            onClick={() => setShowFinalizarAtend(true)}
                                            className="mt-3 w-full min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-2"
                                        >
                                            <Ban className="h-4 w-4" /> Finalizar sem atendimento ({naoAtend.length})
                                        </button>
                                    ) : (
                                        <p className="mt-3 text-xs text-gray-500 text-center">Quem opera o caixa pode finalizar os clientes sem atendimento.</p>
                                    )
                                )}
                                {!expandedAtendimentos && finalizadosAtend.length > 0 && (
                                    <p className="mt-2 text-xs text-gray-500 text-center">
                                        {finalizadosAtend.length} finalizado{finalizadosAtend.length > 1 ? 's' : ''} pelo caixa sem atendimento
                                    </p>
                                )}

                                {expandedAtendimentos && linhas.length > 0 && (
                                    <div className="border-t border-gray-200 pt-3 mt-3 space-y-2">
                                        {linhas.map((l, i) => (
                                            <div
                                                key={i}
                                                className={`rounded-lg p-2.5 border text-sm ${
                                                    l._origem === 'pedido'
                                                        ? 'bg-blue-50 border-blue-200'
                                                        : (l.tipo === 'LEAD_NOVO' || l.leadNome)
                                                            ? 'bg-yellow-50 border-yellow-200'
                                                            : 'bg-gray-50 border-gray-200'
                                                }`}
                                            >
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <span className="text-[10px] font-bold bg-white px-1.5 py-0.5 rounded border">
                                                                {l.tipo}
                                                            </span>
                                                            <NomeClienteSaida dados={l} antigo={l.clienteNome || l.leadNome} fallback="—" className="font-medium text-gray-900" />
                                                            {l.detalhe && (
                                                                <span className={`text-xs font-semibold ${l.cancelado ? 'line-through text-gray-400' : 'text-blue-700'}`}>{l.detalhe}</span>
                                                            )}
                                                            {l.cancelado && (
                                                                <span className="text-[10px] font-bold text-red-700 bg-red-100 px-1.5 py-0.5 rounded">CANCELADO</span>
                                                            )}
                                                            {l.canal && (
                                                                <span className="text-xs text-gray-500">Canal: {l.canal}</span>
                                                            )}
                                                            {l.vendedorNome && !l.registradoPeloCaixaOwner && (
                                                                <span className="text-[10px] font-semibold text-purple-700 bg-purple-100 px-1.5 py-0.5 rounded">por {l.vendedorNome}</span>
                                                            )}
                                                        </div>
                                                        {l.observacao && (
                                                            <p className="text-xs text-gray-600 mt-1">{l.observacao}</p>
                                                        )}
                                                    </div>
                                                    <span className="text-xs text-gray-500 whitespace-nowrap">
                                                        {l.hora ? new Date(l.hora).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—'}
                                                    </span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {expandedAtendimentos && linhas.length === 0 && (
                                    <div className="border-t border-gray-200 pt-3 mt-3 text-center text-xs text-gray-400 italic">
                                        Nenhum atendimento registrado no dia.
                                    </div>
                                )}

                                {expandedAtendimentos && (resumo.clientesNaoAtendidos || []).length > 0 && (
                                    <div className="border-t border-gray-200 pt-3 mt-3">
                                        <p className="text-xs font-semibold text-red-700 mb-2">
                                            Clientes do dia NÃO atendidos ({resumo.clientesNaoAtendidos.length})
                                        </p>
                                        <div className="space-y-1.5">
                                            {resumo.clientesNaoAtendidos.map((c) => (
                                                <div key={c.clienteId} className="flex items-center justify-between bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                                                    <div className="min-w-0 flex-1"><NomeClienteSaida dados={c} antigo={c.clienteNome} className="text-sm font-medium text-gray-900" /></div>
                                                    <span className="text-[10px] text-red-600 font-semibold whitespace-nowrap ml-2">{c.diaVenda}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {expandedAtendimentos && finalizadosAtend.length > 0 && (
                                    <div className="border-t border-gray-200 pt-3 mt-3">
                                        <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">
                                            Finalizados pelo caixa ({finalizadosAtend.length})
                                        </p>
                                        <div className="space-y-1.5">
                                            {finalizadosAtend.map((f) => {
                                                const quando = fmtDiaHora(f.criadoEm);
                                                const quem = f.finalizadoPorNome || '';
                                                const motivoTxt = f.motivoLabel || f.motivo || '';
                                                const rodape = [quem ? `por ${quem}` : '', quando].filter(Boolean).join(' · ');
                                                return (
                                                    <div key={f.id || f.clienteId} className="flex items-start justify-between gap-2 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                                                        <div className="min-w-0 flex-1">
                                                            <NomeClienteSaida dados={f} antigo={f.clienteNome} fallback="—" className="text-sm font-medium text-gray-900" />
                                                            {motivoTxt && <p className="text-xs text-gray-600">{motivoTxt}</p>}
                                                            {f.observacao && <p className="text-xs text-gray-600 break-words">{f.observacao}</p>}
                                                            {rodape && <p className="text-[11px] text-gray-500 mt-0.5">{rodape}</p>}
                                                        </div>
                                                        {isAdmin && (
                                                            <button
                                                                type="button"
                                                                onClick={() => desfazerFinalizacao(f)}
                                                                disabled={desfazendoAtend === f.clienteId}
                                                                className="shrink-0 min-h-[44px] px-3 text-xs font-medium text-primary border border-primary rounded-full hover:bg-mint/40 disabled:opacity-50 inline-flex items-center gap-1"
                                                            >
                                                                {desfazendoAtend === f.clienteId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                                                                Desfazer
                                                            </button>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    {/* VALOR A PRESTAR — escondido enquanto o dia não estiver "certo" (inclui conferir devoluções) */}
                    {!diaPronto ? (
                        <div className="bg-orange-50 border-2 border-orange-300 rounded-lg p-6">
                            <div className="flex items-center justify-center gap-2 mb-3">
                                <AlertTriangle className="h-5 w-5 text-orange-600" />
                                <p className="text-sm font-bold text-orange-800 uppercase tracking-wide text-center">
                                    Falta para fechar o dia
                                </p>
                            </div>
                            <p className="text-xs text-orange-700 text-center mb-4">
                                O valor a prestar aparece assim que o dia estiver certo.
                            </p>
                            <ul className="space-y-2 max-w-sm mx-auto">
                                {resumo.finalizacaoDia.kmFinalFaltando && (
                                    <li className="flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3">
                                        <Truck className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                        <span className="text-sm font-medium text-gray-800">Informar o KM final do veículo</span>
                                    </li>
                                )}
                                {resumo.finalizacaoDia.entregasPendentes > 0 && (
                                    <li className="flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3">
                                        <Package className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                        <span className="text-sm font-medium text-gray-800">
                                            {resumo.finalizacaoDia.entregasPendentes} entrega{resumo.finalizacaoDia.entregasPendentes > 1 ? 's' : ''} pendente{resumo.finalizacaoDia.entregasPendentes > 1 ? 's' : ''}
                                        </span>
                                    </li>
                                )}
                                {resumo.finalizacaoDia?.atendimentosPendentes > 0 && (
                                    isAdmin ? (
                                        <li>
                                            <button
                                                onClick={() => setShowFinalizarAtend(true)}
                                                className="w-full flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3 hover:bg-orange-100/60 hover:border-orange-300 text-left min-h-[44px]"
                                            >
                                                <MapPin className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                                <span className="text-sm font-medium text-gray-800">
                                                    {resumo.finalizacaoDia.atendimentosPendentes} cliente{resumo.finalizacaoDia.atendimentosPendentes > 1 ? 's' : ''} da rota sem atendimento
                                                    <span className="block text-xs font-normal text-orange-600 mt-0.5">Toque aqui — escolha os clientes e finalize sem atendimento</span>
                                                </span>
                                                <ChevronDown className="h-4 w-4 text-orange-400 ml-auto flex-shrink-0" />
                                            </button>
                                        </li>
                                    ) : (
                                        <li className="flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3">
                                            <MapPin className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                            <span className="text-sm font-medium text-gray-800">
                                                {resumo.finalizacaoDia.atendimentosPendentes} cliente{resumo.finalizacaoDia.atendimentosPendentes > 1 ? 's' : ''} da rota sem atendimento
                                                <span className="block text-xs font-normal text-orange-600 mt-0.5">Quem opera o caixa pode finalizar</span>
                                            </span>
                                        </li>
                                    )
                                )}
                                {resumo.pendencias?.devolucoesNaoFeitas > 0 && (
                                    <li>
                                        <button
                                            onClick={irParaEntregas}
                                            className="w-full flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3 hover:bg-orange-100/60 hover:border-orange-300 text-left min-h-[44px]"
                                        >
                                            <Undo2 className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                            <span className="text-sm font-medium text-gray-800">
                                                Registrar {resumo.pendencias.devolucoesNaoFeitas} devolução(ões) nas entregas
                                                <span className="block text-xs font-normal text-orange-600 mt-0.5">Toque aqui — abre as entregas; use o botão vermelho "Devolução" na linha</span>
                                            </span>
                                            <ChevronDown className="h-4 w-4 text-orange-400 ml-auto flex-shrink-0" />
                                        </button>
                                    </li>
                                )}
                                {resumo.pendencias?.conferenciaDevolucaoPendente && (
                                    <li className="flex items-center gap-3 bg-white border border-orange-200 rounded-lg px-4 py-3">
                                        <Package className="h-5 w-5 text-orange-500 flex-shrink-0" />
                                        <span className="text-sm font-medium text-gray-800">Conferir a devolução (contar a mercadoria que voltou)</span>
                                    </li>
                                )}
                            </ul>
                        </div>
                    ) : (
                    <div className="bg-amber-50 border-2 border-amber-300 rounded-lg p-6">
                        <p className="text-sm font-medium text-amber-700 mb-1 text-center">VALOR A PRESTAR</p>
                        <p className="text-4xl font-black text-amber-900 text-center">
                            R$ {Number(resumo.valorAPrestar || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                        </p>

                        {/* Detalhamento */}
                        <div className="mt-4 border-t border-amber-200 pt-3 space-y-1 text-sm">
                            {Number(resumo.caixa?.adiantamento || 0) > 0 && (
                                <div className="flex justify-between text-green-700">
                                    <span>+ Adiantamento</span>
                                    <span className="font-medium">R$ {Number(resumo.caixa.adiantamento).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            )}

                            {/* Condições que debitam do caixa */}
                            {(resumo.detalhamentoCaixa || []).filter(d => d.debitaCaixa).map((d, i) => (
                                <div key={i} className="flex justify-between text-green-700">
                                    <span>+ {d.condicao}</span>
                                    <span className="font-medium">R$ {Number(d.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            ))}

                            {/* Faltas de devolução cobradas do motorista */}
                            {Number(resumo.faltasDevolucao || 0) > 0 && (
                                <div className="flex justify-between text-orange-700">
                                    <span>+ Faltas de devolução</span>
                                    <span className="font-medium">R$ {Number(resumo.faltasDevolucao).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            )}

                            {/* Cobranças em rota recebidas em dinheiro */}
                            {Number(resumo.cobrancasRota?.totalDinheiro || 0) > 0 && (
                                <div className="flex justify-between text-green-700">
                                    <span>+ Cobranças da rota (dinheiro)</span>
                                    <span className="font-medium">R$ {Number(resumo.cobrancasRota.totalDinheiro).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            )}

                            {/* Títulos quitados na tela de Contas a Receber (dinheiro/cheque em mãos) */}
                            {Number(resumo.recebimentosTitulos?.total || 0) > 0 && (
                                <div className="flex justify-between text-green-700">
                                    <span>+ Títulos recebidos (Contas a Receber)</span>
                                    <span className="font-medium">R$ {Number(resumo.recebimentosTitulos.total).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            )}

                            {/* Despesas */}
                            {Number(resumo.totalDespesas || 0) > 0 && (
                                <div className="flex justify-between text-red-700">
                                    <span>− Despesas</span>
                                    <span className="font-medium">R$ {Number(resumo.totalDespesas).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                </div>
                            )}

                            {/* Separador */}
                            {(resumo.detalhamentoCaixa || []).some(d => !d.debitaCaixa) && (
                                <>
                                    <div className="border-t border-amber-200 my-2"></div>
                                    <p className="text-xs text-amber-600 font-medium">Outros (não debitam do caixa):</p>
                                    {(resumo.detalhamentoCaixa || []).filter(d => !d.debitaCaixa).map((d, i) => (
                                        <div key={i} className="flex justify-between text-gray-500">
                                            <span>{d.condicao}</span>
                                            <span>R$ {Number(d.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</span>
                                        </div>
                                    ))}
                                </>
                            )}

                            {/* Devolvidos */}
                            {(resumo.contagens?.devolvidos || 0) > 0 && (
                                <div className="flex justify-between text-gray-400 text-xs italic mt-1">
                                    <span>{resumo.contagens.devolvidos} devolução(ões) — não descontam</span>
                                </div>
                            )}
                        </div>
                    </div>
                    )}

                    {/* Pendências para fechar */}
                    {isAberto && resumo?.pendencias && !resumo.pendencias.podeFechar && (
                        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 mb-2">
                            <p className="text-sm font-bold text-amber-800 mb-1">Pendências para fechar o caixa:</p>
                            <ul className="text-xs text-amber-700 space-y-1">
                                {resumo.pendencias.devolucoesNaoFeitas > 0 && (
                                    <li>
                                        <button onClick={irParaEntregas} className="underline decoration-amber-400 underline-offset-2 hover:text-amber-900 text-left">
                                            • {resumo.pendencias.devolucoesNaoFeitas} devolução(ões) não registrada(s) — toque para abrir as entregas
                                        </button>
                                    </li>
                                )}
                                {resumo.pendencias.quitacoesNaoFeitas > 0 && (
                                    <li>
                                        <button onClick={irParaEntregas} className="underline decoration-amber-400 underline-offset-2 hover:text-amber-900 text-left">
                                            • {resumo.pendencias.quitacoesNaoFeitas} baixa(s) de recebimento pendente(s) — toque para abrir as entregas
                                        </button>
                                    </li>
                                )}
                                {resumo.pendencias.conferenciaDevolucaoPendente && (
                                    <li>• Conferência de devoluções pendente (conte a mercadoria que voltou no cartão acima)</li>
                                )}
                                {resumo.pendencias.conferenciaDinheiroPendente && (
                                    <li>
                                        • {resumo.conferenciaDinheiro?.desatualizada
                                            ? 'O valor mudou depois da conferência — o dinheiro precisa ser conferido de novo'
                                            : 'Dinheiro ainda não conferido — alguém precisa contar e confirmar o valor (cartão acima)'}
                                    </li>
                                )}
                            </ul>
                        </div>
                    )}

                    {/* Quem conferiu o dinheiro não fecha o mesmo caixa (dois pares de olhos) */}
                    {isAberto && resumo?.conferenciaDinheiro?.souQuemConferiu && (
                        <div className="bg-mint/50 border border-primary/30 rounded-lg p-3 mb-2 text-sm text-primaryDark">
                            Você conferiu o dinheiro deste caixa — <b>o fechamento é de outra pessoa</b>.
                            Ele já está na agenda de quem tem a permissão de fechar.
                        </div>
                    )}

                    {/* Ações */}
                    <div className="flex flex-col sm:flex-row gap-3 justify-center">
                        {isAberto && podeFecharCaixa && !resumo?.conferenciaDinheiro?.souQuemConferiu && (
                            <button
                                onClick={handleFechar}
                                disabled={resumo?.pendencias && !resumo.pendencias.podeFechar}
                                className={`inline-flex items-center justify-center px-6 py-3 rounded-md font-medium ${
                                    resumo?.pendencias && !resumo.pendencias.podeFechar
                                        ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                        : 'bg-yellow-600 text-white hover:bg-yellow-700'
                                }`}
                                title={resumo?.pendencias && !resumo.pendencias.podeFechar ? 'Resolva as pendências antes de fechar' : ''}
                            >
                                <Lock className="h-5 w-5 mr-2" /> Fechar Caixa
                            </button>
                        )}

                        {/* Imprimir só quando o dia está pronto (conferência feita etc.) — senão o valor sairia no papel.
                            Imprimir também manda o caixa para a conferência do dinheiro (a folha é a prestação de contas). */}
                        {diaPronto && (
                            <button
                                onClick={handleImprimir}
                                className="inline-flex items-center justify-center px-6 py-3 bg-gray-600 text-white rounded-md font-medium hover:bg-gray-700"
                            >
                                <Printer className="h-5 w-5 mr-2" /> Imprimir
                            </button>
                        )}

                        {podeReverter && caixa?.status === 'CONFERIDO' && (
                            <button
                                onClick={handleReverterConferencia}
                                className="inline-flex items-center justify-center px-5 py-2.5 bg-amber-500 text-white rounded-md font-medium hover:bg-amber-600 text-sm"
                            >
                                <Undo2 className="h-4 w-4 mr-2" /> Reverter Conferência
                            </button>
                        )}

                        {podeReverter && caixa?.status === 'FECHADO' && (
                            <button
                                onClick={handleReabrirCaixa}
                                className="inline-flex items-center justify-center px-5 py-2.5 bg-amber-500 text-white rounded-md font-medium hover:bg-amber-600 text-sm"
                            >
                                <Undo2 className="h-4 w-4 mr-2" /> Reabrir Caixa
                            </button>
                        )}
                    </div>
                </div>
            )}
            {showFinalizarAtend && isAdmin && (
                <AtendimentosPendentesCaixa
                    clientes={resumo?.clientesNaoAtendidos || []}
                    data={data}
                    hoje={today}
                    vendedorId={vendedorId || user?.id}
                    vendedorNome={vendedores.find(v => v.id === (vendedorId || user?.id))?.nome || user?.nome}
                    onClose={() => setShowFinalizarAtend(false)}
                    onFinalizado={() => { fetchResumo(); bumpPilulas(); }}
                />
            )}
            {showDespesaModal && (
                <NovaDespesaModal
                    onClose={() => setShowDespesaModal(false)}
                    onSaved={() => { setShowDespesaModal(false); toast.success('Despesa criada!'); fetchResumo(); bumpPilulas(); }}
                    vendedorId={vendedorId}
                    dataReferencia={data}
                    veiculoDoDia={resumo?.diario?.veiculoId || null}
                />
            )}
            {veiculoFichaId && (
                <VeiculoFicha
                    veiculoId={veiculoFichaId}
                    onClose={() => setVeiculoFichaId(null)}
                    readOnly={true}
                    allowedTabs={['resumo', 'documentos', 'manutencao', 'checklists', 'fotos']}
                    abaInicial={resumo?.diario?.checklist ? 'checklists' : 'resumo'}
                    destaque={resumo?.diario?.checklist?.id || null}
                />
            )}

            {modalDevolucao && (
                <ModalDevolucao
                    entrega={modalDevolucao}
                    onClose={() => setModalDevolucao(null)}
                    onSalvo={() => {
                        setModalDevolucao(null);
                        toast.success('Devolução registrada!');
                        fetchResumo();
                        bumpPilulas();
                    }}
                />
            )}

            {popupInad && (
                <PopupContasEmAberto clienteId={popupInad.id} clienteNome={popupInad.nome} onClose={() => setPopupInad(null)} />
            )}
        </div>
    );
};

export default CaixaDiarioPage;
