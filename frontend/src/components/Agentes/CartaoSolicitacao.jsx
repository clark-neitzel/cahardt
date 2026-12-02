import React, { useMemo, useState } from 'react';
import { Bot, ExternalLink, Check, X, ChevronDown, ChevronRight, AlertTriangle, RotateCcw, CheckCircle2, XCircle, HelpCircle, Clock, Hourglass } from 'lucide-react';
import { ModalBase, BtnPrimario, BtnSecundario, BtnPerigo, BtnPerigoContorno } from '../../pages/Admin/Agentes/ModalBase';
import { AnexoSolicitacao } from './AnexoSolicitacao';
import { fmtDataHora, haQuanto, expiraEmTexto, jsonLegivel, resumoLimpo } from '../../pages/Admin/Agentes/util';

// Cartão de solicitação do agente de IA (Luke), COMPARTILHADO por:
//  - Admin → Solicitações dos agentes (pages/Admin/Agentes/SolicitacoesAgente.jsx)
//  - Chat do Luke → aba "Autorizações" e cartão dentro da conversa (components/Luke/*)
// As travas de segurança vivem aqui e no hook useDecisaoSolicitacao: confirmação "mudou desde o pedido",
// aviso forte ao repetir, "não sei se foi executado" em falha de rede. Não duplicar em outro lugar.
// `compacto` só muda o espaçamento (cabe no painel do chat); o conteúdo é o mesmo.

export const STATUS = {
    PENDENTE: { rotulo: 'Aguardando autorização', cor: 'bg-blue-100 text-blue-800' },
    EXECUTANDO: { rotulo: 'Executando…', cor: 'bg-blue-100 text-blue-800' },
    AUTORIZADA: { rotulo: 'Autorizada', cor: 'bg-green-100 text-green-800' },
    RECUSADA: { rotulo: 'Recusada', cor: 'bg-gray-100 text-gray-700' },
    ERRO: { rotulo: 'Erro ao executar', cor: 'bg-red-100 text-red-700' },
    ERRO_INDETERMINADO: { rotulo: 'Resultado incerto', cor: 'bg-amber-100 text-amber-700' },
    EXPIRADA: { rotulo: 'Expirada', cor: 'bg-gray-100 text-gray-700' },
};

// Rota de dentro do app: começa com "/", não é "//dominio" e não tem barra invertida (alguns navegadores tratam "\" como "/").
export const rotaSegura = (r) => typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') && !r.includes('\\');

export const horaCurta = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
};

// Erro sem resposta (rede/timeout) ou 5xx: o servidor PODE ter executado a ação. Nunca presumir que falhou.
export const falhaIncerta = (e) => !e?.response || e.response.status >= 500;

// ids devolvidos pela ação (array, objeto ou valor solto) -> texto
function idsEmTexto(ids) {
    if (ids == null || ids === '') return '';
    if (Array.isArray(ids)) return ids.filter((x) => x != null).join(', ');
    if (typeof ids === 'object') return Object.entries(ids).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
    return String(ids);
}

function mensagemDoResultado(r) {
    if (!r) return '';
    if (typeof r === 'string') return r;
    const m = r.error || r.erro || r.message || r.mensagem;
    return typeof m === 'string' ? m : '';
}


// ── Texto claro: título, frase por área e estado vivo ──

const pareceTecnico = (t) => /^\s*(GET|POST|PUT|PATCH|DELETE)\b|\/api\//i.test(String(t || ''));
const NOMES_AREA = {
    'conciliacao-bancaria': 'Conciliação bancária', 'contas-pagar': 'Contas a pagar', 'contas-receber': 'Contas a receber',
    pedidos: 'Pedidos', clientes: 'Clientes', produtos: 'Produtos', estoque: 'Estoque', financeiro: 'Financeiro',
    'notas-fiscais': 'Notas fiscais', tarefas: 'Tarefas', rh: 'RH', caixa: 'Caixa', expedicao: 'Expedição',
    compras: 'Compras', fornecedores: 'Fornecedores', vendedores: 'Vendedores', leads: 'Leads',
};

// "/api/conciliacao-bancaria/despesas-lote" -> "Conciliação bancária"
export function areaDoCaminho(caminho) {
    const seg = String(caminho || '').split('?')[0].split('/').filter(Boolean).filter((x) => x.toLowerCase() !== 'api' && !/^v\d+$/i.test(x) && !x.startsWith(':'))[0] || '';
    if (!seg) return '';
    if (NOMES_AREA[seg]) return NOMES_AREA[seg];
    const t = seg.replace(/[-_]+/g, ' ').trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
}

// Título e subtítulo que a pessoa entende — NUNCA "POST /api/...".
// Ordem: descricao.titulo -> rótulo humano -> resumo -> frase montada pelo método+caminho.
export function tituloDaSolicitacao(item) {
    const d = item?.descricao && typeof item.descricao === 'object' ? item.descricao : null;
    const resumoCurto = d && typeof d.resumoCurto === 'string' ? d.resumoCurto.trim() : '';
    const dTitulo = d && typeof d.titulo === 'string' ? d.titulo.trim() : '';
    if (dTitulo && !pareceTecnico(dTitulo)) return { titulo: dTitulo, subtitulo: pareceTecnico(resumoCurto) ? '' : resumoCurto };
    const rotulo = String(item?.rotulo || '').trim();
    if (rotulo && !pareceTecnico(rotulo)) return { titulo: rotulo, subtitulo: resumoLimpo(item) && !pareceTecnico(resumoLimpo(item)) ? resumoLimpo(item) : '' };
    const resumo = String(item?.resumo || '').trim();
    if (resumo && !pareceTecnico(resumo)) return { titulo: resumo, subtitulo: '' };
    const area = areaDoCaminho(item?.caminho || item?.chave);
    return { titulo: `Ação do ${item?.agenteNome || 'Luke'}${area ? ` em ${area}` : ''}`, subtitulo: '' };
}

// Estado "ao vivo" com o mesmo vocabulário no cartão, na conversa e nos avisos do chat.
// tom: azul | ambar | verde | verm | cinza.  `pilula` = frase do aviso do chat ("Clarkson autorizou · executando…").
// desfecho (aditivo do backend): { tipo: 'TOTAL'|'PARCIAL'|'NADA', feitos?, falhas? } — feitos/falhas podem ser número ou lista.
// Campo ausente ou desconhecido = TOTAL (como sempre foi).
const contar = (v) => (Array.isArray(v) ? v.length : Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
export function lerDesfecho(d) {
    const tipo = d && typeof d === 'object' ? String(d.tipo || '').toUpperCase() : '';
    const feitos = contar(d?.feitos);
    const falhas = contar(d?.falhas);
    return {
        tipo: tipo === 'PARCIAL' || tipo === 'NADA' ? tipo : 'TOTAL',
        feitos, falhas,
        listaFalhas: Array.isArray(d?.falhas) ? d.falhas : [],
        listaFeitos: Array.isArray(d?.feitos) ? d.feitos : [],
    };
}
// um item de lista (string ou objeto) -> texto curto; nunca "[object Object]"
export function textoDeItem(x) {
    if (x == null) return '';
    if (typeof x === 'string' || typeof x === 'number') return String(x);
    if (typeof x === 'object') {
        const quem = x.id ?? x.lancamentoId ?? x.descricao ?? x.texto;
        const porque = x.motivo ?? x.erro ?? x.error ?? x.mensagem;
        const t = [quem, porque].filter((v) => typeof v === 'string' || typeof v === 'number').join(' — ');
        if (t) return t;
        try { return JSON.stringify(x).slice(0, 140); } catch { return ''; }
    }
    return '';
}

export function estadoVivo({ status, porNome, observacao, mensagemErro, executando = false, ok = true, pilula = false, desfecho = null, confere = false }) {
    const por = typeof porNome === 'string' && porNome.trim() ? porNome.trim() : '';
    const obs = typeof observacao === 'string' && observacao.trim() ? observacao.trim() : '';
    if (executando || status === 'EXECUTANDO') {
        const txt = por ? (pilula ? `${por} autorizou · executando…` : `Autorizado por ${por} · executando…`) : 'Executando…';
        return { tom: 'ambar', carga: true, icone: 'relogio', texto: txt, curto: 'Executando…' };
    }
    switch (status) {
        case 'PENDENTE': return { tom: 'azul', icone: 'espera', texto: 'Aguardando autorização', curto: 'Aguardando autorização' };
        case 'AUTORIZADA': {
            const d = lerDesfecho(desfecho);
            if (d.tipo === 'PARCIAL') {
                const total = d.feitos != null && d.falhas != null ? d.feitos + d.falhas : null;
                const base = d.feitos != null && total != null ? `Feito em parte — ${d.feitos} de ${total}` : 'Feito em parte';
                return { tom: 'ambar', icone: 'duvida', texto: confere ? `${base}. A administração vai conferir o restante.` : base, curto: 'Feito em parte', desfecho: 'PARCIAL' };
            }
            if (d.tipo === 'NADA') return { tom: 'verm', icone: 'erro', texto: confere ? 'Nada foi feito. A administração vai conferir.' : 'Nada foi feito', curto: 'Nada foi feito', desfecho: 'NADA' };
            return ok
                ? { tom: 'verde', icone: 'feito', texto: 'Feito ✓', curto: 'Feito ✓' }
                : { tom: 'verde', icone: 'feito', texto: 'Autorizada', curto: 'Autorizada' };
        }
        case 'RECUSADA': return { tom: 'verm', icone: 'recusa', texto: `${por ? (pilula ? `${por} recusou` : `Recusado por ${por}`) : 'Recusado'}${obs ? ` — ${obs}` : ''}`, curto: 'Recusado' };
        case 'ERRO': {
            const base = `Deu erro ao executar${mensagemErro ? `: ${mensagemErro}` : ''}`;
            const jaDiz = /administra[cç][aã]o/i.test(base);
            return { tom: 'verm', icone: 'erro', texto: confere && !jaDiz ? `${base}${/[.!?]$/.test(base) ? '' : '.'} A administração vai conferir.` : base, curto: 'Deu erro ao executar' };
        }
        case 'ERRO_INDETERMINADO': return { tom: 'ambar', icone: 'duvida', texto: 'Resultado incerto — confira antes de tentar de novo', curto: 'Resultado incerto' };
        case 'EXPIRADA': return { tom: 'cinza', icone: 'espera', texto: 'Expirou sem decisão', curto: 'Expirou' };
        default: return { tom: 'cinza', icone: 'espera', texto: String(status || ''), curto: String(status || '') };
    }
}

export const TOM_FAIXA = {
    azul: 'bg-blue-50 border-blue-200 text-blue-900',
    ambar: 'bg-amber-50 border-amber-200 text-amber-900',
    verde: 'bg-green-50 border-green-200 text-green-900',
    verm: 'bg-red-50 border-red-200 text-red-900',
    cinza: 'bg-gray-50 border-gray-200 text-gray-700',
};

export function IconeEstado({ icone, carga, className = 'h-4 w-4 shrink-0' }) {
    if (carga) return <span className={`inline-block h-2.5 w-2.5 rounded-full bg-amber-500 animate-pulse shrink-0`} aria-hidden="true" />;
    const C = { feito: CheckCircle2, recusa: XCircle, erro: AlertTriangle, duvida: HelpCircle, espera: Clock, relogio: Hourglass }[icone] || Clock;
    return <C className={className} aria-hidden="true" />;
}

// "Esta função sempre pede autorização: lote de despesas." / "Pede autorização por segurança: lote de despesas."
// -> "é uma função que sempre pede — lote de despesas." / "por segurança — lote de despesas."
const motivoLimpo = (m) => {
    const t = String(m).trim();
    const r = t
        .replace(/^esta fun[cç][aã]o sempre pede autoriza[cç][aã]o:?\s*/i, 'função que sempre pede — ')
        .replace(/^pede autoriza[cç][aã]o por seguran[cç]a:?\s*/i, 'por segurança — ');
    return r.replace(/\s+—\s*$/, '') || t;
};

// Linhas, total, itens, alerta e "por que pede autorização" — o que a pessoa precisa saber para decidir.
export function DescricaoSolicitacao({ item, compacto = false, ocultarAnexo = false }) {
    const d = item?.descricao && typeof item.descricao === 'object' ? item.descricao : null;
    const txt = (v) => (v == null ? '' : String(v));
    const linhas = Array.isArray(d?.linhas) ? d.linhas.filter((l) => l && txt(l.rotulo) && txt(l.valor) && !(ocultarAnexo && txt(l.rotulo).trim().toLowerCase() === 'anexo')) : [];
    const total = d?.total && typeof d.total === 'object' && txt(d.total.valor) ? d.total : null;
    const itens = Array.isArray(d?.itens) ? d.itens.map((i) => (typeof i === 'string' ? i : typeof i?.texto === 'string' ? i.texto : '')).filter(Boolean) : [];
    const restantes = Number(d?.itensRestantes) > 0 ? Number(d.itensRestantes) : 0;
    const alerta = txt(d?.alerta).trim();
    const motivo = txt(item?.motivoPede || d?.motivoPede).trim();
    if (!linhas.length && !total && !itens.length && !alerta && !motivo) return null;
    return (
        <div className="space-y-2" data-testid="descricao">
            {linhas.length > 0 && (
                <dl className={`grid grid-cols-1 ${compacto ? '' : 'md:grid-cols-2'} gap-x-6 gap-y-1 text-sm`} data-testid="descricao-linhas">
                    {linhas.map((l, i) => (
                        <div key={i} className="min-w-0 break-words">
                            <dt className="inline text-gray-500">{txt(l.rotulo)}: </dt>
                            <dd className="inline font-medium text-gray-900">{txt(l.valor)}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {total && (
                <div className="flex items-baseline justify-between gap-3 rounded-lg bg-mint/50 border border-primary/20 px-3 py-2" data-testid="descricao-total">
                    <span className="text-sm font-semibold text-gray-800">{txt(total.rotulo) || 'Total'}</span>
                    <span className="text-lg font-bold text-primaryDark whitespace-nowrap tabular-nums">{txt(total.valor)}</span>
                </div>
            )}
            {itens.length > 0 && (
                <ul className="text-xs text-gray-700 space-y-0.5 list-disc pl-4" data-testid="descricao-itens">
                    {itens.map((t, i) => <li key={i} className="break-words">{t}</li>)}
                    {restantes > 0 && <li className="list-none -ml-4 pl-4 text-gray-500">+ {restantes} {restantes === 1 ? 'outro' : 'outros'}</li>}
                </ul>
            )}
            {alerta && <Aviso testid="descricao-alerta">{alerta}</Aviso>}
            {motivo && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-900" data-testid="motivo-pede">
                    <b>Por que pede autorização:</b> {motivoLimpo(motivo)}
                </div>
            )}
        </div>
    );
}

export function Bloco({ titulo, valor }) {
    return (
        <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-1">{titulo}</p>
            <pre className="text-xs leading-relaxed bg-gray-50 border border-gray-200 rounded-lg p-2.5 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">{valor || '(vazio)'}</pre>
        </div>
    );
}

export const Aviso = ({ children, testid, cor = 'amber' }) => (
    <div className={`flex gap-2 rounded-lg border p-2.5 text-sm ${cor === 'red' ? 'bg-red-50 border-red-200 text-red-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`} data-testid={testid}>
        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
        <div className="min-w-0">{children}</div>
    </div>
);

// "POST /api/x" + ?query em destaque (o dono precisa ver coisas como ?forcar=1)
export function Endereco({ item, testid = 'query' }) {
    return (
        <p className="text-[11px] text-gray-500 font-mono mt-1 break-all">
            {item.metodo} {item.caminho}
            {item.query ? <span className="ml-0.5 px-1 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-xs" data-testid={testid || undefined}>?{item.query}</span> : null}
        </p>
    );
}

function Resultado({ item }) {
    const [ver, setVer] = useState(false);
    if (!['AUTORIZADA', 'ERRO', 'ERRO_INDETERMINADO'].includes(item.status)) return null;
    const st = item.resultadoStatus;
    const ok = st != null && st >= 200 && st < 300;
    const msg = item.mensagemErro || mensagemDoResultado(item.resultado);
    const des = item.status === 'AUTORIZADA' ? lerDesfecho(item.desfecho) : lerDesfecho(null);
    const comFalhas = des.tipo !== 'TOTAL' || (des.falhas != null && des.falhas > 0);
    // com falhas, ids de `idsResultado` podem ser das falhas: só mostra "Registro(s) gerado(s)" quando o desfecho diz quais foram feitos
    const ids = comFalhas ? (des.listaFeitos.length ? des.listaFeitos.map(textoDeItem).filter(Boolean).join(', ') : '') : idsEmTexto(item.idsResultado);
    const destaque = (st != null && st >= 500) || item.status === 'ERRO_INDETERMINADO';
    const parcial = item.status === 'AUTORIZADA' && comFalhas;
    const feitosTxt = des.feitos != null ? `${des.feitos} feito${des.feitos === 1 ? '' : 's'}` : null;
    const falhasTxt = des.falhas != null ? `${des.falhas} falha${des.falhas === 1 ? '' : 's'}` : null;
    return (
        <div className={`rounded-lg border p-3 text-sm ${parcial ? (des.tipo === 'NADA' ? 'bg-red-50 border-red-200 text-red-900' : 'bg-amber-50 border-amber-200 text-amber-900') : item.status === 'AUTORIZADA' && ok ? 'bg-green-50 border-green-200 text-green-900' : item.status === 'ERRO_INDETERMINADO' ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-red-50 border-red-200 text-red-900'}`} data-testid="resultado">
            <p className="font-semibold">
                {parcial && (des.tipo === 'NADA' ? 'Nada foi feito' : 'Feito em parte')}
                {parcial && (feitosTxt || falhasTxt) && <span className="font-normal"> · {[feitosTxt, falhasTxt].filter(Boolean).join(', ')}</span>}
                {!parcial && item.status === 'AUTORIZADA' && ok && 'Executado com sucesso'}
                {!parcial && item.status === 'AUTORIZADA' && !ok && 'Autorizada'}
                {item.status === 'ERRO' && 'A ação deu erro ao executar'}
                {item.status === 'ERRO_INDETERMINADO' && 'O sistema não sabe se a ação foi feita'}
                {st != null && <span className="font-normal"> · resposta {st}</span>}
            </p>
            {ids && <p className="mt-0.5 break-words">Registro(s) gerado(s): <span className="font-mono text-xs">{ids}</span></p>}
            {parcial && des.listaFalhas.length > 0 && (
                <div className="mt-1.5" data-testid="resultado-falhas">
                    <p className="text-xs font-bold uppercase tracking-widest">Falhas</p>
                    <ul className="list-disc pl-4 text-xs space-y-0.5">
                        {des.listaFalhas.slice(0, 20).map((f, i) => <li key={i} className="break-words">{textoDeItem(f)}</li>)}
                        {des.listaFalhas.length > 20 && <li className="list-none -ml-4 pl-4">+ {des.listaFalhas.length - 20} outras</li>}
                    </ul>
                </div>
            )}
            {msg && (destaque
                ? <p className="mt-1.5 rounded-md bg-white border border-amber-300 p-2 font-semibold text-amber-900 break-words" data-testid="mensagem-destaque">{msg}</p>
                : <p className="mt-0.5 break-words">{msg}</p>)}
            {item.resultado != null && (
                <>
                    <button type="button" onClick={() => setVer((v) => !v)} className="mt-1 min-h-[44px] md:min-h-0 inline-flex items-center gap-1 text-xs underline">
                        {ver ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Ver resposta completa
                    </button>
                    {ver && <pre className="text-xs bg-white/70 border border-black/10 rounded-lg p-2 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">{jsonLegivel(item.resultado)}</pre>}
                </>
            )}
        </div>
    );
}

export function CartaoSolicitacao({ item, agora, liberaEm, onAbrirTela, onAutorizar, onRecusar, onRepetir, compacto = false, executando = false }) {
    const [verCorpo, setVerCorpo] = useState(false); // "Ver detalhes técnicos": FECHADO por padrão
    const pendente = item.status === 'PENDENTE';
    const expirada = pendente && item.expiraEm && new Date(item.expiraEm).getTime() <= agora;
    const corpo = useMemo(() => (verCorpo ? jsonLegivel(item.body) : ''), [verCorpo, item.body]);
    const temCorpo = item.body != null && !(typeof item.body === 'object' && Object.keys(item.body).length === 0);
    const destino = item.telaDestino && rotaSegura(item.telaDestino.rota) ? item.telaDestino : null;
    // libera às: o que o item traz (repetirLiberaEm) ou o que o servidor informou num 409 REPETIR_MUITO_CEDO (vale o mais tarde)
    const liberaMs = Math.max(item.repetirLiberaEm ? new Date(item.repetirLiberaEm).getTime() || 0 : 0, liberaEm ? new Date(liberaEm).getTime() || 0 : 0);
    const aguardaRepetir = liberaMs > agora;
    const { titulo, subtitulo } = tituloDaSolicitacao(item);
    const stt = item.resultadoStatus;
    const estado = estadoVivo({
        status: item.status, porNome: item.decididoPorNome, observacao: item.observacaoDecisao,
        mensagemErro: item.status === 'ERRO' ? (item.mensagemErro || mensagemDoResultado(item.resultado)) : '',
        executando, ok: stt == null || (stt >= 200 && stt < 300), desfecho: item.desfecho,
    });
    const temDetalheTecnico = temCorpo || item.caminho || item.query;

    return (
        <div className={`bg-white rounded-xl border border-gray-200 shadow-sm ${compacto ? 'p-3 space-y-2.5' : 'p-4 space-y-3'}`} data-solicitacao-id={item.id} data-status={item.status}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-full border ${TOM_FAIXA[estado.tom]}`} data-testid="estado-vivo" aria-live="polite">
                    <IconeEstado icone={estado.icone} carga={estado.carga} className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">{estado.texto}{estado.curto === 'Feito ✓' ? ` — ${titulo}` : ''}</span>
                </span>
                {item.possivelDuplicata === true && (
                    <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-amber-100 text-amber-700" data-testid="selo-duplicata" title="Já existe um pedido igual ou parecido">Possível duplicata</span>
                )}
            </div>

            <div className="min-w-0">
                <p className="text-base font-bold text-gray-900 break-words" data-testid="titulo">{titulo}</p>
                {subtitulo && <p className="text-sm text-gray-700 mt-0.5 break-words" data-testid="resumo">{subtitulo}</p>}
            </div>

            {/* com anexo, o bloco "Anexo" abaixo substitui a linha "Anexo" do resumo (evita repetir) */}
            <DescricaoSolicitacao item={item} compacto={compacto} ocultarAnexo={!!item.anexo} />
            <AnexoSolicitacao item={item} />

            {item.query && (
                <Aviso testid="aviso-query">Este pedido usa uma opção extra: <span className="font-mono font-bold" data-testid="query">?{item.query}</span>. Veja em "detalhes técnicos".</Aviso>
            )}

            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-gray-500" data-testid="linha-quem">
                <Bot className="h-3.5 w-3.5 shrink-0" />
                <span>{item.agenteNome || 'Agente'} pediu</span>
                <span title={fmtDataHora(item.createdAt)}>{haQuanto(item.createdAt, agora)}</span>
                {pendente && item.expiraEm && (
                    <span className={expirada ? 'text-red-700 font-medium' : ''}>· {expiraEmTexto(item.expiraEm, agora)}</span>
                )}
            </p>

            {item.possivelDuplicata === true && pendente && (
                <Aviso testid="aviso-duplicata">Possível duplicata: já existe um pedido igual ou parecido. Confira a tela de destino antes de autorizar.</Aviso>
            )}

            {item.status === 'EXECUTANDO' && (
                <Aviso testid="aviso-executando">A ação está sendo executada agora. Aguarde alguns instantes e <b>não autorize de novo</b>: esta tela se atualiza sozinha.</Aviso>
            )}

            {item.mudouDesdePedido === true && pendente && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-sm text-amber-900 space-y-2" data-testid="aviso-mudou">
                    <div className="flex gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>Os dados desta tela mudaram desde que o agente fez o pedido. Confira antes de autorizar.</span>
                    </div>
                    {(item.antes != null || item.agora != null) && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            <Bloco titulo="Quando o agente pediu" valor={item.antes != null ? jsonLegivel(item.antes) : ''} />
                            <Bloco titulo="Agora" valor={item.agora != null ? jsonLegivel(item.agora) : ''} />
                        </div>
                    )}
                </div>
            )}

            {item.bodyTruncado === true && (
                <Aviso testid="aviso-truncado">O corpo mostrado está <b>incompleto</b> (era grande demais). Você não vê tudo o que será enviado: na dúvida, <b>recuse</b>.</Aviso>
            )}

            {item.aviso && item.status !== 'PENDENTE' && <Aviso testid="aviso-repeticao">{item.aviso}</Aviso>}

            {item.status !== 'PENDENTE' && item.status !== 'EXECUTANDO' && (
                <p className="text-xs text-gray-600">
                    {item.status === 'EXPIRADA' ? 'Ninguém decidiu a tempo.' : item.decididoPorNome ? `${item.status === 'RECUSADA' ? 'Recusada' : 'Autorizada'} por ${item.decididoPorNome}${item.decididoEm ? ` em ${fmtDataHora(item.decididoEm)}` : ''}.` : ''}
                    {item.observacaoDecisao ? ` Observação: ${item.observacaoDecisao}` : ''}
                </p>
            )}

            <Resultado item={item} />

            {item.status === 'ERRO_INDETERMINADO' && (
                <Aviso>Antes de tentar de novo, <b>confira na tela</b> se a ação já foi feita. Repetir pode duplicar.</Aviso>
            )}

            {temDetalheTecnico && (
                <div>
                    <button type="button" onClick={() => setVerCorpo((v) => !v)} aria-expanded={verCorpo} data-testid="btn-detalhes-tecnicos" className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 text-xs text-gray-600 font-medium">
                        {verCorpo ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} Ver detalhes técnicos
                    </button>
                    {verCorpo && (
                        <div className="mt-1 space-y-2" data-testid="detalhes-tecnicos">
                            {(item.metodo || item.caminho) && (
                                <div>
                                    <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-1">Rota</p>
                                    <Endereco item={item} testid={null} />
                                </div>
                            )}
                            {temCorpo && <Bloco titulo={item.bodyTruncado ? 'Corpo da requisição (INCOMPLETO, dados sensíveis ocultos)' : 'Corpo da requisição (dados sensíveis já ocultos)'} valor={corpo} />}
                        </div>
                    )}
                </div>
            )}

            <div className={compacto ? 'flex flex-wrap gap-2' : 'flex flex-col sm:flex-row sm:flex-wrap gap-2'}>
                {destino && (
                    <BtnSecundario onClick={() => onAbrirTela(destino.rota)} className="inline-flex items-center justify-center gap-1.5 min-w-0">
                        <ExternalLink className="h-4 w-4 shrink-0" /><span className="truncate">Abrir tela{destino.rotulo ? `: ${destino.rotulo}` : ''}</span>
                    </BtnSecundario>
                )}
                {pendente && !expirada && !executando && (
                    <>
                        <BtnPrimario onClick={() => onAutorizar(item)} className={`inline-flex items-center justify-center gap-1.5 ${compacto ? 'flex-1 min-w-[120px]' : ''}`}><Check className="h-4 w-4" />Autorizar</BtnPrimario>
                        <BtnPerigoContorno onClick={() => onRecusar(item)} className={`inline-flex items-center justify-center gap-1.5 ${compacto ? 'flex-1 min-w-[120px]' : ''}`}><X className="h-4 w-4" />Recusar</BtnPerigoContorno>
                    </>
                )}
                {pendente && expirada && <p className="text-sm text-red-700 self-center">Prazo vencido. Atualize a lista; o agente precisa pedir de novo.</p>}
                {item.status === 'ERRO_INDETERMINADO' && (
                    <BtnPerigoContorno onClick={() => onRepetir(item)} disabled={!!aguardaRepetir} className="inline-flex items-center justify-center gap-1.5" data-testid="btn-repetir">
                        <RotateCcw className="h-4 w-4" />{aguardaRepetir ? `Tentar de novo (disponível às ${horaCurta(new Date(liberaMs).toISOString())})` : 'Tentar de novo'}
                    </BtnPerigoContorno>
                )}
            </div>
        </div>
    );
}

// Confirmação forte da repetição: repetir uma CRIAÇÃO pode duplicar. Só o "Entendi" habilita o envio.
export function ModalRepetir({ item, avisoServidor, ocupado, onConfirmar, onCancelar, onAbrirTela }) {
    const [entendi, setEntendi] = useState(false);
    const destino = item.telaDestino && rotaSegura(item.telaDestino.rota) ? item.telaDestino : null;
    return (
        <ModalBase
            titulo="Tentar de novo?"
            onFechar={ocupado ? undefined : onCancelar}
            fecharAoClicarFora={false}
            rodape={(
                <>
                    <BtnSecundario onClick={onCancelar} disabled={ocupado}>Cancelar</BtnSecundario>
                    <BtnPerigo onClick={onConfirmar} disabled={!entendi || ocupado}>{ocupado ? 'Aguarde…' : 'Repetir agora'}</BtnPerigo>
                </>
            )}
        >
            <div className="rounded-xl border-2 border-red-300 bg-red-50 p-3 text-red-900" role="alert" data-testid="aviso-forte-repetir">
                <div className="flex items-center gap-2 font-bold"><AlertTriangle className="h-5 w-5 shrink-0" />O sistema não sabe se a ação foi feita.</div>
                <p className="text-sm mt-1">Repetir a <b>criação</b> de algo que já existe <b>pode duplicar</b> (conta, pedido, cadastro). Confira a tela de destino antes.</p>
                {avisoServidor && <p className="text-sm mt-1.5 font-semibold">{avisoServidor}</p>}
            </div>
            <div className="text-sm text-gray-700">
                <p className="font-semibold text-gray-900">{tituloDaSolicitacao(item).titulo}</p>
                {tituloDaSolicitacao(item).subtitulo && <p>{tituloDaSolicitacao(item).subtitulo}</p>}
                <Endereco item={item} />
            </div>
            {destino && (
                <BtnSecundario onClick={() => onAbrirTela(destino.rota)} className="w-full inline-flex items-center justify-center gap-1.5">
                    <ExternalLink className="h-4 w-4 shrink-0" /><span className="truncate">Abrir tela{destino.rotulo ? `: ${destino.rotulo}` : ''}</span>
                </BtnSecundario>
            )}
            <label className="flex items-start gap-3 min-h-[44px] rounded-lg border border-gray-300 p-3 cursor-pointer">
                <input type="checkbox" checked={entendi} onChange={(e) => setEntendi(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-red-600" />
                <span className="text-sm font-medium text-gray-900">Entendi, repetir mesmo assim</span>
            </label>
        </ModalBase>
    );
}
