import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { AlertTriangle, Ban, CheckCircle, Info, Loader2, Lock, Plus, QrCode, Trash2, Wallet } from 'lucide-react';
import JanelaCaixa, { BOTAO_PRINCIPAL, BOTAO_SECUNDARIO } from './JanelaCaixa';
import SelectBusca from '../SelectBusca';
import CampoNumero from '../CampoNumero';
import PixAsaasModal from '../../pages/Motorista/Entregas/PixAsaasModal';
import deliveryService from '../../services/deliveryService';
import vendedorService from '../../services/vendedorService';
import { somenteAtivos } from '../../utils/vendedoresFiltro';
import { fmtNumero } from '../../utils/numeroPedido';
import { textoClienteSaida } from '../../utils/nomeNotaSaida';
import {
    reais, centavos, diaMes, diaMesDeDia, ehNomeDePix, mensagemDoErro, CODIGOS_FECHAR_E_RECARREGAR,
    avisoDoRecebimento, temPonteiroFino, podeSerResponsavel
} from '../../utils/entregaCaixa';

const TOLERANCIA = 0.05;
const GRUPOS = ['Condições de Pagamento', 'Formas de Entrega'];
const opcoesDeQuemCobra = (acerto) => `${acerto ? 'Quem recebeu' : 'Eu mesmo'}, Escritório ou Vendedor`;

let seqLinha = 0;
const novaLinha = (selectId, valor = '') => ({
    // Quem vai cobrar nasce VAZIO: a pessoa tem que escolher (ninguém fica devendo por padrão)
    key: ++seqLinha, selectId: selectId || '', valor, papel: '', vendedorId: ''
});

/**
 * O que acontece com as linhas digitadas quando o servidor manda a conta de novo
 * (abertura, PIX confirmado, troca de "Quem recebeu?", recusa 409).
 * Conta igual → nada digitado se perde. Conta mudou → ajusta para caber no que falta.
 */
const ajustarLinhas = (linhas, faltaAntes, d) => {
    if (!(d.saldoAReceber > 0) || !(d.falta > 0)) return [];
    const formas = new Set((d.formas || []).map(f => f.selectId));
    const validas = linhas.map(l => (l.selectId && !formas.has(l.selectId) ? { ...l, selectId: '' } : l));
    if (faltaAntes === d.falta) return validas;
    if (validas.length <= 1) {
        return [{ ...(validas[0] || novaLinha(d.formaPrevistaId)), valor: d.falta.toFixed(2) }];
    }
    let sobra = d.falta;
    const ajustadas = [];
    for (const l of validas) {
        const usa = centavos(Math.min(Number(l.valor) || 0, sobra));
        sobra = centavos(sobra - usa);
        if (usa > 0) ajustadas.push({ ...l, valor: usa.toFixed(2) });
    }
    return ajustadas;
};

const Faixa = ({ tom = 'info', Icone = Info, children, ...resto }) => {
    const cores = {
        info: 'bg-gray-50 border-gray-200 text-gray-700',
        ok: 'bg-mint/60 border-primary/30 text-primaryDark',
        atencao: 'bg-amber-50 border-amber-300 text-amber-900',
        erro: 'bg-red-50 border-red-200 text-red-800'
    };
    return (
        <div className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[13px] leading-snug ${cores[tom]}`} {...resto}>
            <Icone className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 break-words">{children}</div>
        </div>
    );
};

// Pagamento que já existe: só informação, ninguém altera
const LinhaTravada = ({ forma, texto, valor, banco }) => (
    <div className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${banco ? 'bg-green-50 border-green-200' : 'bg-gray-50 border-gray-200'}`}>
        <div className="flex items-center gap-2 min-w-0">
            <CheckCircle className={`h-6 w-6 shrink-0 ${banco ? 'text-green-600' : 'text-gray-500'}`} />
            <div className="min-w-0">
                <p className={`text-sm font-bold break-words ${banco ? 'text-green-800' : 'text-gray-800'}`}>{forma}</p>
                {texto && <p className={`text-[11px] font-bold uppercase ${banco ? 'text-green-700' : 'text-gray-600'}`}>{texto}</p>}
            </div>
        </div>
        <span className={`text-lg font-black font-mono whitespace-nowrap ${banco ? 'text-green-700' : 'text-gray-700'}`}>{reais(valor)}</span>
    </div>
);

/**
 * "Como o cliente pagou?" (modo DELIVERY — quem marca recebe) e "Lançar no caixa"
 * (modo ACERTO — escolhe quem recebeu). Nada é gravado e nenhum aviso sai antes do botão
 * de confirmar dar certo. A conta, as formas, as permissões e os bloqueios vêm do servidor.
 *
 * onConcluido()    gravou: fechar e recarregar
 * onFechar()       fechar sem gravar
 * onVoltar()       (DELIVERY) volta para "Mover pedido"
 * onPedidoMudou()  recarregar o que está atrás (PIX confirmado, recusa do servidor)
 */
export default function JanelaRecebimento({ pedidoId, modo = 'DELIVERY', avisar, onConcluido, onFechar, onVoltar, onPedidoMudou }) {
    const acerto = modo === 'ACERTO';
    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [erroCarga, setErroCarga] = useState('');
    const [recebedorId, setRecebedorId] = useState('');
    const [linhas, setLinhas] = useState([]);
    const [erro, setErro] = useState('');
    const [enviando, setEnviando] = useState(false);
    const [pixAberto, setPixAberto] = useState(false);
    const [vendedoresExtra, setVendedoresExtra] = useState([]);
    const travaRef = useRef(false);     // trava síncrona contra clique duplo
    const seqRef = useRef(0);           // resposta velha (troca rápida de recebedor) é ignorada
    const faltaRef = useRef(null);
    const linhasRef = useRef(null);
    const focoRef = useRef(null);       // para onde o cursor vai depois do próximo desenho
    const abriuRef = useRef(false);
    const mudouRef = useRef(onPedidoMudou);
    mudouRef.current = onPedidoMudou;

    const carregar = useCallback(async (usuarioId) => {
        const seq = ++seqRef.current;
        setCarregando(true);
        setErroCarga('');
        try {
            const d = await deliveryService.recebimento(pedidoId, { modo, usuarioId });
            if (seq !== seqRef.current) return;
            const faltaAntes = faltaRef.current;
            faltaRef.current = d.falta;
            setLinhas(atual => ajustarLinhas(atual, faltaAntes, d));
            setDados(d);
            // O pedido mudou antes de a janela abrir: o quadro atrás precisa se acertar
            if ((d.bloqueios || []).some(b => CODIGOS_FECHAR_E_RECARREGAR.has(b.codigo))) mudouRef.current?.();
            return d;
        } catch (e) {
            if (seq !== seqRef.current) return;
            setErroCarga(mensagemDoErro(e, 'Não deu para buscar o pedido. Confira a internet e tente de novo.'));
        } finally {
            if (seq === seqRef.current) setCarregando(false);
        }
    }, [pedidoId, modo]);

    useEffect(() => { carregar(recebedorId); }, [carregar, recebedorId]);

    const formas = dados?.formas || [];
    const formaDe = (l) => formas.find(f => f.selectId === l.selectId) || null;
    const bloqueios = dados?.bloqueios || [];
    const bloqueado = bloqueios.length > 0;
    const falta = Number(dados?.falta || 0);
    const saldo = Number(dados?.saldoAReceber || 0);
    const travadas = dados?.linhasTravadas || [];
    const mostraLinhas = !!dados && !bloqueado && falta > 0;
    const soma = centavos(linhas.reduce((s, l) => s + (Number(l.valor) || 0), 0));
    const resta = centavos(falta - soma);
    const fecha = !(falta > 0) || Math.abs(resta) <= TOLERANCIA;
    const podeEnviar = !!dados && !carregando && !erroCarga && dados.podeConfirmar && fecha;
    const semFormaLivre = formas.every(f => linhas.some(l => l.selectId === f.selectId));

    // "Quem vai cobrar → Vendedor": o servidor só manda a lista quando alguma forma está marcada
    // para vendedor. Como na tela do motorista, o botão não depende dessa marcação — busca a lista,
    // com o mesmo corte do servidor (nunca usuário externo nem agente).
    const faltaListaVendedores = formas.some(f => f.exigeResponsavel) && !(dados?.vendedores?.length > 0);
    useEffect(() => {
        if (!faltaListaVendedores) return undefined;
        let vivo = true;
        vendedorService.listarAtivos()
            .then(lista => { if (vivo) setVendedoresExtra(somenteAtivos(lista).filter(podeSerResponsavel)); })
            .catch(() => { /* sem a lista, "Eu mesmo" e "Escritório" continuam valendo */ });
        return () => { vivo = false; };
    }, [faltaListaVendedores]);
    // A lista do servidor manda; a busca só entra quando ele não mandou nenhuma
    const listaVendedores = dados?.vendedores?.length ? dados.vendedores : vendedoresExtra;

    // Cursor: na abertura (só com mouse, para não abrir o teclado do celular) e depois de mexer nas linhas
    useEffect(() => {
        const raiz = linhasRef.current;
        if (!raiz) return;
        const alvo = focoRef.current;
        if (alvo) {
            focoRef.current = null;
            raiz.querySelector(alvo)?.focus();
        } else if (!abriuRef.current && mostraLinhas && temPonteiroFino()) {
            const campo = raiz.querySelector('input[data-valor]');
            if (campo) { campo.focus(); campo.select(); }
        }
        if (mostraLinhas) abriuRef.current = true;
    });

    const mudarLinha = (key, patch) => { setErro(''); setLinhas(atual => atual.map(l => (l.key === key ? { ...l, ...patch } : l))); };
    // Forma escolhida: o cursor vai para o próximo passo (quem cobra, ou o valor)
    const escolherForma = (l, selectId) => {
        if (selectId === l.selectId) return; // mesma forma: não apaga "quem cobra"
        const forma = formas.find(f => f.selectId === selectId);
        // Só com mouse/teclado: no toque, mexer o cursor abriria o teclado ou pareceria opção marcada
        if (forma && temPonteiroFino()) {
            focoRef.current = `[data-linha="${l.key}"] ${forma.exigeResponsavel ? '[data-papel] button' : 'input[data-valor]'}`;
        }
        mudarLinha(l.key, { selectId, papel: '', vendedorId: '' });
    };
    const faltaQuemCobra = linhas.find(l => formaDe(l)?.exigeResponsavel && !l.papel) || null;
    const adicionar = () => {
        const nova = novaLinha('', resta > 0 ? resta.toFixed(2) : '');
        focoRef.current = `[data-linha="${nova.key}"] [data-forma] button`;
        setLinhas(atual => [...atual, nova]);
    };
    const remover = (key) => {
        focoRef.current = '[data-adicionar]';
        setLinhas(atual => atual.filter(l => l.key !== key));
    };

    const validar = () => {
        if (!(falta > 0)) return '';
        if (linhas.some(l => !formaDe(l))) return 'Escolha como o cliente pagou em todas as linhas.';
        if (linhas.some(l => !(Number(l.valor) > 0))) return 'Cada linha precisa de um valor maior que zero. Apague a linha vazia.';
        if (faltaQuemCobra) return `Escolha quem vai cobrar o valor de “${formaDe(faltaQuemCobra).nome}”: ${opcoesDeQuemCobra(acerto)}.`;
        if (linhas.some(l => formaDe(l).exigeResponsavel && l.papel === 'VENDEDOR' && !l.vendedorId)) return 'Escolha qual vendedor vai cobrar.';
        return '';
    };
    // Recusa na própria tela: o cursor vai para o que falta preencher
    const mostrarOQueFalta = () => {
        const semVendedor = linhas.find(l => formaDe(l)?.exigeResponsavel && l.papel === 'VENDEDOR' && !l.vendedorId);
        const semForma = linhas.find(l => !formaDe(l));
        const semValor = linhas.find(l => !(Number(l.valor) > 0));
        const seletor = semForma ? `[data-linha="${semForma.key}"] [data-forma] button`
            : semValor ? `[data-linha="${semValor.key}"] input[data-valor]`
                : faltaQuemCobra ? `[data-linha="${faltaQuemCobra.key}"] [data-papel] button`
                    : semVendedor ? `[data-linha="${semVendedor.key}"] [data-vendedor] button` : null;
        const alvo = seletor && linhasRef.current?.querySelector(seletor);
        if (alvo) { alvo.scrollIntoView({ block: 'center' }); alvo.focus({ preventScroll: true }); }
    };

    // `enviadas`: o que foi digitado na janela, já com o nome da forma e do vendedor
    const avisarResultado = (r, enviadas) => {
        if (r?.semMudanca) {
            toast('Este pedido já estava em Entregue — nada foi lançado agora.', { icon: 'ℹ️', duration: 6000 });
            return;
        }
        const entrega = acerto ? r : r?.entrega;
        const partes = !entrega ? [] : avisoDoRecebimento({
            acerto,
            linhas: enviadas,
            pixBanco: centavos(travadas.reduce((s, l) => s + Number(l.valor || 0), 0)),
            jaPago: centavos(Number(dados?.jaPago || 0)),
            bonificacao: !!dados?.pedido?.bonificacao,
            quem: entrega.caixa?.usuarioNome,
            dia: diaMesDeDia(entrega.caixa?.data)
        });
        const titulo = acerto
            ? (dados?.saldoAReceber === 0 ? 'Pedido marcado como entregue.' : 'Entrega lançada.')
            : 'Entrega registrada.';
        // O envio do WhatsApp é assíncrono e pode ser pulado — nunca afirmar "cliente avisado"
        const aviso = acerto ? [] : [avisar === true && r?.avisarCliente !== false ? 'Aviso ao cliente solicitado.' : 'Sem aviso ao cliente.'];
        toast.success([titulo, ...partes, ...aviso].join('\n'), { duration: 9000, style: { whiteSpace: 'pre-line', maxWidth: 480 } });
        if (entrega?.convertido?.numeroNovo != null) {
            toast.success(`Pedido virou #${entrega.convertido.numeroNovo} — o escritório emite a NF-e`, { duration: 10000 });
        }
    };

    const confirmar = async () => {
        if (travaRef.current || !podeEnviar) return;
        const problema = validar();
        if (problema) { setErro(problema); mostrarOQueFalta(); return; }
        travaRef.current = true;
        setEnviando(true);
        setErro('');
        // As linhas travadas (PIX confirmado) quem acrescenta é o servidor
        const digitadas = falta > 0 ? linhas : [];
        const enviadas = digitadas.map(l => ({
            forma: formaDe(l).nome,
            valor: centavos(l.valor),
            papel: formaDe(l).exigeResponsavel ? l.papel : null,
            vendedorNome: listaVendedores.find(v => v.id === l.vendedorId)?.nome
        }));
        const pagamentos = digitadas.map(l => {
            const forma = formaDe(l);
            const papel = forma.exigeResponsavel ? l.papel : null;
            return {
                formaPagamentoNome: forma.nome,
                formaPagamentoEntregaId: forma.formaPagamentoEntregaId || null,
                valor: centavos(l.valor),
                responsavelPapel: papel,
                vendedorResponsavelId: papel === 'VENDEDOR' ? l.vendedorId : null
            };
        });
        try {
            const r = acerto
                ? await deliveryService.lancarNoCaixa(pedidoId, recebedorId, pagamentos)
                : await deliveryService.moverEtapa(pedidoId, 'ENTREGUE', avisar, { pagamentos });
            avisarResultado(r, enviadas);
            onConcluido(r);
        } catch (e) {
            const codigo = e.response?.data?.codigo;
            const texto = mensagemDoErro(e, 'Sem resposta do servidor. Confira a internet e toque de novo — o app não lança em dobro.');
            if (CODIGOS_FECHAR_E_RECARREGAR.has(codigo)) {
                toast.error(texto, { duration: 9000 });
                onPedidoMudou?.();
                onFechar();
                return;
            }
            setErro(texto);
            travaRef.current = false;
            setEnviando(false);
            // O botão ficou apagado durante o envio e o cursor se soltou: devolve ao valor (ou ao botão)
            setTimeout(() => {
                const janela = document.querySelector('[data-janela-recebimento]');
                if (!janela || (document.activeElement !== document.body && janela.contains(document.activeElement))) return;
                const alvo = (temPonteiroFino() && janela.querySelector('input[data-valor]'))
                    || janela.querySelector('[data-confirmar-recebimento]:not(:disabled)') || janela;
                alvo.focus({ preventScroll: true });
            }, 50);
            // Recusa do servidor: a conta ou o caixa podem ter mudado (o "não fecha" vem como 400).
            // Busca de novo — o que foi digitado continua, a não ser que o valor a receber seja outro.
            if ([400, 409].includes(e.response?.status)) {
                const faltaAntes = faltaRef.current;
                const d = await carregar(recebedorId);
                if (d && d.falta !== faltaAntes) setErro(`O valor a receber mudou para ${reais(d.falta)}. Confira e confirme de novo.`);
            }
        }
    };

    const fecharPix = async () => {
        setPixAberto(false);
        // PIX pago muda a conta (e o especial vira pedido normal, com número novo)
        onPedidoMudou?.();
        await carregar(recebedorId);
        // A janela do QR saiu da tela: com a conta nova desenhada, o cursor volta para o botão de confirmar
        setTimeout(() => {
            const janela = document.querySelector('[data-janela-recebimento]');
            if (!janela || (document.activeElement !== janela && janela.contains(document.activeElement))) return;
            (janela.querySelector('[data-confirmar-recebimento]:not(:disabled)') || janela).focus({ preventScroll: true });
        }, 50);
    };

    // ── Cabeçalho ──
    const pedido = dados?.pedido;
    const soResponsavel = mostraLinhas && linhas.length > 0 && linhas.every(l => formaDe(l)?.exigeResponsavel);
    const finalSubtitulo = !pedido ? '' : acerto
        ? (pedido.etapaEm ? `entregue em ${diaMes(pedido.etapaEm)}` : '')
        : soResponsavel ? 'vai pagar depois'
            : pedido.etapa && pedido.etapa !== 'ENTREGUE' ? `${deliveryService.LABELS[pedido.etapa]} para Entregue` : '';
    const subtitulo = pedido
        ? [`Pedido ${fmtNumero(pedido)}`, textoClienteSaida({ ...pedido, cliente: pedido.clienteNome }), finalSubtitulo].filter(Boolean).join(' · ')
        : (carregando ? 'Buscando o pedido…' : null);
    const caixaFechado = bloqueios.some(b => b.codigo === 'CAIXA_FECHADO');
    const Icone = bloqueado ? (caixaFechado ? Lock : Ban) : (dados && saldo === 0 ? CheckCircle : Wallet);
    const tom = bloqueado ? (caixaFechado ? 'amber' : 'red') : (dados && saldo === 0 ? 'mint' : 'amber');

    const jaPago = centavos(Number(dados?.jaPago || 0) + travadas.reduce((s, l) => s + Number(l.valor || 0), 0));
    const envolvePix = travadas.length > 0
        || (mostraLinhas && linhas.some(l => { const f = formaDe(l); return f && !f.exigeResponsavel && ehNomeDePix(f.nome); }));
    const avisoEspecial = dados?.pix?.avisoEspecial;
    const podeQr = !!dados?.pix?.podeGerar && !bloqueado && falta > 0;
    const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const diaCaixa = dados?.caixa?.data;
    const nomeCaixa = dados?.caixa?.usuarioNome;
    const recebedores = dados?.recebedores || [];
    const textoBotao = !acerto ? 'Confirmar entrega' : (dados && saldo === 0 ? 'Marcar como entregue' : 'Lançar no caixa');
    const erroVisivel = erro && !bloqueios.some(b => b.texto === erro) ? erro : '';
    const dicaRodape = mostraLinhas && !fecha
        ? (resta > 0 ? `Falta registrar ${reais(resta)}` : `Passou ${reais(-resta)} do que falta`)
        : (acerto && dados && !recebedorId && !bloqueado ? 'Escolha quem recebeu para continuar.'
            : (mostraLinhas && faltaQuemCobra ? 'Falta escolher quem vai cobrar.' : ''));
    // Quanto desta tela a pessoa vai prestar: só o que ela recebe agora (o resto fica fora)
    const temParaCobrar = mostraLinhas && linhas.some(l => formaDe(l)?.exigeResponsavel);
    const temRecebido = mostraLinhas && linhas.some(l => !formaDe(l)?.exigeResponsavel);
    const nadaAPrestar = saldo > 0 && !temRecebido && (temParaCobrar || falta === 0);

    const rodape = (
        <>
            <button type="button" onClick={acerto || !onVoltar ? onFechar : onVoltar} disabled={enviando} className={BOTAO_SECUNDARIO}>
                {acerto || !onVoltar ? 'Cancelar' : 'Voltar'}
            </button>
            <button type="button" onClick={confirmar} disabled={!podeEnviar || enviando} className={BOTAO_PRINCIPAL} data-confirmar-recebimento>
                {(enviando || (carregando && dados)) && <Loader2 className="h-4 w-4 animate-spin" />}
                {enviando ? 'Gravando…' : textoBotao}
            </button>
            {(erroVisivel || dicaRodape) && (
                <p
                    role={erroVisivel ? 'alert' : undefined}
                    className={`md:order-first md:mr-auto md:max-w-[60%] text-[13px] font-semibold leading-snug break-words max-h-24 overflow-y-auto ${erroVisivel ? 'text-red-700' : 'text-amber-800'}`}
                >
                    {erroVisivel || dicaRodape}
                </p>
            )}
        </>
    );

    return (
        <JanelaCaixa
            titulo={acerto ? 'Lançar no caixa' : 'Como o cliente pagou?'}
            subtitulo={subtitulo}
            Icone={Icone}
            tom={tom}
            larga={mostraLinhas}
            travada={enviando || pixAberto}
            onFechar={onFechar}
            rodape={rodape}
            data-janela-recebimento
            fora={pixAberto && pedido ? (
                <PixAsaasModal
                    pedido={{ id: pedido.id, numero: pedido.numero, especial: pedido.especial }}
                    valorSugerido={falta}
                    valorMaximo={falta}
                    onRecebido={fecharPix}
                    onClose={fecharPix}
                />
            ) : null}
        >
            {!dados && carregando && (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-500">
                    <Loader2 className="h-5 w-5 animate-spin" /> Buscando o pedido…
                </div>
            )}
            {erroCarga && (
                <div className="mb-3">
                    <Faixa tom="erro" Icone={AlertTriangle}>
                        {erroCarga}
                        <button type="button" onClick={() => carregar(recebedorId)} className="block min-h-[44px] font-bold underline">
                            Tentar de novo
                        </button>
                    </Faixa>
                </div>
            )}

            {dados && (
                <div
                    ref={linhasRef}
                    className={mostraLinhas ? 'grid grid-cols-1 md:grid-cols-2 md:grid-rows-[auto_1fr] gap-x-4 gap-y-3 items-start' : 'space-y-3'}
                >
                    <div className="space-y-3 min-w-0 md:col-start-1">
                        {acerto && (
                            <>
                                <div data-recebedor>
                                    <p className="text-sm font-semibold text-gray-700 mb-1">Quem recebeu? *</p>
                                    <SelectBusca
                                        className="w-full [&>button]:min-h-[44px]"
                                        value={recebedorId}
                                        disabled={enviando}
                                        placeholder="Escolha a pessoa…"
                                        onChange={e => { setErro(''); setRecebedorId(e.target.value); }}
                                    >
                                        <option value="">Escolha a pessoa…</option>
                                        {recebedores.map(r => (
                                            <option key={r.id} value={r.id}>
                                                {`${r.nome}${saldo > 0 ? (!r.temAcessoCaixa ? ' · sem acesso ao Caixa' : r.statusCaixa !== 'ABERTO' ? ' · caixa fechado' : '') : ''}`}
                                            </option>
                                        ))}
                                    </SelectBusca>
                                </div>
                                {recebedorId && saldo > 0 && diaCaixa && dados.caixa?.usuarioId === recebedorId && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 px-3 py-2.5">
                                        <span className="text-sm text-gray-700">
                                            {nadaAPrestar ? 'Fica registrado no caixa de ' : 'Entra no caixa de '}<b>{diaCaixa === hojeSP ? 'hoje, ' : ''}{diaMesDeDia(diaCaixa)}</b>
                                        </span>
                                        <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${dados.caixa.status === 'ABERTO' ? 'bg-blue-100 text-blue-800' : 'bg-yellow-100 text-yellow-800'}`}>
                                            {dados.caixa.status === 'ABERTO' ? 'Aberto' : dados.caixa.status === 'CONFERIDO' ? 'Conferido' : 'Fechado'}
                                        </span>
                                    </div>
                                )}
                            </>
                        )}

                        <div className="bg-house text-white rounded-xl p-4" data-falta-receber>
                            <p className="text-white/70 text-xs font-bold uppercase tracking-wider">Falta receber</p>
                            <p className="text-3xl font-black">{reais(falta)}</p>
                            <p className="text-white/80 text-xs mt-1">
                                Pedido {reais(dados.valorPedido)}
                                {Number(dados.valorDevolvido) > 0 ? ` − devolvido ${reais(dados.valorDevolvido)}` : ''}
                                {` · já pago ${reais(jaPago)}`}
                                {pedido.condicao ? ` · previsto: ${pedido.condicao}` : ''}
                            </p>
                        </div>

                        {Number(dados.valorFrete) > 0 && (
                            <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-[13px] text-gray-700 flex justify-between gap-3">
                                <span>Taxa de entrega (à parte, não está nesta conta)</span>
                                <b className="whitespace-nowrap">{reais(dados.valorFrete)}</b>
                            </div>
                        )}

                        {podeQr && (
                            <div>
                                <button
                                    type="button"
                                    onClick={() => { setErro(''); setPixAberto(true); }}
                                    disabled={enviando || carregando}
                                    data-qr
                                    className="w-full min-h-[44px] rounded-full bg-mint hover:bg-mint/70 text-primaryDark text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                                >
                                    <QrCode className="h-4 w-4" /> Cobrar com QR PIX
                                </button>
                                {avisoEspecial && !envolvePix && (
                                    <p className="text-xs text-red-700 mt-1 px-1">Pedido especial pago por PIX vira pedido com nota fiscal.</p>
                                )}
                            </div>
                        )}

                        {(dados.pagoAntes || []).map((p, i) => (
                            <LinhaTravada key={`antes-${i}`} forma={p.forma} texto={p.texto} valor={p.valor} banco={p.confirmadoPeloBanco} />
                        ))}
                        {travadas.map(l => (
                            <LinhaTravada key={l.cobrancaAsaasId} forma={l.formaPagamentoNome} texto={l.texto} valor={l.valor} banco />
                        ))}
                    </div>

                    {mostraLinhas && (
                        <div className="space-y-3 min-w-0 md:col-start-2 md:row-start-1 md:row-span-2">
                            {linhas.map(l => {
                                const forma = formaDe(l);
                                const usadas = new Set(linhas.filter(x => x.key !== l.key).map(x => x.selectId));
                                const vendedores = listaVendedores;
                                const nomeVendedor = vendedores.find(v => v.id === l.vendedorId)?.nome;
                                return (
                                    <div key={l.key} data-linha={l.key} className="bg-white p-3 rounded-xl border border-gray-200 shadow-sm">
                                        <div className="flex items-center justify-between gap-2 mb-1">
                                            <span className="text-[11px] uppercase font-bold text-gray-500">Como pagou?</span>
                                            <button
                                                type="button"
                                                onClick={() => remover(l.key)}
                                                disabled={enviando}
                                                aria-label="Apagar esta forma de pagamento"
                                                className="h-11 w-11 -my-2 -mr-2 rounded-full text-red-600 hover:bg-red-50 flex items-center justify-center disabled:opacity-40"
                                            >
                                                <Trash2 className="h-4 w-4" />
                                            </button>
                                        </div>
                                        <div data-forma>
                                            <SelectBusca
                                                className="w-full [&>button]:min-h-[44px]"
                                                value={l.selectId}
                                                disabled={enviando}
                                                placeholder="Escolha a forma…"
                                                onChange={e => escolherForma(l, e.target.value)}
                                            >
                                                {GRUPOS.map(grupo => {
                                                    const itens = formas.filter(f => f.grupo === grupo && !usadas.has(f.selectId));
                                                    return itens.length ? (
                                                        <optgroup key={grupo} label={grupo}>
                                                            {itens.map(f => <option key={f.selectId} value={f.selectId}>{f.nome}</option>)}
                                                        </optgroup>
                                                    ) : null;
                                                })}
                                            </SelectBusca>
                                        </div>
                                        <label className="block text-[11px] uppercase font-bold text-gray-500 mt-2">
                                            Valor recebido (R$)
                                            <CampoNumero
                                                step="0.01"
                                                min="0.01"
                                                data-valor
                                                disabled={enviando}
                                                value={l.valor}
                                                onChange={e => mudarLinha(l.key, { valor: e.target.value })}
                                                onFocus={e => e.target.select()}
                                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmar(); } }}
                                                className="mt-1 w-full min-h-[44px] rounded bg-mint/40 border-b-2 border-mint focus:border-primary px-2 font-mono text-xl font-bold text-primaryDark outline-none"
                                            />
                                        </label>

                                        {forma?.exigeResponsavel && (
                                            <div className="mt-3 pt-3 border-t border-gray-100">
                                                <p className="text-[11px] uppercase font-bold text-gray-500">Quem vai cobrar este valor?</p>
                                                <div className="grid grid-cols-3 gap-2 mt-2" role="group" aria-label="Quem vai cobrar este valor?" data-papel>
                                                    {[
                                                        { valor: 'MOTORISTA', texto: acerto ? 'Quem recebeu' : 'Eu mesmo', ativa: true },
                                                        { valor: 'ESCRITORIO', texto: 'Escritório', ativa: true },
                                                        { valor: 'VENDEDOR', texto: 'Vendedor', ativa: vendedores.length > 0 }
                                                    ].map(op => (
                                                        <button
                                                            key={op.valor}
                                                            type="button"
                                                            aria-pressed={l.papel === op.valor}
                                                            disabled={!op.ativa || enviando}
                                                            onClick={() => {
                                                                if (op.valor === 'VENDEDOR' && temPonteiroFino()) focoRef.current = `[data-linha="${l.key}"] [data-vendedor] button`;
                                                                mudarLinha(l.key, { papel: op.valor, vendedorId: op.valor === 'VENDEDOR' ? l.vendedorId : '' });
                                                            }}
                                                            className={`min-h-[44px] px-1 rounded-full text-xs font-bold border disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-primaryDark ${l.papel === op.valor
                                                                ? 'bg-primary border-primary text-white'
                                                                : l.papel ? 'bg-white border-gray-300 text-gray-700' : 'bg-white border-amber-500 text-gray-800'}`}
                                                        >
                                                            {op.texto}
                                                        </button>
                                                    ))}
                                                </div>
                                                {l.papel === 'VENDEDOR' && (
                                                    <div data-vendedor className="mt-2">
                                                        <SelectBusca
                                                            className="w-full [&>button]:min-h-[44px]"
                                                            value={l.vendedorId}
                                                            disabled={enviando}
                                                            placeholder="Qual vendedor?"
                                                            onChange={e => mudarLinha(l.key, { vendedorId: e.target.value })}
                                                        >
                                                            <option value="">Qual vendedor?</option>
                                                            {vendedores.map(v => <option key={v.id} value={v.id}>{v.nome}</option>)}
                                                        </SelectBusca>
                                                    </div>
                                                )}
                                                <p className={`text-xs mt-2 ${l.papel ? 'text-gray-600' : 'font-semibold text-amber-800'}`}>
                                                    {!l.papel && `Escolha uma opção: ${opcoesDeQuemCobra(acerto)}.`}
                                                    {l.papel === 'MOTORISTA' && (acerto
                                                        ? `Fica no nome de quem recebeu${recebedorId && nomeCaixa ? ` (${nomeCaixa})` : ''} para cobrar depois.`
                                                        : `Fica no seu nome${nomeCaixa ? ` (${nomeCaixa})` : ''} para cobrar depois.`)}
                                                    {l.papel === 'ESCRITORIO' && 'Fica com o escritório para cobrar depois.'}
                                                    {l.papel === 'VENDEDOR' && (nomeVendedor
                                                        ? `Fica no nome de ${nomeVendedor} para cobrar depois.`
                                                        : 'Escolha o vendedor que vai cobrar.')}
                                                    {' '}A conta continua em aberto{l.papel ? ' e este valor não entra no que se presta no caixa' : ''}.
                                                </p>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                            {!semFormaLivre && (
                                <button
                                    type="button"
                                    data-adicionar
                                    onClick={adicionar}
                                    disabled={enviando}
                                    className="w-full min-h-[44px] rounded-full border border-dashed border-primary text-primary hover:bg-mint/30 text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-40"
                                >
                                    <Plus className="h-4 w-4" /> {linhas.length ? 'Outra forma de pagamento' : 'Adicionar forma de pagamento'}
                                </button>
                            )}
                            <div className={`flex justify-between items-center gap-2 rounded-xl border px-3 py-2 ${fecha ? 'bg-green-50 border-green-200 text-green-800' : resta > 0 ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-red-50 border-red-200 text-red-800'}`} data-falta-registrar>
                                <span className="text-sm font-semibold">{resta < -TOLERANCIA ? 'Passou do valor' : 'Falta registrar'}</span>
                                <span className="font-black whitespace-nowrap">{reais(Math.abs(fecha ? 0 : resta))}</span>
                            </div>
                        </div>
                    )}

                    <div className={`space-y-3 min-w-0 ${mostraLinhas ? 'md:col-start-1 md:row-start-2' : ''}`}>
                        {avisoEspecial && saldo > 0 && envolvePix && !bloqueado && (
                            <Faixa tom="erro" Icone={AlertTriangle}>{avisoEspecial}</Faixa>
                        )}
                        {(dados.avisos || []).map((a, i) => (
                            <Faixa key={`aviso-${i}`} tom={a.tipo === 'INFO' ? 'info' : 'atencao'} Icone={a.tipo === 'INFO' ? Info : AlertTriangle}>{a.texto}</Faixa>
                        ))}
                        {bloqueios.map(b => (
                            <Faixa key={b.codigo} tom="erro" Icone={b.codigo === 'CAIXA_FECHADO' ? Lock : Ban} role="alert">
                                <b>{b.texto}</b>
                                {['CAIXA_FECHADO', 'SEM_ACESSO_CAIXA'].includes(b.codigo) && (
                                    <button type="button" onClick={() => { setErro(''); carregar(recebedorId); }} disabled={carregando} className="block min-h-[44px] font-bold underline disabled:opacity-50">
                                        {carregando ? 'Conferindo…' : 'Já liberaram: conferir de novo'}
                                    </button>
                                )}
                            </Faixa>
                        ))}
                        {!bloqueado && saldo === 0 && (
                            <Faixa tom="ok" Icone={CheckCircle}>
                                {pedido.bonificacao
                                    ? <><b>Bonificação:</b> não há nada para receber.</>
                                    : jaPago > 0
                                        ? <><b>Já está pago:</b> {acerto ? 'o pedido só será marcado como entregue. Não entra valor no caixa.' : 'nada para receber e nada para conferir no caixa.'}</>
                                        : <><b>Nada para receber</b> por este pedido.</>}
                            </Faixa>
                        )}
                        {!bloqueado && saldo > 0 && falta === 0 && (
                            <Faixa tom="ok" Icone={CheckCircle}><b>PIX confirmado pelo banco.</b> É só confirmar.</Faixa>
                        )}
                        {!acerto && !bloqueado && saldo > 0 && diaCaixa && (
                            <Faixa tom="ok" Icone={Wallet} data-faixa-caixa>
                                {nadaAPrestar ? 'A entrega fica registrada no ' : 'Este recebimento vai para o '}
                                <b>seu caixa {diaCaixa === hojeSP ? 'de hoje' : 'do dia'}</b>: {nomeCaixa ? `${nomeCaixa}, ` : ''}{diaMesDeDia(diaCaixa)}.
                                {nadaAPrestar
                                    ? (temParaCobrar ? ' O valor fica em aberto: você não presta nada por ele.' : ' O banco já confirmou o PIX: você não presta nada por ele.')
                                    : (temParaCobrar || travadas.length > 0 ? ' Você presta só o que receber agora: valor em aberto e PIX confirmado pelo banco ficam de fora.' : '')}
                            </Faixa>
                        )}
                    </div>
                </div>
            )}
        </JanelaCaixa>
    );
}
