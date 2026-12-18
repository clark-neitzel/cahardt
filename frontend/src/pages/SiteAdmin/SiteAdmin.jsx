import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { tipoSugerido, textoSugestao, selosSugestao } from '../../utils/sugestaoTipoPedido';
import { Snowflake, Package, ClipboardList, Settings, Search, Check, X, Link2, Trash2, RefreshCw, Plus, Star, ImageOff, Save, Loader2, Store, Megaphone, Upload, Image as ImageIcon, Tag, Truck, Calendar, MapPin, Phone, MessageCircle, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import congeladosService from '../../services/congeladosService';
import api, { API_URL } from '../../services/api';
import SelectBusca from '../../components/SelectBusca';
import { List, Hourglass, UserX, CheckCircle, XCircle, Ban, MessageCircle as IconeWhatsIA } from 'lucide-react';
import SeloInadimplencia from '../../components/SeloInadimplencia';
import { FaixaObservacoes, rotuloQtdObs } from '../../components/ObservacoesPedido';
import PopupContasEmAberto from '../../components/PopupContasEmAberto';
import { useAuth } from '../../contexts/AuthContext';
import ModalCadastroACorrigir from '../../components/ModalCadastroACorrigir';
import { erroCadastroACorrigir } from '../../utils/cadastroACorrigir';
import { TarjaAvisoPreco, SeloPrecoItem, temAvisoPreco } from '../../components/AvisoPrecoTabela';
import { TarjaAvisoCompra, SeloCompraItem, temAvisoCompra } from '../../components/AvisoCompraCliente';
import { BarraBuscaPedidos, ChipsStatusPedidos, PendentesPedidos, ListaLinhasPedidos, LinhaPedidoOnline } from '../PedidosOnline/listaEstiloPedidos';

const money = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
const imgUrl = (u) => !u ? null : (u.startsWith('http') ? u : `${API_URL}${u}`);

const STATUS_INFO = {
  AGUARDANDO: { label: 'Aguardando', cls: 'bg-amber-100 text-amber-700' },
  PENDENTE_CADASTRO: { label: 'Sem cadastro', cls: 'bg-orange-100 text-orange-700' },
  CONVERTIDO: { label: 'Convertido', cls: 'bg-green-100 text-green-700' },
  RECUSADO: { label: 'Recusado', cls: 'bg-red-100 text-red-700' },
  CANCELADO: { label: 'Cancelado', cls: 'bg-gray-100 text-gray-600' },
};

const TABS = [
  { id: 'pedidos', label: 'Pedidos', icon: ClipboardList },
  { id: 'produtos', label: 'Produtos', icon: Package },
  { id: 'config', label: 'Configurações', icon: Settings },
];

export default function SiteAdmin({ embutido = false }) {
  const [tab, setTab] = useState('pedidos');
  const linkCliente = `${window.location.origin}/congelados`;
  const linkHome = `${window.location.origin}/inicio`;
  const copiar = () => navigator.clipboard.writeText(linkCliente).then(() => toast.success('Link copiado!'));

  // `embutido`: montado dentro de Pedidos Online (casca já tem cabeçalho, ações
  // e abas em pasta) — aqui só as sub-abas viram chips, no padrão da aba de Pedidos.
  return (
    <div className={embutido ? 'w-full' : 'w-full px-3 md:px-6 py-4'}>
      {!embutido && (
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Snowflake className="h-6 w-6 text-sky-500" />
            <div>
              <h1 className="text-xl font-bold text-gray-800">Site · Congelados</h1>
              <p className="text-xs text-gray-500">Página principal · pedidos de congelados · conversão em pedidos</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a href={linkHome} target="_blank" rel="noreferrer"
              className="text-xs px-3 py-2 rounded-lg border border-sky-200 text-sky-700 hover:bg-sky-50 flex items-center gap-1.5">
              <Link2 className="h-4 w-4" /> Abrir site
            </a>
            <button onClick={copiar} className="text-xs px-3 py-2 rounded-lg bg-sky-600 text-white hover:bg-sky-700 flex items-center gap-1.5">
              Copiar link do cliente
            </button>
          </div>
        </div>
      )}

      {/* Sub-abas */}
      {embutido ? (
        <div className="flex items-center gap-1.5 mb-3 overflow-x-auto scrollbar-hide">
          {TABS.map(t => {
            const Icon = t.icon; const active = tab === t.id;
            return (
              <button key={t.id} onClick={() => setTab(t.id)}
                className={`flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold rounded-full border transition-colors shrink-0 ${active
                  ? 'bg-sky-100 text-sky-800 border-sky-300'
                  : 'bg-white text-gray-500 border-gray-200 hover:bg-gray-50'}`}>
                <Icon className="h-3.5 w-3.5" /> {t.label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex gap-1 overflow-x-auto border-b border-gray-200 mb-4 -mx-1 px-1">
          {TABS.map(t => {
            const Icon = t.icon; const active = tab === t.id;
            return (
              <button key={t.id} onClick={() => setTab(t.id)}
                className={`flex items-center gap-1.5 px-3 py-2.5 text-sm whitespace-nowrap border-b-2 transition-colors ${active ? 'border-sky-600 text-sky-700 font-semibold' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                <Icon className="h-4 w-4" /> {t.label}
              </button>
            );
          })}
        </div>
      )}

      {tab === 'pedidos' && <PedidosTab />}
      {tab === 'produtos' && <ProdutosTab />}
      {tab === 'config' && <ConfigTab />}
    </div>
  );
}

/* ===================== PEDIDOS ===================== */
function PedidosTab() {
  const [pedidos, setPedidos] = useState([]);
  const [status, setStatus] = useState('');
  const [busca, setBusca] = useState('');
  const [loading, setLoading] = useState(true);
  const [aprovar, setAprovar] = useState(null);
  const [vincular, setVincular] = useState(null);
  const [detalhe, setDetalhe] = useState(null);
  const [popupInad, setPopupInad] = useState(null); // { id, nome }

  const carregar = useCallback((silent) => {
    if (!silent) setLoading(true);
    congeladosService.pedidos({ busca: busca || undefined })
      .then(setPedidos).catch(() => { if (!silent) setPedidos([]); }).finally(() => { if (!silent) setLoading(false); });
  }, [busca]);
  useEffect(() => { carregar(); }, [carregar]);
  // Atualiza sozinho a cada 45s: novos pedidos e mudanças de status aparecem sem recarregar.
  useEffect(() => { const id = setInterval(() => carregar(true), 45000); return () => clearInterval(id); }, [carregar]);

  // contagem por status (para as pílulas) e quantos precisam de atenção
  const counts = useMemo(() => {
    const c = { '': pedidos.length };
    pedidos.forEach(p => { c[p.status] = (c[p.status] || 0) + 1; });
    return c;
  }, [pedidos]);
  const atencao = useMemo(() => pedidos.filter(p => p.status === 'AGUARDANDO' || p.status === 'PENDENTE_CADASTRO').length, [pedidos]);
  const lista = status ? pedidos.filter(p => p.status === status) : pedidos;

  const recusar = async (p) => {
    const motivo = window.prompt('Motivo da recusa (opcional):') ?? '';
    await congeladosService.recusarPedido(p.id, motivo); carregar();
  };
  const excluir = async (p) => {
    if (!window.confirm(`Excluir o pedido #${p.numero}? Não pode ser desfeito.`)) return;
    try { await congeladosService.excluirPedido(p.id); carregar(); }
    catch (e) { toast.error(e?.response?.data?.error || 'Erro ao excluir.'); }
  };

  // Chips de status no desenho da aba de Pedidos (cor ativa por status)
  const CHIPS = [
    { key: '', label: 'Todos', icon: List, active: 'bg-gray-200 text-gray-800 border-gray-400' },
    { key: 'AGUARDANDO', label: 'Aguardando', icon: Hourglass, active: 'bg-amber-100 text-amber-800 border-amber-300' },
    { key: 'PENDENTE_CADASTRO', label: 'Sem cadastro', icon: UserX, active: 'bg-orange-100 text-orange-800 border-orange-300' },
    { key: 'CONVERTIDO', label: 'Convertido', icon: CheckCircle, active: 'bg-green-100 text-green-800 border-green-300' },
    { key: 'RECUSADO', label: 'Recusado', icon: XCircle, active: 'bg-red-100 text-red-800 border-red-300' },
    { key: 'CANCELADO', label: 'Cancelado', icon: Ban, active: 'bg-gray-100 text-gray-800 border-gray-300' },
  ];
  const nAguardando = counts.AGUARDANDO || 0;
  const nSemCadastro = counts.PENDENTE_CADASTRO || 0;

  return (
    <div>
      <BarraBuscaPedidos valor={busca} onChange={setBusca} onAtualizar={() => carregar()}
        placeholder="Buscar nome, razão, fantasia, cidade, CPF ou CNPJ…" />

      <PendentesPedidos onClick={setStatus} itens={[
        { key: 'AGUARDANDO', label: 'Aguardando', total: nAguardando, color: 'amber', icon: Hourglass },
        { key: 'PENDENTE_CADASTRO', label: 'Sem cadastro', total: nSemCadastro, color: 'red', icon: UserX },
      ]} />

      <ChipsStatusPedidos chips={CHIPS} valor={status} onChange={setStatus} contagens={counts} />

      <ListaLinhasPedidos loading={loading} vazio={lista.length === 0 ? `Nenhum pedido ${status ? 'neste status' : 'do site'} ainda.` : null}>
        {lista.map(p => <PedidoLinha key={p.id} p={p} onAbrir={() => setDetalhe(p)} onInad={setPopupInad} />)}
      </ListaLinhasPedidos>

      {popupInad && <PopupContasEmAberto clienteId={popupInad.id} clienteNome={popupInad.nome} onClose={() => setPopupInad(null)} />}
      {detalhe && <PedidoDetalhe pedido={detalhe} onClose={() => setDetalhe(null)} onInad={setPopupInad}
        onAprovar={() => { setAprovar(detalhe); setDetalhe(null); }}
        onVincular={() => { setVincular(detalhe); setDetalhe(null); }}
        onRecusar={() => { const p = detalhe; setDetalhe(null); recusar(p); }}
        onExcluir={() => { const p = detalhe; setDetalhe(null); excluir(p); }} />}
      {aprovar && <AprovarModal pedido={aprovar} onClose={() => setAprovar(null)} onDone={() => { setAprovar(null); carregar(); }} onAtualizarFila={() => carregar(true)} />}
      {vincular && <VincularModal pedido={vincular} onClose={() => setVincular(null)} onDone={() => { setVincular(null); carregar(); }} />}
    </div>
  );
}

// helpers de exibição do pedido (usados no card e no detalhe)
const fmtDataPedido = (p) => p.dataEntrega ? String(p.dataEntrega).slice(0, 10).split('-').reverse().join('/') : (p.diaEntrega || '');
const ehRetirada = (p) => p.modo === 'retirada';
// Selo de origem: só quando o pedido veio pela Ana (bot de WhatsApp). SITE/null não mostra nada.
const veioDaIA = (p) => p?.origem === 'WHATSAPP_IA';
function SeloOrigemIA() {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-purple-100 text-purple-700 whitespace-nowrap">
      <MessageCircle className="h-3 w-3 flex-none" /> WhatsApp IA
    </span>
  );
}

// Cliente em atraso: o pedido fica na fila até um responsável liberar (Ana não muda nada).
// `aguardandoResponsavel` vem do servidor; sem ele, cai no bloqueiaVenda do selo.
// Obs.: o servidor não trava tipoConversao 'BONIFICACAO', mas esta tela só oferece NORMAL/ESPECIAL
// (o tipo é escolhido depois, no AprovarModal) — então aqui a trava vale para toda aprovação.
const aguardaResponsavel = (p) => (p.aguardandoResponsavel != null ? p.aguardandoResponsavel === true : !!p.inadimplencia?.bloqueiaVenda);
const clienteIdDoPedido = (p) => p.congeladosCliente?.clienteUuid || p.congeladosCliente?.cliente?.UUID || p.clienteId || null;

// Linha da lista (desenho da aba de Pedidos): clicável, abre o detalhe completo
function PedidoLinha({ p, onAbrir, onInad }) {
  const s = STATUS_INFO[p.status] || { label: p.status, cls: 'bg-gray-100 text-gray-600' };
  const atencao = p.status === 'AGUARDANDO' || p.status === 'PENDENTE_CADASTRO';
  const inativo = p.status === 'CANCELADO' || p.status === 'RECUSADO';
  const cli = p.congeladosCliente?.cliente;
  const cidade = cli?.End_Cidade || '';
  const data = fmtDataPedido(p);
  const criado = p.createdAt ? new Date(p.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '') : '';
  const semEstoque = p.semEstoque === true; // aditivo: só vem preenchido em AGUARDANDO/PENDENTE_CADASTRO
  return (
    <div>
      <LinhaPedidoOnline
        numero={`#${p.numero}`} novo={atencao} inativo={inativo}
        nome={p.nomeCliente} valor={money(p.total)}
        seloNome={<SeloInadimplencia situacao={p.inadimplencia} compacto
          onClick={clienteIdDoPedido(p) ? () => onInad?.({ id: clienteIdDoPedido(p), nome: p.nomeCliente }) : undefined} />}
        linha2={[
          `${ehRetirada(p) ? 'Retirada' : 'Entrega'}: ${data || '-'}`,
          criado ? `Pedido: ${criado}` : '',
          p.condicaoNome || '',
        ]}
        linha3={cidade}
        extras={[
          `Doc: ${p.documentoCliente || '-'}${p.telefoneCliente ? ` · Tel: ${p.telefoneCliente}` : ''}`,
          `${p.totalCaixas} cx · ${p.itens?.length || 0} itens`,
        ]}
        selos={[
          { texto: s.label, cls: s.cls },
          semEstoque ? { texto: 'Sem estoque', cls: 'bg-red-100 text-red-700', icon: AlertTriangle, title: 'Falta estoque para aprovar este pedido' } : null,
          p?.origem === 'WHATSAPP_IA' ? { texto: 'WhatsApp IA', cls: 'bg-purple-100 text-purple-700', icon: IconeWhatsIA } : null, // pedido tirado pela Ana (bot)
          ...selosSugestao(p),
          p.encaixe ? { texto: 'Encaixe', cls: 'bg-orange-100 text-orange-700' } : null,
          p.celularAlterado ? { texto: 'telefone novo', cls: 'bg-yellow-100 text-yellow-700' } : null,
          p.observacoesAdicionais?.length ? { texto: rotuloQtdObs(p.observacoesAdicionais.length), cls: 'bg-amber-100 text-amber-700', title: 'Informações acrescentadas ao pedido — abra o detalhe' } : null,
          p.pedido?.numero ? { texto: `→ Pedido #${p.pedido.numero}`, cls: 'bg-green-100 text-green-800' } : null,
        ]}
        onAbrir={onAbrir}
      />
      {atencao && aguardaResponsavel(p) && (
        <div data-aguardando-responsavel className="mx-3 -mt-1 mb-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-700 font-bold uppercase tracking-wide flex items-center gap-1">
          <AlertTriangle className="h-3 w-3 flex-none" /> Aguardando liberação de um responsável
        </div>
      )}
      {semEstoque && (
        <div className="mx-3 -mt-1 mb-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] text-red-700">
          <div className="font-bold uppercase tracking-wide mb-1 flex items-center gap-1">
            <AlertTriangle className="h-3 w-3 flex-none" /> Sem estoque suficiente
          </div>
          <ul className="space-y-0.5">
            {(p.itensSemEstoque || []).map((it, i) => (
              <li key={it.produtoId ?? i}>
                {it.nome || 'Item'} — pediu {it.quantidadePedida ?? '?'}, tem {Math.max(0, it.disponivel ?? 0)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(temAvisoPreco(p.avisoPreco) || temAvisoCompra(p.avisoCompra)) && (
        <div className="mx-3 -mt-1 mb-3 space-y-1">
          <TarjaAvisoPreco aviso={p.avisoPreco} compacto />
          <TarjaAvisoCompra aviso={p.avisoCompra} compacto />
        </div>
      )}
    </div>
  );
}

// Detalhe completo do pedido (modal) + ações
function PedidoDetalhe({ pedido: p, onClose, onAprovar, onVincular, onRecusar, onExcluir, onInad }) {
  const { user } = useAuth();
  // Espelha o servidor: admin || Pode_Vender_Inadimplente libera cliente em atraso
  const podeLiberarInad = !!(user?.permissoes?.admin || user?.permissoes?.Pode_Vender_Inadimplente);
  const travaInad = aguardaResponsavel(p);
  const travadoParaMim = travaInad && !podeLiberarInad;
  const assumirResp = travaInad && podeLiberarInad;
  const s = STATUS_INFO[p.status] || { label: p.status, cls: 'bg-gray-100 text-gray-600' };
  const cli = p.congeladosCliente?.cliente;
  const fantasia = cli?.NomeFantasia && cli.NomeFantasia !== p.nomeCliente ? cli.NomeFantasia : '';
  const cidade = cli?.End_Cidade || '';
  const vendedor = cli?.vendedor?.nome || '';
  const data = fmtDataPedido(p);
  const obsInterna = p.observacaoInterna ? String(p.observacaoInterna).trim() : '';
  const feitoEm = p.createdAt ? new Date(p.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <Modal onClose={onClose} max="max-w-lg" title={`Pedido #${p.numero}`}>
      <div className="flex items-center gap-2 flex-wrap mb-1">
        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${s.cls}`}>{s.label}</span>
        {p.semEstoque === true && <span className="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700 font-semibold flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> Sem estoque</span>}
        {veioDaIA(p) && <SeloOrigemIA />}
        {selosSugestao(p).map(x => <span key={x.texto} className={`text-xs px-2 py-0.5 rounded-full font-semibold ${x.cls}`}>{x.texto}</span>)}
        {p.encaixe && <span className="text-xs px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 font-semibold">Encaixe</span>}
        {p.celularAlterado && <span className="text-xs px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-700">telefone novo</span>}
      </div>
      {feitoEm && <p className="text-xs text-gray-400 mb-3">Pedido enviado em <b className="text-gray-600">{feitoEm}</b></p>}

      {p.semEstoque === true && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 mb-3">
          <div className="text-xs font-bold uppercase tracking-widest text-red-700 flex items-center gap-1.5 mb-1.5">
            <AlertTriangle className="h-3.5 w-3.5 flex-none" /> Sem estoque suficiente para aprovar
          </div>
          <ul className="text-sm text-red-800 space-y-0.5">
            {(p.itensSemEstoque || []).map((it, i) => (
              <li key={it.produtoId ?? i}>{it.nome || 'Item'} — pediu {it.quantidadePedida ?? '?'}, tem {Math.max(0, it.disponivel ?? 0)}</li>
            ))}
          </ul>
          <p className="text-xs text-red-600 mt-1.5">Ajuste o estoque do produto e atualize a fila para aprovar.</p>
        </div>
      )}

      {travaInad && !p.pedido && (
        <div data-aguardando-responsavel className="rounded-lg border border-red-200 bg-red-50 p-3 mb-3">
          <div className="text-xs font-bold uppercase tracking-widest text-red-700 flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 flex-none" /> Aguardando liberação de um responsável
          </div>
          <p className="text-xs text-red-700 mt-1">
            Cliente em atraso{p.inadimplencia?.totalVencido != null ? ` (${money(p.inadimplencia.totalVencido)})` : ''}. O pedido continua na fila até alguém com permissão assumir a responsabilidade.
          </p>
          {onInad && clienteIdDoPedido(p) && (
            <button type="button" className="text-xs underline font-semibold text-red-700 py-2 -my-1" onClick={() => onInad({ id: clienteIdDoPedido(p), nome: p.nomeCliente })}>ver contas</button>
          )}
        </div>
      )}

      {/* Aviso INTERNO de preço acima/abaixo da tabela do cliente (só a equipe vê) */}
      <TarjaAvisoPreco aviso={p.avisoPreco} className="mb-3" />
      {/* Aviso INTERNO de hábito de compra: produto novo / que voltou / 1º pedido */}
      <TarjaAvisoCompra aviso={p.avisoCompra} className="mb-3" />

      {/* Cliente */}
      <div className="rounded-lg bg-gray-50 p-3 text-sm mb-3">
        <div className="font-semibold text-gray-800">{p.nomeCliente}</div>
        {fantasia && <div className="text-gray-500 text-xs">{fantasia}</div>}
        <div className="text-gray-500 text-xs mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
          <span>Doc: {p.documentoCliente}</span>
          {cidade && <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" /> {cidade}</span>}
          {p.telefoneCliente && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" /> {p.telefoneCliente}</span>}
        </div>
        {vendedor && <div className="text-gray-500 text-xs mt-1">Vendedor: <b className="text-gray-700">{vendedor}</b></div>}
      </div>

      {/* Entrega / pagamento */}
      <div className="grid grid-cols-2 gap-2 mb-3 text-sm">
        <div className="rounded-lg border border-gray-100 p-2.5">
          <div className="text-[11px] uppercase tracking-wide text-gray-400 flex items-center gap-1">
            {ehRetirada(p) ? <Store className="h-3 w-3" /> : <Truck className="h-3 w-3" />} {ehRetirada(p) ? 'Retirada' : 'Entrega'}
          </div>
          <div className="text-gray-800 font-medium flex items-center gap-1 mt-0.5"><Calendar className="h-3.5 w-3.5 text-gray-400" /> {data || '—'}</div>
          {p.encaixe && <div className="text-[11px] text-orange-600 mt-0.5">a confirmar viabilidade</div>}
        </div>
        <div className="rounded-lg border border-gray-100 p-2.5">
          <div className="text-[11px] uppercase tracking-wide text-gray-400">Pagamento</div>
          <div className="text-gray-800 font-medium mt-0.5">{p.condicaoNome || '—'}</div>
        </div>
      </div>

      {/* Itens */}
      <div className="border border-gray-100 rounded-lg overflow-hidden mb-3">
        <div className="px-3 py-2 bg-gray-50 text-[11px] uppercase tracking-wide text-gray-500 flex justify-between">
          <span>Itens ({p.totalCaixas} cx)</span><span>valor</span>
        </div>
        <div className="divide-y divide-gray-50 max-h-64 overflow-y-auto">
          {(p.itens || []).map(it => {
            const promo = it.nomePromocao ? String(it.nomePromocao).trim() : '';
            const falta = it.faltaEstoque === true;
            return (
              <div key={it.id} className={`flex flex-col gap-0.5 px-3 py-1.5 text-sm ${falta ? 'bg-red-50' : ''}`}>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-700 min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span><b>{it.quantidade}×</b> {it.nomeProduto}</span>
                    {promo && (
                      <span className="inline-block max-w-[180px] truncate px-2 py-0.5 text-[11px] font-semibold rounded-full bg-mint text-primaryDark align-middle" title={`Promoção: ${promo}`}>
                        Promo: {promo}
                      </span>
                    )}
                  </span>
                  <span className="text-gray-500 whitespace-nowrap">{money(it.precoUnitario * it.quantidade)}</span>
                </div>
                {(it.avisoPreco || it.avisoCompra) && (
                  <div className="flex flex-wrap gap-1 empty:hidden">
                    {it.avisoCompra && <SeloCompraItem aviso={it.avisoCompra} />}
                    {it.avisoPreco && <SeloPrecoItem aviso={it.avisoPreco} ocultarPromocao={!!promo} />}
                  </div>
                )}
                {falta && (
                  <span className="text-[11px] font-semibold text-red-700 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3 flex-none" /> Sem estoque suficiente — disponível: {it.estoqueDisponivel != null ? Math.max(0, it.estoqueDisponivel) : 0}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex justify-between px-3 py-2 bg-gray-50 font-bold text-gray-800">
          <span>Total</span><span>{money(p.total)}</span>
        </div>
      </div>

      {p.observacoes && <p className="text-sm text-gray-600 bg-amber-50 border border-amber-100 rounded-lg p-2.5 mb-3 break-words"><b>Obs:</b> {p.observacoes}</p>}
      <FaixaObservacoes observacoes={p.observacoesAdicionais} className="mb-3" />

      {/* Combinado interno registrado pela Ana (bot) — só a equipe vê, o cliente não */}
      {obsInterna && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 mb-3">
          <div className="text-xs font-bold uppercase tracking-widest text-amber-700 flex items-center gap-1.5 mb-1">
            <MessageCircle className="h-3.5 w-3.5 flex-none" /> Interno · só a equipe vê
          </div>
          <p className="text-sm text-amber-900 whitespace-pre-line break-words">{obsInterna}</p>
        </div>
      )}

      {/* Vínculo com pedido do sistema */}
      {p.status === 'CANCELADO' ? (
        <p className="text-sm text-gray-500 flex items-center gap-1 mb-3"><X size={15} /> Pedido {p.pedido?.numero ? `#${p.pedido.numero} ` : ''}excluído no sistema</p>
      ) : p.pedido ? (
        <p className="text-sm text-green-700 font-medium flex items-center gap-1 mb-3"><Check size={15} /> Virou pedido {p.pedido.especial ? 'especial' : ''} {p.pedido.numero ? `#${p.pedido.numero}` : ''}</p>
      ) : null}

      {/* Ações */}
      <div className="flex flex-wrap gap-2 items-center pt-1">
        {!p.pedido && p.status === 'PENDENTE_CADASTRO' && (
          <button onClick={onVincular} className="btn-sky"><Link2 size={15} /> Vincular cliente</button>
        )}
        {!p.pedido && p.status === 'AGUARDANDO' && (
          <>
            <button
              onClick={onAprovar}
              disabled={p.semEstoque === true || travadoParaMim}
              title={p.semEstoque === true ? 'Ajuste o estoque do produto e atualize a fila para aprovar.' : undefined}
              className={`btn-sky ${p.semEstoque === true || travadoParaMim ? 'opacity-50 cursor-not-allowed' : ''}`}
              style={assumirResp ? { background: '#f97316' } : undefined}
            >
              <Check size={15} /> {assumirResp ? 'Assumir responsabilidade e aprovar' : 'Aprovar e gerar pedido'}
            </button>
            {travadoParaMim && <p data-aviso-trava-inad className="w-full text-xs font-semibold text-red-600">Só um responsável pode liberar este pedido.</p>}
            {assumirResp && <p className="w-full text-xs text-orange-700">Ao aprovar, seu nome fica na observação do pedido como responsável pela venda a cliente em atraso.</p>}
          </>
        )}
        {!p.pedido && (p.status === 'AGUARDANDO' || p.status === 'PENDENTE_CADASTRO') && (
          <button onClick={onRecusar} className="btn-ghost-red"><X size={15} /> Recusar</button>
        )}
        <button onClick={onExcluir} className="ml-auto text-gray-400 hover:text-red-500 p-1.5 inline-flex items-center gap-1 text-sm" title="Excluir"><Trash2 size={15} /> Excluir</button>
      </div>

      <style>{`
        .btn-sky{display:inline-flex;align-items:center;gap:6px;background:#0284c7;color:#fff;font-size:.82rem;font-weight:600;padding:.5em 1em;border-radius:8px}
        .btn-sky:hover{background:#0369a1}
        .btn-ghost-red{display:inline-flex;align-items:center;gap:6px;border:1px solid #fca5a5;color:#dc2626;font-size:.82rem;font-weight:600;padding:.5em 1em;border-radius:8px}
        .btn-ghost-red:hover{background:#fef2f2}
      `}</style>
    </Modal>
  );
}

// hoje em 'YYYY-MM-DD', no fuso local — usado como mínimo do campo de data na aprovação
// (entrega e retirada) e no pré-preenchimento do campo
function hojeLocal() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// "Sexta-feira, 18/09" a partir de 'YYYY-MM-DD' (meio-dia local evita virar o dia por fuso)
function fmtDiaSemana(dataYMD) {
  if (!dataYMD) return '';
  const [y, m, d] = dataYMD.split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d, 12, 0, 0);
  const semana = dt.toLocaleDateString('pt-BR', { weekday: 'long' });
  const semanaCap = semana.charAt(0).toUpperCase() + semana.slice(1);
  return `${semanaCap}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}

function AprovarModal({ pedido, onClose, onDone, onAtualizarFila }) {
  const [tipo, setTipo] = useState(tipoSugerido(pedido));
  const retirada = ehRetirada(pedido);
  // Dentro do app, quem aprova pode escolher HOJE (entrega ou retirada); o site do cliente segue exigindo amanhã.
  const minData = hojeLocal();
  // Pré-preenche com a data que o cliente escolheu no site — MAS só se ela ainda não
  // passou. Data do site igual a hoje: na RETIRADA vem preenchida (comportamento antigo);
  // na ENTREGA abre em branco de propósito — hoje só entra por escolha explícita de quem aprova.
  // Se a aprovação atrasou e a data do site já ficou no passado, deixa em
  // branco de propósito: confirmar com o campo vazio aciona o recálculo automático no
  // backend (próximo dia regular do cliente), em vez de mandar uma data inválida.
  const dataSite = pedido.dataEntrega ? String(pedido.dataEntrega).slice(0, 10) : '';
  const [data, setData] = useState(dataSite && (retirada ? dataSite >= minData : dataSite > minData) ? dataSite : '');
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState('');
  // Itens sem estoque: vêm prontos da fila (`pedido.itensSemEstoque`, bloqueia de cara) ou
  // chegam só na hora de confirmar, se o estoque mudou entre listar e clicar (código
  // SEM_ESTOQUE do POST /aprovar) — mesmo formato nos dois casos.
  // O backend manda `itensSemEstoque: []` (array vazio, truthy!) em TODO pedido AGUARDANDO/
  // PENDENTE_CADASTRO sem falta — só existe falta real quando o array tem itens dentro.
  const [itensSemEstoque, setItensSemEstoque] = useState(
    Array.isArray(pedido.itensSemEstoque) && pedido.itensSemEstoque.length > 0 ? pedido.itensSemEstoque : null
  );
  // bloqueioConfirmado: descoberto na hora do clique (SEM_ESTOQUE no POST /aprovar), mesmo que
  // por algum motivo o array venha vazio — nesse caso ainda assim é um bloqueio real e recente.
  const [bloqueioConfirmado, setBloqueioConfirmado] = useState(false);
  const [cadastroBloqueio, setCadastroBloqueio] = useState(null); // 403 CADASTRO_A_CORRIGIR: o pedido continua aguardando
  const bloqueado = pedido.semEstoque === true || bloqueioConfirmado || (Array.isArray(itensSemEstoque) && itensSemEstoque.length > 0);
  const confirmar = async () => {
    setErro(''); setBusy(true);
    try {
      await congeladosService.aprovarPedido(pedido.id, { tipoConversao: tipo, dataEntrega: data || '' });
      onDone();
    } catch (e) {
      if (e?.response?.data?.code === 'SEM_ESTOQUE') {
        // Estoque mudou depois que a fila carregou — trata como o bloqueio normal (rede de
        // segurança), não como erro genérico, e atualiza a fila por trás para refletir.
        setItensSemEstoque(e.response.data.itensSemEstoque || []);
        setBloqueioConfirmado(true);
        onAtualizarFila?.();
      } else if (erroCadastroACorrigir(e)) {
        const d = e.response.data;
        setCadastroBloqueio({ clienteNome: pedido.clienteNome || pedido.nome || '', ...d });
        setErro(d.error || 'Cadastro do cliente a corrigir antes de aprovar. O pedido continua aguardando.');
      } else {
        setErro(e?.response?.data?.error || 'Erro ao aprovar.');
      }
    } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} title={`Aprovar pedido #${pedido.numero}`}>
      <ModalCadastroACorrigir dados={cadastroBloqueio} onFechar={() => setCadastroBloqueio(null)} textoExtra="O pedido continua aguardando na fila. Depois de corrigir o nome, aprove de novo." />
      {bloqueado && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 mb-3">
          <div className="text-xs font-bold uppercase tracking-widest text-red-700 flex items-center gap-1.5 mb-1.5">
            <AlertTriangle className="h-3.5 w-3.5 flex-none" /> Sem estoque suficiente para aprovar
          </div>
          <ul className="text-sm text-red-800 space-y-0.5">
            {(itensSemEstoque || []).map((it, i) => (
              <li key={it.produtoId ?? i}>{it.nome || 'Item'} — pediu {it.quantidadePedida ?? '?'}, tem {Math.max(0, it.disponivel ?? 0)}</li>
            ))}
          </ul>
          <p className="text-xs text-red-600 mt-1.5">Ajuste o estoque do produto e atualize a fila para aprovar.</p>
        </div>
      )}
      <p className="text-sm text-gray-500 mb-3">Gerar um pedido no sistema a partir deste pedido do site.{pedido.condicaoNome ? ` Condição: ${pedido.condicaoNome}.` : ''}</p>
      <div className="space-y-2 mb-4">
        {['NORMAL', 'ESPECIAL'].map(t => (
          <label key={t} className={`flex items-center gap-2 border rounded-lg px-3 py-2 cursor-pointer ${tipo === t ? 'border-sky-400 bg-sky-50' : 'border-gray-200'}`}>
            <input type="radio" name="tipo" checked={tipo === t} onChange={() => setTipo(t)} />
            <span className="text-sm font-medium text-gray-700">{t === 'NORMAL' ? 'Pedido normal (com nota)' : 'Pedido especial (sem nota)'}</span>
          </label>
        ))}
        {textoSugestao(pedido) && (
          <p className={`text-xs ${pedido.historicoTipos?.motivo === 'CONDICAO_NAO_PERMITE' ? 'text-amber-700' : 'text-gray-500'}`}>{textoSugestao(pedido)}</p>
        )}
      </div>

      <div className="mb-4">
        <label className="text-sm font-medium text-gray-700 block mb-1">{retirada ? 'Data de retirada' : 'Data de entrega'}</label>
        <input
          type="date"
          value={data}
          min={minData}
          onChange={e => setData(e.target.value)}
          className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
        />
        {data ? (
          <p className="text-xs text-gray-500 mt-1">{fmtDiaSemana(data)}</p>
        ) : (
          <p className="text-xs text-gray-500 mt-1">Sem data: será usado o próximo dia de entrega regular do cliente (a partir de amanhã).</p>
        )}
        {!retirada && data && data === hojeLocal() && (
          <p className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-2">
            Entrega para hoje (mesmo dia) — confira se dá tempo de separar e embarcar.
          </p>
        )}
        {pedido.encaixe && (
          <p className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-2">
            Encaixe — fora do dia regular do cliente, confirmar viabilidade
          </p>
        )}
      </div>

      {erro && <p className="text-sm text-red-600 mb-3">{erro}</p>}
      <div className="flex gap-2 justify-end">
        <button onClick={onClose} className="px-4 py-2 text-sm text-gray-600">Cancelar</button>
        <button
          onClick={confirmar}
          disabled={busy || bloqueado}
          title={bloqueado ? 'Ajuste o estoque do produto e atualize a fila para aprovar.' : undefined}
          className="px-4 py-2 text-sm font-semibold bg-sky-600 text-white rounded-lg disabled:opacity-50"
        >
          {busy ? 'Gerando…' : 'Gerar pedido'}
        </button>
      </div>
    </Modal>
  );
}

function VincularModal({ pedido, onClose, onDone }) {
  const [q, setQ] = useState(pedido.documentoCliente || '');
  const [res, setRes] = useState([]);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState('');
  const buscar = useCallback(async (termo) => {
    if (!termo || termo.length < 2) { setRes([]); return; }
    try { const r = await api.get('/clientes/buscar-global', { params: { q: termo } }); setRes(r.data?.data || []); }
    catch { setRes([]); }
  }, []);
  useEffect(() => { const t = setTimeout(() => buscar(q), 350); return () => clearTimeout(t); }, [q, buscar]);
  const vincular = async (c) => {
    setErro(''); setBusy(true);
    try { await congeladosService.vincularCliente(pedido.id, c.UUID); onDone(); }
    catch (e) { setErro(e?.response?.data?.error || 'Erro ao vincular.'); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} title={`Vincular cliente · pedido #${pedido.numero}`}>
      <p className="text-sm text-gray-500 mb-3">Procure o cadastro do cliente no sistema e vincule. Depois você poderá aprovar.</p>
      <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder="Nome, documento ou código…"
        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm mb-3 focus:ring-2 focus:ring-sky-200" />
      {erro && <p className="text-sm text-red-600 mb-2">{erro}</p>}
      <div className="max-h-64 overflow-y-auto space-y-1">
        {res.map(c => (
          <button key={c.UUID} disabled={busy} onClick={() => vincular(c)}
            className="w-full text-left px-3 py-2 rounded-lg raio-proprio border border-gray-100 hover:bg-sky-50 disabled:opacity-50">
            <div className="text-sm font-medium text-gray-800">{c.NomeFantasia || c.Nome}</div>
            <div className="text-xs text-gray-400">{c.Documento || 's/ doc'}{c.Codigo ? ` · cód ${c.Codigo}` : ''}</div>
          </button>
        ))}
        {q.length >= 2 && res.length === 0 && <p className="text-sm text-gray-400 py-4 text-center">Nenhum cliente encontrado.</p>}
      </div>
    </Modal>
  );
}

/* ===================== PRODUTOS ===================== */
const LS_FILTRO = 'congeladosAdmin.produtos.filtro';
const LS_CATS = 'congeladosAdmin.produtos.cats';

function ProdutosTab() {
  const [produtos, setProdutos] = useState([]);
  const [categorias, setCategorias] = useState([]);
  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState(() => localStorage.getItem(LS_FILTRO) || 'todos');
  const [cats, setCats] = useState(() => { try { return JSON.parse(localStorage.getItem(LS_CATS)) || []; } catch { return []; } });
  const [loading, setLoading] = useState(true);
  const [editando, setEditando] = useState(null);
  const [gerCats, setGerCats] = useState(false);
  const [embalagens, setEmbalagens] = useState([]);

  const salvarEmbalagens = (lista) => {
    const norm = [...new Set(lista.map(s => String(s).trim().toLowerCase()).filter(Boolean))];
    setEmbalagens(norm);
    congeladosService.setConfig('embalagens', norm).catch(() => {});
  };

  // persiste filtros
  useEffect(() => { localStorage.setItem(LS_FILTRO, filtro); }, [filtro]);
  useEffect(() => { localStorage.setItem(LS_CATS, JSON.stringify(cats)); }, [cats]);

  const carregar = useCallback(() => {
    setLoading(true);
    congeladosService.produtosApp({ busca: busca || undefined })
      .then(setProdutos).catch(() => setProdutos([])).finally(() => setLoading(false));
  }, [busca]);
  useEffect(() => { const t = setTimeout(carregar, busca ? 350 : 0); return () => clearTimeout(t); }, [busca, carregar]);
  useEffect(() => { api.get('/categorias-produto').then(r => setCategorias(Array.isArray(r.data) ? r.data : (r.data?.data || []))).catch(() => {}); }, []);
  useEffect(() => { congeladosService.getConfig().then(c => setEmbalagens(c.embalagens || [])).catch(() => {}); }, []);

  const toggleCat = (id) => setCats(c => c.includes(id) ? c.filter(x => x !== id) : [...c, id]);

  const filtrados = produtos.filter(p => {
    if (filtro === 'nosite' && !p.noSite) return false;
    if (filtro === 'fora' && p.noSite) return false;
    if (cats.length && !cats.includes(p.categoriaComercialId)) return false;
    return true;
  });

  const toggleSite = async (p) => {
    if (p.noSite) {
      if (!window.confirm(`Tirar "${p.nome}" do site de congelados?`)) return;
      await congeladosService.removerProdutoSite(p.produtoId); toast.success('Removido do site');
    } else {
      await congeladosService.salvarProdutoSite(p.produtoId, { ativo: true }); toast.success('Adicionado ao site');
    }
    carregar();
  };

  return (
    <div>
      <div className="flex flex-col md:flex-row md:items-center gap-2 mb-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input className="w-full border border-gray-300 rounded-lg pl-9 pr-3 py-2 text-sm" placeholder="Buscar produto do app..."
            value={busca} onChange={e => setBusca(e.target.value)} />
        </div>
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
          {[['todos', 'Todos'], ['nosite', 'No site'], ['fora', 'Fora']].map(([v, l]) => (
            <button key={v} onClick={() => setFiltro(v)}
              className={`px-3 py-1.5 text-xs rounded-md ${filtro === v ? 'bg-white shadow-sm font-medium text-gray-800' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>
        <button onClick={() => setGerCats(true)} className="text-xs px-3 py-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 flex items-center gap-1.5">
          <Tag className="h-4 w-4" /> Categorias do site
        </button>
      </div>

      {/* Categorias comerciais (multi-seleção, salvas) */}
      {categorias.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-3 items-center">
          <span className="text-xs text-gray-400 mr-1">Categorias:</span>
          {categorias.map(c => (
            <button key={c.id} onClick={() => toggleCat(c.id)}
              className={`text-xs px-2.5 py-1 rounded-full border ${cats.includes(c.id) ? 'bg-sky-600 text-white border-sky-600' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{c.nome}</button>
          ))}
          {cats.length > 0 && <button onClick={() => setCats([])} className="text-xs text-gray-400 underline ml-1">limpar</button>}
        </div>
      )}
      <p className="text-xs text-gray-400 mb-3">Escolha os produtos congelados que aparecem no site. Os do Kit Festa aparecem sinalizados — decida em qual site cada um entra.</p>

      {loading ? <div className="p-12 text-center text-gray-400"><Loader2 className="h-6 w-6 animate-spin inline" /></div>
        : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtrados.map(p => (
              <div key={p.produtoId} className={`bg-white rounded-xl border p-3 flex gap-3 ${p.noSite ? 'border-sky-200' : 'border-gray-200'}`}>
                <div className="w-16 h-16 rounded-lg bg-gray-100 shrink-0 overflow-hidden flex items-center justify-center">
                  {imgUrl(p.imagem) ? <img src={imgUrl(p.imagem)} alt={p.nome} className="w-full h-full object-cover" /> : <ImageOff className="h-5 w-5 text-gray-300" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-sm text-gray-800 truncate">{p.nome}</div>
                  <div className="text-xs text-gray-400">{p.categoriaComercial || '—'}{p.noKitFesta && <span className="ml-1 text-emerald-500">· Kit Festa</span>}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{money(p.site?.precoCongelados ?? p.valorVenda)}
                    {p.site?.destaque && <Star className="h-3 w-3 text-amber-400 inline ml-1 fill-amber-400" />}</div>
                  <div className="flex gap-1.5 mt-2">
                    <button onClick={() => toggleSite(p)}
                      className={`text-xs px-2 py-1 rounded-md flex items-center gap-1 ${p.noSite ? 'bg-sky-50 text-sky-700' : 'bg-gray-100 text-gray-600'}`}>
                      {p.noSite ? <><Check className="h-3 w-3" /> No site</> : <><Plus className="h-3 w-3" /> Add</>}
                    </button>
                    {p.noSite && <button onClick={() => setEditando(p)} className="text-xs px-2 py-1 rounded-md border border-gray-200 text-gray-600">Configurar</button>}
                  </div>
                </div>
              </div>
            ))}
            {filtrados.length === 0 && <div className="col-span-full text-center text-gray-400 text-sm py-12">Nenhum produto.</div>}
          </div>
        )}

      {editando && <ModalConfigProduto produto={editando} embalagens={embalagens} onEmbalagens={salvarEmbalagens} onClose={() => setEditando(null)} onSaved={() => { setEditando(null); carregar(); }} />}
      {gerCats && <ModalCategorias categorias={categorias} onClose={() => setGerCats(false)} />}
    </div>
  );
}

// Define o nome (apelido) que cada categoria comercial mostra no site, a ordem e se fica oculta.
function ModalCategorias({ categorias, onClose }) {
  const [map, setMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    congeladosService.getConfig().then(c => setMap(c.categoriasNomes || {})).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const up = (id, patch) => setMap(m => ({ ...m, [id]: { ...(typeof m[id] === 'object' ? m[id] : (m[id] ? { nome: m[id] } : {})), ...patch } }));
  const val = (id) => { const v = map[id]; return typeof v === 'string' ? { nome: v } : (v || {}); };

  const salvar = async () => {
    setSalvando(true);
    try { await congeladosService.setConfig('categoriasNomes', map); toast.success('Categorias salvas'); onClose(); }
    catch { toast.error('Erro ao salvar'); }
    finally { setSalvando(false); }
  };

  return (
    <Modal onClose={onClose} title="Categorias do site">
      <p className="text-sm text-gray-500 mb-3">Defina o nome que cada categoria mostra no site (sem mexer no nome do sistema), a ordem, se aparece e o <b>preparo</b> que aparece no card de cada produto.</p>
      {loading ? <div className="py-8 text-center text-gray-400"><Loader2 className="h-5 w-5 animate-spin inline" /></div> : (
        <div className="space-y-2 max-h-[55vh] overflow-y-auto">
          {categorias.map(c => {
            const v = val(c.id);
            return (
              <div key={c.id} className="border border-gray-100 rounded-lg p-2.5">
                <div className="text-xs text-gray-400 mb-1">Sistema: {c.nome}</div>
                <div className="flex items-center gap-2">
                  <input value={v.nome ?? ''} onChange={e => up(c.id, { nome: e.target.value })} placeholder={c.nome}
                    className="flex-1 border border-gray-300 rounded-lg px-3 py-1.5 text-sm" />
                  <input value={v.ordem ?? ''} onChange={e => up(c.id, { ordem: e.target.value === '' ? undefined : Number(e.target.value) })}
                    placeholder="ordem" inputMode="numeric" className="w-16 border border-gray-300 rounded-lg px-2 py-1.5 text-sm" />
                  <label className="flex items-center gap-1 text-xs text-gray-500 whitespace-nowrap">
                    <input type="checkbox" checked={!!v.oculto} onChange={e => up(c.id, { oculto: e.target.checked })} /> ocultar
                  </label>
                </div>
                <input value={v.preparo ?? ''} onChange={e => up(c.id, { preparo: e.target.value })} placeholder="Preparo no card (ex.: Para fritar)"
                  className="w-full mt-2 border border-gray-300 rounded-lg px-3 py-1.5 text-sm" />
              </div>
            );
          })}
          {categorias.length === 0 && <p className="text-sm text-gray-400 text-center py-4">Nenhuma categoria comercial cadastrada no sistema.</p>}
        </div>
      )}
      <div className="flex gap-2 mt-4">
        <button onClick={salvar} disabled={salvando} className="flex-1 bg-sky-600 text-white rounded-lg py-2 text-sm font-medium hover:bg-sky-700 disabled:opacity-50 flex items-center justify-center gap-1.5">
          {salvando && <Loader2 className="h-4 w-4 animate-spin" />} Salvar
        </button>
        <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500 border border-gray-200 rounded-lg">Fechar</button>
      </div>
    </Modal>
  );
}

function ModalConfigProduto({ produto, embalagens = [], onEmbalagens, onClose, onSaved }) {
  const s = produto.site || {};
  const [novaEmb, setNovaEmb] = useState('');
  const opcoesEmb = [...new Set([...(embalagens || []), s.embalagem].filter(Boolean))];

  const addEmb = () => {
    const v = novaEmb.trim().toLowerCase();
    if (!v) return;
    if (!embalagens.includes(v) && onEmbalagens) onEmbalagens([...embalagens, v]);
    setForm(f => ({ ...f, embalagem: v }));
    setNovaEmb('');
  };
  const removeEmb = (e) => {
    if (onEmbalagens) onEmbalagens(embalagens.filter(x => x !== e));
    setForm(f => (f.embalagem === e ? { ...f, embalagem: embalagens.filter(x => x !== e)[0] || 'caixa' } : f));
  };
  const [form, setForm] = useState({
    nomeSite: s.nomeSite || '',
    precoCongelados: s.precoCongelados ?? '',
    unidadesPorCaixa: s.unidadesPorCaixa ?? 0,
    embalagem: s.embalagem || 'caixa',
    descricaoSite: s.descricaoSite || '',
    destaque: !!s.destaque,
    ordem: s.ordem ?? 0,
    ativo: s.ativo !== false,
  });
  const [salvando, setSalvando] = useState(false);
  const [fotoUrl, setFotoUrl] = useState(produto.imagem || null);
  const [enviandoFoto, setEnviandoFoto] = useState(false);
  const fotoRef = useRef(null);

  const onFoto = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast.error('Imagem muito grande (máx 5MB)'); return; }
    setEnviandoFoto(true);
    try {
      const r = await congeladosService.uploadFotoProduto(produto.produtoId, file);
      const nova = Array.isArray(r) ? r[0]?.url : null;
      if (nova) setFotoUrl(nova);
      toast.success('Foto enviada — já aparece no site');
    } catch (err) { toast.error(err.response?.data?.error || 'Erro ao enviar foto (precisa ser admin).'); }
    finally { setEnviandoFoto(false); if (fotoRef.current) fotoRef.current.value = ''; }
  };
  const salvar = async () => {
    setSalvando(true);
    try {
      await congeladosService.salvarProdutoSite(produto.produtoId, {
        ...form,
        precoCongelados: form.precoCongelados === '' ? '' : Number(String(form.precoCongelados).replace(',', '.')),
      });
      toast.success('Configuração salva'); onSaved();
    } catch (e) { toast.error(e.response?.data?.error || 'Erro ao salvar'); }
    finally { setSalvando(false); }
  };
  return (
    <Modal onClose={onClose} title={produto.nome}>
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="w-20 h-20 rounded-lg overflow-hidden bg-gray-100 flex items-center justify-center shrink-0">
            {fotoUrl ? <img src={imgUrl(fotoUrl)} alt="" className="w-full h-full object-cover" /> : <ImageOff className="h-6 w-6 text-gray-300" />}
          </div>
          <div>
            <button type="button" onClick={() => fotoRef.current?.click()} disabled={enviandoFoto}
              className="text-xs px-3 py-2 rounded-lg border border-sky-200 text-sky-700 hover:bg-sky-50 flex items-center gap-1.5 disabled:opacity-50">
              {enviandoFoto ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {fotoUrl ? 'Trocar foto' : 'Adicionar foto'}
            </button>
            <p className="text-[11px] text-gray-400 mt-1">Aparece no site e no app · máx 5MB</p>
            <input ref={fotoRef} type="file" accept="image/*" className="hidden" onChange={onFoto} />
          </div>
        </div>
        <div>
          <label className="text-xs text-gray-500">Nome no site</label>
          <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={form.nomeSite}
            onChange={e => setForm({ ...form, nomeSite: e.target.value })} placeholder={produto.nome} />
          <p className="text-[11px] text-gray-400 mt-0.5">Vazio = usa o nome do sistema. O pedido gerado no sistema sempre usa o nome do sistema ({produto.nome}).</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-xs text-gray-500">Preço do site (R$)</label>
            <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={form.precoCongelados}
              onChange={e => setForm({ ...form, precoCongelados: e.target.value })} placeholder={`app: ${Number(produto.valorVenda).toFixed(2)}`} inputMode="decimal" />
            <p className="text-[11px] text-gray-400 mt-0.5">Vazio = usa o cálculo automático (condição + negociação).</p>
          </div>
          <div>
            <label className="text-xs text-gray-500">Unidades</label>
            <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={form.unidadesPorCaixa}
              onChange={e => setForm({ ...form, unidadesPorCaixa: e.target.value })} inputMode="numeric" placeholder="0 = não mostrar" />
          </div>
        </div>
        <div>
          <label className="text-xs text-gray-500">Embalagem (como aparece no card)</label>
          <SelectBusca className="w-full" value={form.embalagem}
            onChange={e => setForm({ ...form, embalagem: e.target.value })}>
            {opcoesEmb.map(e => <option key={e} value={e}>{e}</option>)}
          </SelectBusca>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {(embalagens || []).map(e => (
              <span key={e} className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full border ${form.embalagem === e ? 'bg-sky-50 border-sky-300 text-sky-700' : 'border-gray-200 text-gray-600'}`}>
                <button type="button" onClick={() => setForm({ ...form, embalagem: e })}>{e}</button>
                <button type="button" onClick={() => removeEmb(e)} className="text-gray-300 hover:text-red-500" title="Excluir da lista">×</button>
              </span>
            ))}
            <input value={novaEmb} onChange={e => setNovaEmb(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addEmb(); } }}
              placeholder="nova embalagem" className="border border-gray-300 rounded-full px-3 py-1 text-xs w-32" />
            <button type="button" onClick={addEmb} className="text-xs px-2.5 py-1 rounded-full bg-sky-600 text-white">+ adicionar</button>
          </div>
          <p className="text-[11px] text-gray-400 mt-1">No card aparece: "{form.embalagem || 'caixa'}{form.unidadesPorCaixa ? ` · ${form.unidadesPorCaixa} un` : ''}". Digite uma nova e clique "adicionar" — fica salva na lista.</p>
        </div>
        <div>
          <label className="text-xs text-gray-500">Descrição no site</label>
          <textarea className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm h-16" value={form.descricaoSite}
            onChange={e => setForm({ ...form, descricaoSite: e.target.value })} placeholder="Texto que aparece no card do produto" />
        </div>
        <div className="grid grid-cols-2 gap-2 items-center">
          <div>
            <label className="text-xs text-gray-500">Ordem</label>
            <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" value={form.ordem}
              onChange={e => setForm({ ...form, ordem: e.target.value })} inputMode="numeric" />
          </div>
          <div className="space-y-1 pt-4">
            <label className="flex items-center gap-2 text-sm text-gray-600">
              <input type="checkbox" checked={form.destaque} onChange={e => setForm({ ...form, destaque: e.target.checked })} /> Destaque (Mais pedidos)
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-600">
              <input type="checkbox" checked={form.ativo} onChange={e => setForm({ ...form, ativo: e.target.checked })} /> Ativo no site
            </label>
          </div>
        </div>
      </div>
      <div className="flex gap-2 mt-4">
        <button onClick={salvar} disabled={salvando}
          className="flex-1 bg-sky-600 text-white rounded-lg py-2 text-sm font-medium hover:bg-sky-700 disabled:opacity-50 flex items-center justify-center gap-1.5">
          {salvando && <Loader2 className="h-4 w-4 animate-spin" />} Salvar
        </button>
        <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500 border border-gray-200 rounded-lg">Fechar</button>
      </div>
    </Modal>
  );
}

/* ===================== CONFIGURAÇÕES ===================== */
function ConfigTab() {
  const [cfg, setCfg] = useState(null);
  const [loading, setLoading] = useState(true);
  const [salvando, setSalvando] = useState(null);

  const carregar = () => {
    setLoading(true);
    congeladosService.getConfig().then(setCfg).catch(() => toast.error('Erro ao carregar configurações')).finally(() => setLoading(false));
  };
  useEffect(carregar, []);

  const salvarSecao = async (chave, valor) => {
    setSalvando(chave);
    try { await congeladosService.setConfig(chave, valor); toast.success('Salvo'); }
    catch { toast.error('Erro ao salvar'); }
    finally { setSalvando(null); }
  };
  const up = (chave, patch) => setCfg(c => ({ ...c, [chave]: { ...c[chave], ...patch } }));
  const upDif = (i, patch) => setCfg(c => ({
    ...c,
    diferenciais: (Array.isArray(c.diferenciais) ? c.diferenciais : []).map((d, k) => k === i ? { ...d, ...patch } : d),
  }));

  if (loading || !cfg) return <div className="p-12 text-center text-gray-400"><Loader2 className="h-6 w-6 animate-spin inline" /></div>;

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Secao titulo="Dados da loja" icon={Store} onSave={() => salvarSecao('loja', cfg.loja)} saving={salvando === 'loja'}>
        <LogoUploader logoUrl={cfg.logoUrl} onChanged={(url) => setCfg(c => ({ ...c, logoUrl: url }))} />
        <Campo label="Nome" value={cfg.loja?.nome || ''} onChange={e => up('loja', { nome: e.target.value })} />
        <Campo label="Slogan" value={cfg.loja?.slogan || ''} onChange={e => up('loja', { slogan: e.target.value })} />
        <Campo label="Desde" value={cfg.loja?.desde || ''} onChange={e => up('loja', { desde: e.target.value })} />
        <Campo label="Endereço" value={cfg.loja?.endereco || ''} onChange={e => up('loja', { endereco: e.target.value })} />
        <div className="grid grid-cols-2 gap-2">
          <Campo label="Telefone (exibição)" value={cfg.loja?.telefone || ''} onChange={e => up('loja', { telefone: e.target.value })} />
          <Campo label="WhatsApp (só números)" value={cfg.loja?.whatsapp || ''} onChange={e => up('loja', { whatsapp: e.target.value })} />
        </div>
        <Campo label="Instagram (sem @)" value={cfg.loja?.instagram || ''} onChange={e => up('loja', { instagram: e.target.value })} />
        <Campo label="Facebook (usuário ou link)" value={cfg.loja?.facebook || ''} onChange={e => up('loja', { facebook: e.target.value })} />
        <Campo label="E-mail de atendimento" value={cfg.loja?.email || ''} onChange={e => up('loja', { email: e.target.value })} />
        <Campo label="Link do mapa (Google Maps)" value={cfg.loja?.mapsUrl || ''} onChange={e => up('loja', { mapsUrl: e.target.value })} placeholder="https://maps.app.goo.gl/..." />
      </Secao>

      <Secao titulo="Topo do site (linha pequena)" icon={Megaphone} onSave={() => salvarSecao('hero', cfg.hero)} saving={salvando === 'hero'}>
        <Campo label="Linha pequena acima do título" value={cfg.hero?.kicker || ''} onChange={e => up('hero', { kicker: e.target.value })} />
        <p className="text-[11px] text-gray-400">É a frase de cima do topo (ex.: “Joinville/SC · Frota própria refrigerada”). O título, o texto e as imagens do topo são editados no bloco <b>“Nossa História”</b>.</p>
      </Secao>

      <Secao titulo="Seção “Dois jeitos de pedir”" icon={Megaphone} onSave={() => salvarSecao('caminhos', cfg.caminhos)} saving={salvando === 'caminhos'}>
        <Campo label="Título" value={cfg.caminhos?.titulo || ''} onChange={e => up('caminhos', { titulo: e.target.value })} />
        <div>
          <label className="text-xs text-gray-500">Subtítulo</label>
          <textarea className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm h-16" value={cfg.caminhos?.subtitulo || ''}
            onChange={e => up('caminhos', { subtitulo: e.target.value })} />
        </div>
      </Secao>

      <Secao titulo="Destaques (faixa abaixo dos cards)" icon={Star} onSave={() => salvarSecao('diferenciais', cfg.diferenciais)} saving={salvando === 'diferenciais'}>
        <p className="text-[11px] text-gray-400">São os 4 quadradinhos da faixa (ex.: “desde 2007 · Tradição”). Edite os textos como quiser.</p>
        {(cfg.diferenciais || []).map((d, i) => (
          <div key={i} className="border border-gray-100 rounded-lg p-2.5 space-y-2">
            <div className="text-xs text-gray-400">Destaque {i + 1}</div>
            <Campo label="Linha amarela (ex.: desde 2007)" value={d.num || ''} onChange={e => upDif(i, { num: e.target.value })} />
            <Campo label="Título (ex.: Tradição)" value={d.titulo || ''} onChange={e => upDif(i, { titulo: e.target.value })} />
            <div>
              <label className="text-xs text-gray-500">Texto</label>
              <textarea className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm h-14" value={d.texto || ''}
                onChange={e => upDif(i, { texto: e.target.value })} />
            </div>
          </div>
        ))}
      </Secao>

      <Secao titulo="Nossa História (página inicial)" icon={ImageIcon} onSave={() => salvarSecao('historia', cfg.historia)} saving={salvando === 'historia'}>
        <Campo label="Título" value={cfg.historia?.titulo || ''} onChange={e => up('historia', { titulo: e.target.value })} />
        <div>
          <label className="text-xs text-gray-500">Texto (cada parágrafo em uma linha)</label>
          <textarea className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm h-40" value={cfg.historia?.texto || ''}
            onChange={e => up('historia', { texto: e.target.value })} />
        </div>
        <Campo label="Frase de destaque (manuscrita, opcional)" value={cfg.historia?.frase || ''} onChange={e => up('historia', { frase: e.target.value })} />
        <HistoriaImagens imagens={cfg.historia?.imagens || []} onChange={(imagens) => up('historia', { imagens })} />
      </Secao>

      <Secao titulo="Entregas — fim de semana" icon={Settings} onSave={() => salvarSecao('entregas', cfg.entregas || {})} saving={salvando === 'entregas'}>
        <p className="text-[11px] text-gray-400">Quando o cliente escolhe uma data no calendário do site, sábado e domingo só ficam disponíveis se você liberar aqui. O dia regular do cadastro do cliente é sempre aceito.</p>
        <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
          <input type="checkbox" checked={!!cfg.entregas?.sabado} onChange={e => up('entregas', { sabado: e.target.checked })} /> Permitir entrega no <b>sábado</b>
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
          <input type="checkbox" checked={!!cfg.entregas?.domingo} onChange={e => up('entregas', { domingo: e.target.checked })} /> Permitir entrega no <b>domingo</b>
        </label>
      </Secao>

      <Secao titulo="Área de congelados (login)" icon={Settings} onSave={() => salvarSecao('congelados', cfg.congelados)} saving={salvando === 'congelados'}>
        <Campo label="Título do login" value={cfg.congelados?.loginTitulo || ''} onChange={e => up('congelados', { loginTitulo: e.target.value })} />
        <div>
          <label className="text-xs text-gray-500">Texto do login</label>
          <textarea className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm h-16" value={cfg.congelados?.loginSub || ''}
            onChange={e => up('congelados', { loginSub: e.target.value })} />
        </div>
      </Secao>
    </div>
  );
}

const Campo = ({ label, ...props }) => (
  <div>
    <label className="text-xs text-gray-500">{label}</label>
    <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" {...props} />
  </div>
);

function Secao({ titulo, icon: Icon, children, onSave, saving }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-semibold text-gray-800 flex items-center gap-1.5 text-sm"><Icon className="h-4 w-4 text-sky-600" /> {titulo}</h3>
        <button onClick={onSave} disabled={saving}
          className="text-xs px-3 py-1.5 rounded-lg bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50 flex items-center gap-1">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Salvar
        </button>
      </div>
      <div className="space-y-2.5">{children}</div>
    </div>
  );
}

function LogoUploader({ logoUrl, onChanged }) {
  const inputRef = useRef(null);
  const [enviando, setEnviando] = useState(false);
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) return toast.error('Imagem muito grande (máx 3MB)');
    setEnviando(true);
    try { const { logoUrl: url } = await congeladosService.uploadLogo(file); onChanged(url); toast.success('Logo atualizada'); }
    catch (err) { toast.error(err.response?.data?.error || 'Erro ao enviar logo'); }
    finally { setEnviando(false); if (inputRef.current) inputRef.current.value = ''; }
  };
  return (
    <div>
      <label className="text-xs text-gray-500">Logo do site</label>
      <div className="flex items-center gap-3 mt-1">
        <div className="w-16 h-16 rounded-lg bg-gray-800 flex items-center justify-center overflow-hidden shrink-0">
          {imgUrl(logoUrl) ? <img src={imgUrl(logoUrl)} alt="logo" className="w-full h-full object-contain" /> : <ImageIcon className="h-5 w-5 text-gray-500" />}
        </div>
        <div>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={enviando}
            className="text-xs px-3 py-2 rounded-lg border border-sky-200 text-sky-700 hover:bg-sky-50 flex items-center gap-1.5 disabled:opacity-50">
            {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Trocar logo
          </button>
          <p className="text-[11px] text-gray-400 mt-1">PNG com fundo transparente · máx 3MB</p>
        </div>
        <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={onFile} />
      </div>
    </div>
  );
}

// Gerenciador das imagens do carrossel "Nossa História": envia, remove e reordena.
function HistoriaImagens({ imagens = [], onChange }) {
  const inputRef = useRef(null);
  const [enviando, setEnviando] = useState(false);

  const adicionar = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setEnviando(true);
    try {
      const novas = [];
      for (const f of files) {
        if (f.size > 3 * 1024 * 1024) { toast.error(`${f.name}: imagem muito grande (máx 3MB)`); continue; }
        const { url } = await congeladosService.uploadImagem(f);
        if (url) novas.push(url);
      }
      if (novas.length) { onChange([...imagens, ...novas]); toast.success('Imagem enviada — clique em Salvar para publicar'); }
    } catch (err) { toast.error(err.response?.data?.error || 'Erro ao enviar imagem (precisa ser admin).'); }
    finally { setEnviando(false); if (inputRef.current) inputRef.current.value = ''; }
  };
  const remover = (i) => onChange(imagens.filter((_, k) => k !== i));
  const mover = (i, d) => {
    const j = i + d; if (j < 0 || j >= imagens.length) return;
    const arr = [...imagens]; [arr[i], arr[j]] = [arr[j], arr[i]]; onChange(arr);
  };

  return (
    <div>
      <label className="text-xs text-gray-500">Imagens do carrossel</label>
      <div className="grid grid-cols-3 gap-2 mt-1">
        {imagens.map((src, i) => (
          <div key={i} className="relative group rounded-lg overflow-hidden border border-gray-200 aspect-[4/3] bg-gray-100">
            <img src={imgUrl(src)} alt="" className="w-full h-full object-cover" />
            <button type="button" onClick={() => remover(i)} title="Remover"
              className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-red-600">
              <X size={13} />
            </button>
            <div className="absolute bottom-1 left-1 flex gap-1">
              <button type="button" onClick={() => mover(i, -1)} disabled={i === 0} title="Mover para a esquerda"
                className="w-6 h-6 rounded bg-black/55 text-white text-sm leading-none disabled:opacity-30">‹</button>
              <button type="button" onClick={() => mover(i, 1)} disabled={i === imagens.length - 1} title="Mover para a direita"
                className="w-6 h-6 rounded bg-black/55 text-white text-sm leading-none disabled:opacity-30">›</button>
            </div>
          </div>
        ))}
        <button type="button" onClick={() => inputRef.current?.click()} disabled={enviando}
          className="aspect-[4/3] rounded-lg border-2 border-dashed border-gray-300 text-gray-400 hover:border-sky-300 hover:text-sky-500 flex flex-col items-center justify-center gap-1 text-xs disabled:opacity-50">
          {enviando ? <Loader2 className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
          {enviando ? 'Enviando…' : 'Adicionar'}
        </button>
      </div>
      <p className="text-[11px] text-gray-400 mt-1">Aparecem em rotação ao lado do texto. As setas mudam a ordem · máx 3MB cada. Lembre de clicar em <b>Salvar</b>.</p>
      <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={adicionar} />
    </div>
  );
}

/* ===================== MODAL ===================== */
function Modal({ title, children, onClose, max = 'max-w-md' }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={onClose}>
      <div className={`bg-white rounded-2xl shadow-xl w-full ${max} max-h-[90vh] overflow-y-auto p-5`} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-gray-800">{title}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
