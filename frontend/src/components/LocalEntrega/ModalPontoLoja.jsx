import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { X, MapPin, LocateFixed, Check, Loader2, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import { dentroDoBrasil } from './lojaUtils';

// ─────────────────────────────────────────────────────────────────────────────
// Marcar o PONTO NO MAPA da "outra loja" do cliente (OpenStreetMap, sem chave).
//
// Componente PRÓPRIO, de propósito: o ModalPontoGps grava o ponto no CADASTRO do cliente (e passa pela
// validação/autorização do GPS do cadastro). Este aqui NUNCA grava nada sozinho: só devolve "lat,lng"
// para quem chamou (onEscolher), e quem chamou grava na outra loja.
// O alfinete fica fixo no centro; a pessoa arrasta o MAPA até a porta da loja.
// ─────────────────────────────────────────────────────────────────────────────

const parseLatLng = (s) => {
    if (!s) return null;
    const [lat, lng] = String(s).split(',').map(x => parseFloat(String(x).trim()));
    if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
    return { lat, lng };
};
const fmt = (c) => `${c.lat.toFixed(6)},${c.lng.toFixed(6)}`;
const BRASIL = { lat: -14.235, lng: -51.925 };
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ZOOM_MINIMO = 14; // mapa do Brasil inteiro não vale como ponto de loja: precisa aproximar até a rua

/**
 * Props:
 *   aberto, onFechar
 *   titulo       ex.: "Outra loja (Joinville)"
 *   pontoAtual   "lat,lng" já marcado (aparece como bolinha cinza)
 *   centro       { lat, lng, zoom } onde abrir quando ainda NÃO há ponto (cidade da loja); sem isso abre como sempre
 *   onEscolher   async (ponto "lat,lng") => void — quem chama grava; se lançar erro, a janela fica aberta
 */
export default function ModalPontoLoja({ aberto, onFechar, titulo = 'Outra loja', pontoAtual = null, centro = null, onEscolher }) {
    const mapRef = useRef(null);
    const mapObj = useRef(null);
    const marcPos = useRef(null);
    const [salvando, setSalvando] = useState(false);
    const [buscandoPos, setBuscandoPos] = useState(false);
    const [erro, setErro] = useState('');
    const [zoom, setZoom] = useState(0);
    const confirmandoRef = useRef(false); // toque duplo em "Usar este ponto": o estado `salvando` só vale no próximo render

    // Monta o mapa quando abre; desmonta ao fechar
    useEffect(() => {
        if (!aberto) return undefined;
        setErro(''); setSalvando(false); setZoom(0);
        let cancelado = false;
        // espera o portal pintar o <div> do mapa
        const t = setTimeout(() => {
            if (cancelado || !mapRef.current || mapObj.current) return;
            const p0 = parseLatLng(pontoAtual);
            const atual = p0 && dentroDoBrasil(p0.lat, p0.lng) ? p0 : null; // ponto fora do Brasil é erro de cadastro: abre pela cidade
            const inicial = atual || centro || BRASIL;
            const map = L.map(mapRef.current, { zoomControl: true, attributionControl: true })
                .setView([inicial.lat, inicial.lng], atual ? 18 : (centro ? centro.zoom || 13 : 4));
            L.tileLayer(TILES, { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
            if (atual) {
                L.circleMarker([atual.lat, atual.lng], { radius: 9, color: '#9ca3af', fillColor: '#9ca3af', fillOpacity: 0.5, weight: 2 })
                    .addTo(map).bindTooltip('Ponto atual da outra loja');
            } else if (!centro && navigator.geolocation) {
                // sem ponto e sem cidade conhecida: tenta abrir perto de onde a pessoa está (só uma vez, sem insistir)
                navigator.geolocation.getCurrentPosition(
                    (pos) => { if (mapObj.current) mapObj.current.setView([pos.coords.latitude, pos.coords.longitude], 16); },
                    () => { /* sem permissão: segue no mapa do Brasil, a pessoa arrasta */ },
                    { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 }
                );
            }
            map.on('zoomend', () => setZoom(map.getZoom()));
            setZoom(map.getZoom());
            mapObj.current = map;
            setTimeout(() => { try { map.invalidateSize(); } catch { /* mapa já fechado */ } }, 120);
        }, 0);
        return () => {
            cancelado = true;
            clearTimeout(t);
            if (mapObj.current) { mapObj.current.remove(); mapObj.current = null; }
            marcPos.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [aberto]);

    if (!aberto) return null;

    const usarMinhaPosicao = () => {
        if (!navigator.geolocation) {
            toast('Este aparelho não informa a localização. Arraste o mapa até a porta da loja.', { duration: 6000 });
            return;
        }
        setBuscandoPos(true);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setBuscandoPos(false);
                const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
                if (!mapObj.current) return;
                mapObj.current.setView([p.lat, p.lng], 18);
                if (marcPos.current) marcPos.current.setLatLng([p.lat, p.lng]);
                else {
                    marcPos.current = L.circleMarker([p.lat, p.lng], { radius: 7, color: '#ffffff', fillColor: '#3b82f6', fillOpacity: 1, weight: 2 })
                        .addTo(mapObj.current).bindTooltip('Você está aqui');
                }
            },
            () => {
                setBuscandoPos(false);
                toast('Não consegui pegar sua localização. Confira se o aparelho deixou o site usar o GPS, ou arraste o mapa até a porta da loja.', { duration: 7000 });
            },
            { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
        );
    };

    const confirmar = async () => {
        if (confirmandoRef.current || !mapObj.current || salvando || mapObj.current.getZoom() < ZOOM_MINIMO) return;
        const c = mapObj.current.getCenter().wrap(); // arrastar o mapa várias voltas devolve longitude fora de -180..180
        if (!dentroDoBrasil(c.lat, c.lng)) {
            setErro('Esse ponto está fora do Brasil. Arraste o mapa até a porta da loja.');
            return;
        }
        confirmandoRef.current = true;
        setSalvando(true); setErro('');
        try {
            await onEscolher(fmt({ lat: c.lat, lng: c.lng }));
            onFechar();
        } catch (e) {
            setErro((e && e.message) || 'Não foi possível salvar o ponto.');
        } finally {
            confirmandoRef.current = false;
            setSalvando(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-[9999] flex items-end md:items-center justify-center bg-black/50 p-0 md:p-4"
            onClick={(e) => e.stopPropagation()}>
            <div className="bg-white w-full md:max-w-lg rounded-t-2xl md:rounded-2xl shadow-xl max-h-[95vh] flex flex-col" role="dialog" aria-modal="true" aria-label="Marcar o ponto da outra loja">
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-mint p-1.5 rounded-lg shrink-0"><MapPin className="h-4 w-4 text-primary" /></div>
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 truncate">Ponto no mapa{titulo ? ` — ${titulo}` : ''}</p>
                            <p className="text-[11px] text-gray-600">Arraste o mapa até a porta da loja</p>
                        </div>
                    </div>
                    <button type="button" onClick={onFechar} aria-label="Fechar"
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="relative shrink-0">
                    <div ref={mapRef} className="relative z-0 isolate h-72 md:h-80 w-full" />
                    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full z-[500] pointer-events-none drop-shadow-md">
                        <MapPin className="h-9 w-9 text-red-600 fill-red-600/20" strokeWidth={2.2} />
                    </div>
                </div>

                <div className="p-4 space-y-2 overflow-y-auto">
                    <p className="text-xs text-gray-600">
                        Este ponto vale <b>só para a outra loja</b>. O ponto do endereço do cadastro não muda.
                    </p>
                    {zoom < ZOOM_MINIMO && (
                        <p className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                            Aproxime o mapa (botão + ou "Minha posição") até enxergar a rua da loja. Só então dá para usar o ponto.
                        </p>
                    )}
                    {erro && (
                        <div className="text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{erro}</span>
                        </div>
                    )}
                    <button type="button" onClick={usarMinhaPosicao} disabled={buscandoPos}
                        className="w-full min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm flex items-center justify-center gap-2 disabled:opacity-60">
                        {buscandoPos ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
                        Minha posição
                    </button>
                    <div className="flex flex-col-reverse md:flex-row gap-2">
                        <button type="button" onClick={onFechar} disabled={salvando}
                            className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">
                            Cancelar
                        </button>
                        <button type="button" onClick={confirmar} disabled={salvando || zoom < ZOOM_MINIMO}
                            className="flex-1 min-h-[44px] px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm flex items-center justify-center gap-2 disabled:opacity-50">
                            {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                            {salvando ? 'Salvando…' : 'Usar este ponto'}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}

// Mapinha só para ver (sem arrastar, sem zoom): usado no cartão da ficha
export function MiniMapaPonto({ ponto, className = '' }) {
    const ref = useRef(null);
    useEffect(() => {
        const p = parseLatLng(ponto);
        if (!p || !ref.current) return undefined;
        const map = L.map(ref.current, {
            zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false,
            doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false,
        }).setView([p.lat, p.lng], 16);
        L.tileLayer(TILES, { maxZoom: 19 }).addTo(map);
        L.circleMarker([p.lat, p.lng], { radius: 9, color: '#ffffff', weight: 2, fillColor: '#dc2626', fillOpacity: 1 }).addTo(map);
        return () => { map.remove(); };
    }, [ponto]);
    if (!parseLatLng(ponto)) return null;
    return <div ref={ref} className={`relative z-0 isolate h-32 w-full rounded-lg overflow-hidden border border-gray-200 pointer-events-none ${className}`} aria-label="Mapa com o ponto da outra loja" />;
}
