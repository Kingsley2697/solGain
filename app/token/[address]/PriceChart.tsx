"use client";

import { AreaSeries, BaselineSeries, CandlestickSeries, ColorType, createChart, LineSeries, type IPriceLine, type UTCTimestamp } from "lightweight-charts";
import { BarChart3, ChartArea, ChartCandlestick, ChartLine, Crosshair, Expand, Magnet, Minus, MousePointer2, Ruler, Settings2, Trash2, TrendingUp, Type } from "lucide-react";
import { useEffect, useRef, useState, type Dispatch, type FormEvent, type PointerEvent as ReactPointerEvent, type SetStateAction } from "react";
import type { MarketToken } from "@/lib/market";
import { useTheme } from "@/components/theme-provider";
import { TokenCommunityNews } from "./TokenCommunityNews";
import type { ExitOrder } from "@/lib/exit-orders";

const ranges = ["1h", "24h", "7d", "30d", "90d", "1y", "All"] as const;
const periods = ["24h", "7d", "30d", "YTD"] as const;
type Range = (typeof ranges)[number];
type Period = (typeof periods)[number];
type ChartType = "area" | "line" | "candles" | "hollow-candles";
type DrawingTool = "pointer" | "trend" | "horizontal" | "measure" | "text";
type ChartDrawing = { id: string; tool: Exclude<DrawingTool, "pointer">; x1: number; y1: number; x2: number; y2: number; price1: number | null; price2: number | null; note?: string };
type ChartState = "loading" | "live" | "reconnecting" | "unavailable";
type OhlcvItem = { unixTime?: number; time?: number; o?: number; h?: number; l?: number; c?: number; v?: number };
type Candle = { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume: number };
type VolumeBucket = { low: number; high: number; up: number; down: number; total: number };
const noExitOrders: ExitOrder[] = [];

function readCandles(items: OhlcvItem[]): Candle[] {
  return items.map(item => ({ time: Number(item.unixTime ?? item.time) as UTCTimestamp, open: Number(item.o), high: Number(item.h), low: Number(item.l), close: Number(item.c), volume: Number(item.v) })).filter(item => Number.isFinite(item.time) && item.time > 0 && [item.open, item.high, item.low, item.close].every(value => Number.isFinite(value) && value > 0));
}

function volumeProfile(candles: Candle[], binCount = 28) {
  if (!candles.length) return { buckets: [] as VolumeBucket[], poc: -1, max: 0 };
  const low = Math.min(...candles.map(candle => candle.low));
  const high = Math.max(...candles.map(candle => candle.high));
  const size = (high - low) / binCount || Math.max(high * .001, .00000001);
  const buckets = Array.from({ length: binCount }, (_, index) => ({ low: low + index * size, high: low + (index + 1) * size, up: 0, down: 0, total: 0 }));
  for (const candle of candles) {
    const start = Math.max(0, Math.min(binCount - 1, Math.floor((candle.low - low) / size)));
    const end = Math.max(0, Math.min(binCount - 1, Math.floor((candle.high - low) / size)));
    const volume = Math.max(0, candle.volume || 0) / Math.max(1, end - start + 1);
    for (let index = start; index <= end; index += 1) { if (candle.close >= candle.open) buckets[index].up += volume; else buckets[index].down += volume; buckets[index].total += volume; }
  }
  const max = Math.max(...buckets.map(bucket => bucket.total), 0);
  const poc = buckets.reduce((best, bucket, index) => bucket.total > (buckets[best]?.total ?? -1) ? index : best, 0);
  return { buckets, poc, max };
}

function compact(value?: number) {
  return value === undefined || !Number.isFinite(value) ? "Not reported" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(value);
}

function pricePrecision(price: number) {
  if (price < 0.0001) return { precision: 8, minMove: 0.00000001 };
  if (price < 0.01) return { precision: 6, minMove: 0.000001 };
  if (price < 1) return { precision: 4, minMove: 0.0001 };
  return { precision: 2, minMove: 0.01 };
}

function formatPrice(value: number, precision: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: precision });
}

function currentPrice(value: number) {
  return formatPrice(value, pricePrecision(value).precision);
}

export default function PriceChart({ address, token, expandActivity = false, exitOrders = noExitOrders }: { address: string; token: MarketToken; expandActivity?: boolean; exitOrders?: ExitOrder[] }) {
  const { theme } = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const livePriceLineRef = useRef<IPriceLine | null>(null);
  const updateProfilePositionsRef = useRef<(() => void) | null>(null);
  const drawingStart = useRef<{ x: number; y: number } | null>(null);
  const coordinatePrice = useRef<((y: number) => number | null) | null>(null);
  const coordinateY = useRef<((price: number) => number | null) | null>(null);
  const candlePrices = useRef<number[]>([]);
  const [range, setRange] = useState<Range>("24h");
  const [chartType, setChartType] = useState<ChartType>("area");
  const [drawingTool, setDrawingTool] = useState<DrawingTool>("pointer");
  const [drawingsByToken, setDrawingsByToken] = useState<Record<string, ChartDrawing[]>>({});
  const [pendingDrawing, setPendingDrawing] = useState<ChartDrawing | null>(null);
  const [noteDraft, setNoteDraft] = useState<{ x: number; y: number } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [magnetEnabled, setMagnetEnabled] = useState(false);
  const [state, setState] = useState<ChartState>("loading");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showBaseline, setShowBaseline] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [logScale, setLogScale] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [insightOpen, setInsightOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [period, setPeriod] = useState<Period>("24h");
  const [periodPerformance, setPeriodPerformance] = useState<number | null>(null);
  const [showVolumeProfile, setShowVolumeProfile] = useState(false);
  const [profile, setProfile] = useState<{ buckets: VolumeBucket[]; poc: number; max: number }>({ buckets: [], poc: -1, max: 0 });
  const [profilePositions, setProfilePositions] = useState<({ top: number; height: number } | null)[]>([]);
  useEffect(() => {
    if (expandActivity) setInsightOpen(true);
  }, [expandActivity]);

  useEffect(() => {
    if (showVolumeProfile) updateProfilePositionsRef.current?.();
  }, [showVolumeProfile]);

  useEffect(() => {
    if (!host.current) return;
    const element = host.current;
    const styles = getComputedStyle(element);
    const themeColor = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
    const monoFont = themeColor("--font-mono", "monospace");
    const background = themeColor("--background", "#131722");
    const border = themeColor("--border", "#2A2E39");
    const muted = themeColor("--muted", "#787B86");
    const mutedStrong = themeColor("--muted-strong", "#9598A1");
    const positive = themeColor("--positive", "#089981");
    const negative = themeColor("--negative", "#F23645");
    const grid = themeColor("--chart-grid", "rgba(240, 243, 250, .06)");
    const { precision, minMove } = pricePrecision(token.price);
    const chart = createChart(element, {
      width: element.clientWidth,
      height: element.clientHeight || 338,
      layout: { background: { type: ColorType.Solid, color: background }, textColor: muted, fontFamily: monoFont, fontSize: element.clientWidth < 520 ? 9 : 10 },
      localization: { priceFormatter: (price: number) => formatPrice(price, precision) },
      grid: { vertLines: { color: showGrid ? grid : "transparent" }, horzLines: { color: showGrid ? grid : "transparent" } },
      rightPriceScale: {
        borderColor: border,
        mode: logScale ? 1 : 0,
        autoScale: true,
        alignLabels: true,
        entireTextOnly: true,
        minimumWidth: element.clientWidth < 520 ? (precision >= 6 ? 68 : 58) : (precision >= 6 ? 96 : 82),
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      timeScale: { borderColor: border, timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: muted, labelBackgroundColor: themeColor("--surface-hover", "#2A2E39") },
        horzLine: { color: mutedStrong, labelBackgroundColor: themeColor("--surface-hover", "#2A2E39") },
      },
    });
    const candleSeries = chartType === "candles" || chartType === "hollow-candles" ? chart.addSeries(CandlestickSeries, { upColor: chartType === "hollow-candles" ? background : positive, downColor: negative, borderVisible: true, borderUpColor: positive, borderDownColor: negative, wickUpColor: positive, wickDownColor: negative }) : null;
    const priceSeries = chartType === "area" ? (showBaseline ? chart.addSeries(BaselineSeries, { baseValue: { type: "price", price: token.price || 1 }, topLineColor: positive, topFillColor1: "rgba(8,153,129,.28)", topFillColor2: "rgba(8,153,129,.02)", bottomLineColor: negative, bottomFillColor1: "rgba(242,54,69,.02)", bottomFillColor2: "rgba(242,54,69,.25)", lineWidth: 2, priceLineVisible: false }) : chart.addSeries(AreaSeries, { lineColor: token.change >= 0 ? positive : negative, topColor: token.change >= 0 ? "rgba(8,153,129,.25)" : "rgba(242,54,69,.25)", bottomColor: "rgba(19,23,34,0)", lineWidth: 2, priceLineVisible: false })) : null;
    const lineSeries = chartType === "line" ? chart.addSeries(LineSeries, { color: token.change >= 0 ? positive : negative, lineWidth: 2, priceLineVisible: false }) : null;
    candleSeries?.applyOptions({ priceFormat: { type: "price", precision, minMove } });
    priceSeries?.applyOptions({ priceFormat: { type: "price", precision, minMove } });
    lineSeries?.applyOptions({ priceFormat: { type: "price", precision, minMove } });
    const activeSeries = candleSeries ?? priceSeries ?? lineSeries;
    coordinatePrice.current = activeSeries ? (y: number) => {
      const price = activeSeries.coordinateToPrice(y);
      return typeof price === "number" && Number.isFinite(price) ? price : null;
    } : null;
    coordinateY.current = activeSeries ? (price: number) => {
      const y = activeSeries.priceToCoordinate(price);
      return typeof y === "number" && Number.isFinite(y) ? y : null;
    } : null;
    let active = true; let hasData = false; let retryTimer: number | undefined; let abort: AbortController | undefined;
    let activeProfile = volumeProfile([]);
    let profileFrame: number | undefined;
    const updateProfilePositions = () => {
      if (!active || !activeSeries) return;
      if (profileFrame !== undefined) window.cancelAnimationFrame(profileFrame);
      profileFrame = window.requestAnimationFrame(() => {
        profileFrame = undefined;
        setProfilePositions(activeProfile.buckets.map(bucket => {
          const low = activeSeries.priceToCoordinate(bucket.low);
          const high = activeSeries.priceToCoordinate(bucket.high);
          if (low === null || high === null) return null;
          return { top: Math.min(low, high), height: Math.max(1, Math.abs(high - low)) };
        }));
      });
    };
    updateProfilePositionsRef.current = updateProfilePositions;
    const timeScale = chart.timeScale();
    timeScale.subscribeVisibleLogicalRangeChange(updateProfilePositions);
    timeScale.subscribeSizeChange(updateProfilePositions);
    element.addEventListener("wheel", updateProfilePositions);
    element.addEventListener("pointerup", updateProfilePositions);
    element.addEventListener("touchend", updateProfilePositions);
    const load = async () => {
      abort?.abort(); abort = new AbortController(); if (!hasData) setState("loading");
      try {
        const response = await fetch(`/api/market/chart/${encodeURIComponent(address)}?range=${range}`, { cache: "no-store", signal: abort.signal });
        if (!response.ok) throw new Error("Chart request failed");
        const payload = await response.json() as { data?: { items?: OhlcvItem[] } }; const candles = readCandles(payload.data?.items ?? []);
        if (!candles.length) throw new Error("No chart data"); if (!active) return;
        candlePrices.current = Array.from(new Set(candles.flatMap(candle => [candle.open, candle.high, candle.low, candle.close])));
        activeProfile = volumeProfile(candles);
        setProfile(activeProfile);
        candleSeries?.setData(candles);
        if (priceSeries) { const baseline = candles[0]?.close ?? token.price; if (showBaseline && "applyOptions" in priceSeries) priceSeries.applyOptions({ baseValue: { type: "price", price: baseline } }); priceSeries.setData(candles.map(item => ({ time: item.time, value: item.close }))); }
        lineSeries?.setData(candles.map(item => ({ time: item.time, value: item.close })));
        updateProfilePositions();
        // OHLCV points are historical candle closes (15 minutes on the default
        // view), while the headline is the current token quote. Put that same
        // current quote on the chart so the two displays never imply different
        // live prices, without fabricating a candle that has not closed yet.
        if (activeSeries) {
          if (livePriceLineRef.current) livePriceLineRef.current.applyOptions({ price: token.price });
          else livePriceLineRef.current = activeSeries.createPriceLine({ price: token.price, color: themeColor("--accent", "#14f195"), lineWidth: 1, title: "LIVE" });
        }
        exitOrders.forEach(order => {
          if (!activeSeries) return;
          if (!order.stopLoss.triggered) activeSeries.createPriceLine({ price: order.stopLoss.price, color: negative, lineWidth: 2, lineStyle: 2, title: "SL" });
          order.targets.filter(target => !target.triggered).forEach(target => activeSeries.createPriceLine({ price: target.price, color: positive, lineWidth: 2, lineStyle: 2, title: target.id.toUpperCase() }));
        });
        const now = Date.now();
        const periodStart = period === "24h" ? now - 86_400_000 : period === "7d" ? now - 7 * 86_400_000 : period === "30d" ? now - 30 * 86_400_000 : new Date(new Date().getFullYear(), 0, 1).getTime();
        const periodOpen = candles.find(item => Number(item.time) * 1_000 >= periodStart)?.close;
        setPeriodPerformance(periodOpen ? ((candles[candles.length - 1].close - periodOpen) / periodOpen) * 100 : null);
        if (!hasData) chart.timeScale().fitContent(); hasData = true; setState("live"); setUpdatedAt(new Date());
      } catch (error) { if (!active || (error instanceof DOMException && error.name === "AbortError")) return; setState(hasData ? "reconnecting" : "unavailable"); }
      finally { if (active) retryTimer = window.setTimeout(() => void load(), hasData ? 5_000 : 20_000); }
    };
    void load();
    const observer = new ResizeObserver(entries => { const width = entries[0]?.contentRect.width; const height = entries[0]?.contentRect.height; if (width && height) { chart.applyOptions({ width, height }); updateProfilePositions(); } }); observer.observe(element);
    return () => { active = false; abort?.abort(); if (retryTimer) window.clearTimeout(retryTimer); if (profileFrame !== undefined) window.cancelAnimationFrame(profileFrame); if (updateProfilePositionsRef.current === updateProfilePositions) updateProfilePositionsRef.current = null; coordinatePrice.current = null; coordinateY.current = null; candlePrices.current = []; observer.disconnect(); timeScale.unsubscribeVisibleLogicalRangeChange(updateProfilePositions); timeScale.unsubscribeSizeChange(updateProfilePositions); element.removeEventListener("wheel", updateProfilePositions); element.removeEventListener("pointerup", updateProfilePositions); element.removeEventListener("touchend", updateProfilePositions); if (livePriceLineRef.current && activeSeries) activeSeries.removePriceLine(livePriceLineRef.current); livePriceLineRef.current = null; chart.remove(); };
  }, [address, chartType, range, showBaseline, showGrid, logScale, theme, token.change, token.price, period, exitOrders]);

  const up = token.change >= 0;
  const label = state === "live" ? `Live market refresh · ${updatedAt?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) ?? "syncing"}` : state === "unavailable" ? "Historical data is unavailable for this timeframe" : "Reconnecting to live chart data";
  const settingRows: [string, boolean, Dispatch<SetStateAction<boolean>>][] = [["Baseline", showBaseline, setShowBaseline], ["Gridlines", showGrid, setShowGrid], ["Log scale", logScale, setLogScale]];
  const profileRows = profile.buckets.slice().reverse().map((bucket, reversedIndex) => {
    const index = profile.buckets.length - reversedIndex - 1;
    const position = profilePositions[index];
    if (!position) return null;
    const totalWidth = profile.max ? (bucket.total / profile.max) * 100 : 0;
    const upWidth = bucket.total ? (bucket.up / bucket.total) * totalWidth : 0;
    const downWidth = totalWidth - upWidth;
    const poc = profile.poc === index;
    return <div className={"volume-profile-row " + (poc ? "poc" : "")} key={index} style={{ top: position.top, height: position.height }} title={`${bucket.low.toPrecision(5)}–${bucket.high.toPrecision(5)} · ${bucket.total.toLocaleString(undefined, { maximumFractionDigits: 0 })} volume${poc ? " · Point of Control" : ""}`}><div className="volume-profile-bars" style={{ width: `${totalWidth}%` }}><i className="volume-down" style={{ width: `${downWidth}%` }} /><i className="volume-up" style={{ width: `${upWidth}%` }} /></div>{poc && <b>POC ${bucket.low.toPrecision(4)}</b>}</div>;
  });
  const currentDrawings = drawingsByToken[address] ?? [];
  const chartTypeLabel = chartType === "hollow-candles" ? "Hollow candles" : chartType === "candles" ? "Candles" : chartType === "line" ? "Line" : "Area";
  const drawingPoint = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const rawY = event.clientY - bounds.top;
    let y = rawY;
    if (magnetEnabled) {
      let closestY: number | null = null;
      let closestDistance = 18;
      for (const price of candlePrices.current) {
        const coordinate = coordinateY.current?.(price);
        if (coordinate === null || coordinate === undefined) continue;
        const distance = Math.abs(coordinate - rawY);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestY = coordinate;
        }
      }
      if (closestY !== null) y = closestY;
    }
    return { x, y: Math.max(0, Math.min(1, y / bounds.height)) };
  };
  const startDrawing = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (drawingTool === "pointer") return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = drawingPoint(event);
    if (drawingTool === "text") {
      setNoteDraft(point);
      setNoteText("");
      return;
    }
    drawingStart.current = point;
    setPendingDrawing({ id: "preview", tool: drawingTool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, price1: coordinatePrice.current?.(point.y * event.currentTarget.clientHeight) ?? null, price2: null });
  };
  const updateDrawing = (event: ReactPointerEvent<SVGSVGElement>) => {
    const start = drawingStart.current;
    if (!start) return;
    const point = drawingPoint(event);
    const endY = drawingTool === "horizontal" ? start.y : point.y;
    setPendingDrawing({ id: "preview", tool: drawingTool as Exclude<DrawingTool, "pointer">, x1: start.x, y1: start.y, x2: point.x, y2: endY, price1: coordinatePrice.current?.(start.y * event.currentTarget.clientHeight) ?? null, price2: coordinatePrice.current?.(endY * event.currentTarget.clientHeight) ?? null });
  };
  const finishDrawing = (event: ReactPointerEvent<SVGSVGElement>) => {
    const start = drawingStart.current;
    if (!start) return;
    const point = drawingPoint(event);
    const endY = drawingTool === "horizontal" ? start.y : point.y;
    const drawing: ChartDrawing = { id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, tool: drawingTool as Exclude<DrawingTool, "pointer">, x1: start.x, y1: start.y, x2: point.x, y2: endY, price1: coordinatePrice.current?.(start.y * event.currentTarget.clientHeight) ?? null, price2: coordinatePrice.current?.(endY * event.currentTarget.clientHeight) ?? null };
    setDrawingsByToken(previous => ({ ...previous, [address]: [...(previous[address] ?? []), drawing] }));
    drawingStart.current = null;
    setPendingDrawing(null);
  };
  const addNote = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!noteDraft || !noteText.trim()) return;
    const note: ChartDrawing = { id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, tool: "text", x1: noteDraft.x, y1: noteDraft.y, x2: noteDraft.x, y2: noteDraft.y, price1: coordinatePrice.current?.(noteDraft.y * (host.current?.clientHeight ?? 1)) ?? null, price2: null, note: noteText.trim() };
    setDrawingsByToken(previous => ({ ...previous, [address]: [...(previous[address] ?? []), note] }));
    setNoteDraft(null);
    setDrawingTool("pointer");
  };
  const renderDrawing = (drawing: ChartDrawing) => {
    const x1 = drawing.x1 * 100;
    const y1 = drawing.y1 * 100;
    const x2 = drawing.tool === "horizontal" ? 100 : drawing.x2 * 100;
    const y2 = drawing.tool === "horizontal" ? y1 : drawing.y2 * 100;
    if (drawing.tool === "text") return <g key={drawing.id}><rect x={`${x1}%`} y={`${y1}%`} width="78" height="22" rx="3" fill="rgba(13,20,16,.92)" stroke="rgba(40,188,166,.8)" /><text x={`${x1 + 1}%`} y={`${y1 + 4}%`} fill="#d8fff1" fontSize="11">{drawing.note}</text></g>;
    const delta = drawing.price1 !== null && drawing.price2 !== null ? drawing.price2 - drawing.price1 : null;
    const percent = delta !== null && drawing.price1 ? delta / drawing.price1 * 100 : null;
    const label = drawing.tool === "measure" && delta !== null ? `${delta >= 0 ? "+" : ""}${formatPrice(delta, pricePrecision(Math.abs(delta)).precision)} (${percent === null ? "—" : `${percent >= 0 ? "+" : ""}${percent.toFixed(2)}%`})` : "";
    return <g key={drawing.id}><line x1={`${x1}%`} y1={`${y1}%`} x2={`${x2}%`} y2={`${y2}%`} stroke={drawing.tool === "horizontal" ? "#e4bd6d" : "#c2a9ff"} strokeWidth="1.5" strokeDasharray={drawing.tool === "measure" ? "4 3" : undefined} />{drawing.tool === "measure" && <text x={`${(x1 + x2) / 2}%`} y={`${(y1 + y2) / 2}%`} fill="#efe9ff" fontSize="10">{label}</text>}</g>;
  };

  return <section className="chart-panel terminal-chart-panel">
    <button className="insight-strip" type="button" onClick={() => setInsightOpen(value => !value)} aria-expanded={insightOpen} aria-controls="token-news-details"><span><b className="insight-badge">TOKEN NEWS</b> Latest headlines and what&apos;s driving {token.symbol}</span><i>{insightOpen ? "−" : "+"}</i></button>
    {insightOpen && <div className="insight-detail" id="token-news-details"><TokenCommunityNews token={token} /></div>}
    <div className="chart-heading"><div><strong>Price action</strong><span>USD · {range} view · {chartTypeLabel}</span></div><div className="chart-controls"><div className="chart-ranges" role="tablist" aria-label="Chart timeframe">{ranges.map(item => <button key={item} role="tab" aria-selected={range === item} className={range === item ? "selected" : ""} onClick={() => setRange(item)}>{item}</button>)}</div><div className="chart-settings"><button type="button" aria-label="Chart settings" onClick={() => setSettingsOpen(value => !value)}><Settings2 size={14} /></button>{settingsOpen && <div className="chart-settings-menu">{settingRows.map(([label, checked, setChecked]) => <label key={label}><span>{label}</span><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} /></label>)}</div>}</div></div></div>
    <div className={"chart-wrap " + (fullscreen ? "chart-fullscreen" : "")}>
      <aside className="chart-tool-rail" aria-label="Chart tools">
        <div className="chart-tool-group" role="group" aria-label="Chart style">
          {([
            ["candles", "Candles", ChartCandlestick],
            ["hollow-candles", "Hollow Candles", ChartCandlestick],
            ["line", "Line", ChartLine],
            ["area", "Area", ChartArea],
          ] as const).map(([type, title, Icon]) => <button type="button" key={type} title={title} aria-label={title} aria-pressed={chartType === type} className={chartType === type ? "selected" : ""} onClick={() => setChartType(type)}><Icon size={15} /></button>)}
        </div>
        <div className="chart-tool-divider" />
        <div className="chart-tool-group" role="group" aria-label="Drawing tools">
          <button type="button" title="Crosshair / Pointer" aria-label="Crosshair / Pointer" aria-pressed={drawingTool === "pointer"} className={drawingTool === "pointer" ? "selected" : ""} onClick={() => setDrawingTool("pointer")}><MousePointer2 size={15} /><Crosshair size={10} /></button>
          <button type="button" title="Trend Line" aria-label="Trend Line" aria-pressed={drawingTool === "trend"} className={drawingTool === "trend" ? "selected" : ""} onClick={() => setDrawingTool("trend")}><TrendingUp size={15} /></button>
          <button type="button" title="Horizontal Ray / S&amp;R Line" aria-label="Horizontal Ray / Support and resistance line" aria-pressed={drawingTool === "horizontal"} className={drawingTool === "horizontal" ? "selected" : ""} onClick={() => setDrawingTool("horizontal")}><Minus size={15} /></button>
          <button type="button" title="Price Range Measure (% and delta)" aria-label="Price Range Measure" aria-pressed={drawingTool === "measure"} className={drawingTool === "measure" ? "selected" : ""} onClick={() => setDrawingTool("measure")}><Ruler size={15} /></button>
          <button type="button" title="Text Note" aria-label="Text Note" aria-pressed={drawingTool === "text"} className={drawingTool === "text" ? "selected" : ""} onClick={() => setDrawingTool("text")}><Type size={15} /></button>
        </div>
        <div className="chart-tool-spacer" />
        <div className="chart-tool-group" role="group" aria-label="Chart utilities">
          <button type="button" title={magnetEnabled ? "Disable Magnet / Snap" : "Enable Magnet / Snap"} aria-label="Toggle Magnet / Snap" aria-pressed={magnetEnabled} className={magnetEnabled ? "selected" : ""} onClick={() => setMagnetEnabled(value => !value)}><Magnet size={15} /></button>
          <button type="button" title="Toggle Volume Profile" aria-label="Toggle Volume Profile" aria-pressed={showVolumeProfile} className={showVolumeProfile ? "selected" : ""} onClick={() => setShowVolumeProfile(value => !value)}><BarChart3 size={15} /></button>
          <button type="button" title="Clear All Drawings" aria-label="Clear All Drawings" disabled={!currentDrawings.length} onClick={() => setDrawingsByToken(previous => ({ ...previous, [address]: [] }))}><Trash2 size={15} /></button>
        </div>
      </aside>
      <div className="chart-plot-container">
        <button className="chart-expand" type="button" aria-label={fullscreen ? "Exit expanded chart" : "Expand chart"} onClick={() => setFullscreen(value => !value)}><Expand size={14} /><span>{fullscreen ? "Exit" : "Expand"}</span></button>
        <div ref={host} className="chart-canvas" />
        <div className="chart-watermark" aria-hidden="true">SolGain</div>
        <svg className="chart-drawing-overlay" aria-label="Interactive chart drawings" style={{ pointerEvents: drawingTool === "pointer" ? "none" : "auto", cursor: drawingTool === "pointer" ? "crosshair" : "crosshair" }} onPointerDown={startDrawing} onPointerMove={updateDrawing} onPointerUp={finishDrawing}>
          <g>{currentDrawings.map(renderDrawing)}{pendingDrawing && renderDrawing(pendingDrawing)}</g>
        </svg>
        {noteDraft && <form className="chart-note-editor" style={{ left: `${noteDraft.x * 100}%`, top: `${noteDraft.y * 100}%` }} onSubmit={addNote}><input autoFocus aria-label="Chart note" value={noteText} onChange={event => setNoteText(event.target.value)} placeholder="Add note" /><button type="submit">Add</button><button type="button" aria-label="Discard note" onClick={() => setNoteDraft(null)}>×</button></form>}
        {showVolumeProfile && profile.max > 0 && <div className="volume-profile" aria-label="28-bin volume profile with Point of Control"><span className="volume-profile-title">VPVR</span>{profileRows}</div>}
        {state === "loading" && <div className="chart-loader" aria-label="Loading chart"><i /><i /><i /></div>}
        {state === "unavailable" && <div className="chart-unavailable"><strong>No historical candles yet</strong><span>New or thinly traded tokens may not have {range} history. Try a shorter timeframe.</span><button onClick={() => setRange("24h")}>Show 24h</button></div>}
      </div>
    </div>
    <div className="chart-foot"><span><i className={state === "live" ? "" : "reconnecting"} /> {state === "live" ? "LIVE QUOTE" : state === "unavailable" ? "HISTORY LIMITED" : "RECONNECTING"}</span><span>{state === "live" ? `Live $${currentPrice(token.price)} · ${label}` : label}</span></div>
    <div className="statistics-strip"><div className="statistics-heading"><strong>Statistics</strong><button type="button" onClick={() => setMetricsOpen(value => !value)}>{metricsOpen ? "Hide full metrics" : "Full metrics"}</button></div><div className="statistics-grid"><article><span>Market Cap</span><strong>{compact(token.marketCap)}</strong><small className={token.unstableMarketCap ? "market-cap-unstable" : up ? "positive" : "negative"}>{token.unstableMarketCap ? "⚠️ Unstable Data" : `${up ? "+" : ""}${token.change.toFixed(2)}% 24h`}</small></article><article><span>24h Volume</span><strong>{compact(token.volume24h)}</strong><small>{token.liquidity ? `${compact(token.liquidity)} liquidity` : "Liquidity not reported"}</small></article><article><span>FDV</span><strong>{compact(token.fdv)}</strong><small>{token.fdv === undefined ? "Not reported" : "Provider reported"}</small></article><article className="performance-card"><span>Performance <select value={period} onChange={event => { const next = event.target.value as Period; setPeriod(next); setRange(next === "24h" ? "24h" : next === "7d" ? "7d" : next === "30d" ? "30d" : "All"); }} aria-label="Performance period">{periods.map(item => <option key={item}>{item}</option>)}</select></span><strong className={periodPerformance === null ? "" : periodPerformance >= 0 ? "positive" : "negative"}>{periodPerformance === null ? "—" : `${periodPerformance >= 0 ? "+" : ""}${periodPerformance.toFixed(2)}%`}</strong><small>{periodPerformance === null ? "History unavailable" : "From chart history"}</small></article></div>{metricsOpen && <div className="full-token-metrics"><span>Circulating supply <b>{token.circulatingSupply?.toLocaleString() ?? "Not reported"}</b></span><span>Total supply <b>{token.totalSupply?.toLocaleString() ?? "Not reported"}</b></span><span>Liquidity <b>{compact(token.liquidity)}</b></span><span>Holders <b>{token.holders?.toLocaleString() ?? "Not reported"}</b></span></div>}</div>
  </section>;
}
