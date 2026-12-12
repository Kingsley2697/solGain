"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Bell, Check, Copy, ExternalLink, Search, ShieldAlert, Wallet } from "lucide-react";
import { useSolanaWallet } from "@/components/wallet-provider";
import type { MarketToken } from "@/lib/market";
import { fetchBirdeyeToken, readCachedBirdeyeToken } from "@/lib/birdeye";
import { executeJupiterSwap, getJupiterQuote, getJupiterSwapOrder, getSwapErrorDiagnostics, simulateJupiterSwap, SOL_MINT, type JupiterQuote, type SwapSimulation } from "@/lib/jupiter";
import { TriggerStrategy } from "@/components/trigger-strategy";
import { TokenAlerts } from "@/components/token-alerts";
import { WatchlistButton } from "@/components/watchlist-button";
import { MobileDock } from "@/components/mobile-dock";
import { ThemeToggle } from "@/components/theme-toggle";
import { setActiveToken } from "@/lib/active-token";
import { isNativeSolAddress } from "@/lib/token-identity";
import { getTokenVerificationState } from "@/lib/token-verification";
import { classifyTokenRisk } from "@/lib/token-risk";
import { explainTokenRisk, fetchWalletIntelligence, type WalletIntelligenceData } from "@/lib/wallet-intelligence";
import { getEstimatedPriceImpactPercent, getPriceImpactPercent } from "@/lib/jupiter-quote";
import { cancelJupiterLimitOrder, createJupiterLimitOrder, getJupiterLimitOrders } from "@/lib/jupiter-limit-orders";
import PriceChart from "./PriceChart";
import { TokenSearchModal } from "./TokenSearchModal";
import { PoolAudit } from "@/components/pool-audit";
import { ShareAppButton } from "@/components/share-app-button";
import { WalletIntelligence } from "@/components/wallet-intelligence";
import { addExitOrder, exitOrdersChangedEvent, hasActiveExitLevels, readExitOrders, removeExitOrder, updateExitOrder, type ExitOrder, type ExitTarget, type ExitTargetId } from "@/lib/exit-orders";

type TradeSide = "Buy" | "Sell";
type ExecutionMode = "swap" | "limit";
type TradingMode = "instant" | "strategy";
type SimulationStatus = "checking" | "ready" | "unavailable" | "failed";
const detailTabs = ["Overview", "Markets", "Activity", "Wallets", "Info"] as const;
type DetailTab = (typeof detailTabs)[number];
type TokenRisk = {
  assetKind?: "native" | "spl-token";
  scanStatus?: "native" | "complete" | "mint-only" | "report-only";
  score: number | null;
  liquidityLocked?: boolean;
  liquidityLockedPct?: number;
  mintAuthorityDisabled?: boolean;
  freezeAuthorityDisabled?: boolean;
  topHolderPct?: number;
  topTenPct?: number;
  decimals?: number;
  holders: { address: string; amount: number; percentage: number }[];
  diagnostics?: { authority?: { code: string; message: string }; liquidity?: { code: string; message: string } };
  risks?: { name?: string; level?: string; description?: string }[];
};
const short = (value: string) => value.slice(0, 5) + "…" + value.slice(-5);
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }).format(value);
const quoteTtlMs = 30_000;
const riskCacheKey = (address: string) => `solgain:token-risk:${address}`;

function readLocalRisk(address: string): TokenRisk | null {
  try {
    const risk: unknown = JSON.parse(window.localStorage.getItem(riskCacheKey(address)) ?? "null");
    return risk && typeof risk === "object" && "score" in risk && "holders" in risk ? risk as TokenRisk : null;
  } catch { return null; }
}

function writeLocalRisk(address: string, risk: TokenRisk) {
  try { window.localStorage.setItem(riskCacheKey(address), JSON.stringify(risk)); }
  catch { /* Risk data remains available for this session even if storage is unavailable. */ }
}

function simulationFailureStatus(simulation: SwapSimulation): SimulationStatus {
  const code = simulation.diagnostics?.code;
  return code?.startsWith("rpc_") || code === "provider_unavailable" || code === "provider_rate_limited" ? "unavailable" : "failed";
}

function authorityStatus(disabled: boolean | undefined, risk: TokenRisk | null) {
  if (disabled !== undefined) return disabled ? "Disabled" : "Enabled";
  return risk?.diagnostics?.authority ? "Unavailable (RPC)" : "Unknown";
}

function liquidityStatus(risk: TokenRisk | null) {
  if (risk?.liquidityLocked !== undefined && risk.liquidityLockedPct !== undefined) return `${risk.liquidityLocked ? "Yes" : "No"} · ${risk.liquidityLockedPct.toFixed(1)}%`;
  return risk?.diagnostics?.liquidity ? "Unavailable (RugCheck)" : "Unknown";
}

function formatTokenAmount(amount: string, decimals: number) {
  const raw = amount.replace(/^0+/, "") || "0";
  if (!decimals) return raw;
  const padded = raw.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, "").slice(0, 9);
  return fraction ? `${whole}.${fraction}` : whole;
}

function rawTokenAmount(value: string, decimals: number) {
  const match = /^(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(value.trim());
  if (!match) return null;
  const whole = match[1] || "0";
  const fraction = match[2] ?? match[3] ?? "";
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  const fractionalUnits = fraction.slice(0, decimals).padEnd(decimals, "0");
  const amount = BigInt(whole) * (BigInt(10) ** BigInt(decimals)) + BigInt(fractionalUnits || "0");
  return amount > BigInt(0) ? amount.toString() : null;
}

function roundedRawAmount(value: number, decimals: number) {
  if (!Number.isFinite(value) || value <= 0) return null;
  return rawTokenAmount(value.toFixed(decimals), decimals);
}

function orderRows(payload: Record<string, unknown>) {
  const rows = Array.isArray(payload.orders) ? payload.orders : Array.isArray(payload.data) ? payload.data : [];
  return rows.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
}

function minimumAmount(amount: string, slippageBps: number) {
  return ((BigInt(amount) * BigInt(10_000 - slippageBps)) / BigInt(10_000)).toString();
}

function relativeAge(timestamp: number) {
  const hours = Math.max(0, Math.floor((Date.now() - timestamp) / 3_600_000));
  return hours < 24 ? `${hours || 1}h ago` : `${Math.floor(hours / 24)}d ago`;
}

type TargetDraft = { id: ExitTargetId; price: string; allocation: string };
const defaultTargets = (price: number): TargetDraft[] => [
  { id: "tp1", price: String(price * 1.25), allocation: "40" },
  { id: "tp2", price: String(price * 1.6), allocation: "35" },
  { id: "tp3", price: String(price * 2.2), allocation: "25" },
];

function TradePanel({ token, risk, riskUnavailable, solUsd, poolTvl, onPoolTvlChange, verificationAcknowledgementRequired, verificationAcknowledged, onExitOrdersChange }: { token: MarketToken; risk: TokenRisk | null; riskUnavailable: boolean; solUsd: number | null; poolTvl: number | null; onPoolTvlChange: (value: number | null) => void; verificationAcknowledgementRequired: boolean; verificationAcknowledged: boolean; onExitOrdersChange: (orders: ExitOrder[]) => void }) {
  const { publicKey, signTransaction, connect } = useSolanaWallet();
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("swap");
  const [limitAmount, setLimitAmount] = useState("");
  const [limitPrice, setLimitPrice] = useState(String(token.price));
  const [limitExpiry, setLimitExpiry] = useState<"never" | "1h" | "24h" | "7d">("never");
  const [limitOrders, setLimitOrders] = useState<Record<string, unknown>[]>([]);
  const [limitOrdersError, setLimitOrdersError] = useState("");
  const [limitOrdersBusy, setLimitOrdersBusy] = useState(false);
  const [side, setSide] = useState<TradeSide>("Buy");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(100);
  const [quote, setQuote] = useState<JupiterQuote | null>(null);
  const [swapOrder, setSwapOrder] = useState<JupiterQuote | null>(null);
  const [simulation, setSimulation] = useState<SwapSimulation | null>(null);
  const [simulationStatus, setSimulationStatus] = useState<SimulationStatus | null>(null);
  const [acknowledged, setAcknowledledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [message, setMessage] = useState("");
  const [signature, setSignature] = useState("");
  const [quotedAt, setQuotedAt] = useState<number | null>(null);
  const [quoteAge, setQuoteAge] = useState(0);
  const [exitOrders, setExitOrders] = useState<ExitOrder[]>([]);
  const [targetsOpen, setTargetsOpen] = useState(false);
  const [positionAmount, setPositionAmount] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [targetDrafts, setTargetDrafts] = useState<TargetDraft[]>([]);
  const [exitAlert, setExitAlert] = useState("");
  const targetsInitializedFor = useRef("");
  const quoteRequestId = useRef(0);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("side") === "sell") setSide("Sell");
  }, []);
  useEffect(() => {
    if (!token.price || targetsInitializedFor.current === token.address) return;
    const entry = token.price;
    setStopPrice(String(entry * .85));
    setTargetDrafts(defaultTargets(entry));
    setPositionAmount("");
    targetsInitializedFor.current = token.address;
  }, [token.address, token.price]);
  useEffect(() => {
    const sync = () => {
      const orders = publicKey ? readExitOrders(publicKey, token.address) : [];
      setExitOrders(orders);
      onExitOrdersChange(orders);
    };
    sync();
    window.addEventListener(exitOrdersChangedEvent, sync);
    window.addEventListener("storage", sync);
    return () => { window.removeEventListener(exitOrdersChangedEvent, sync); window.removeEventListener("storage", sync); };
  }, [onExitOrdersChange, publicKey, token.address]);
  useEffect(() => {
    if (!publicKey) {
      setLimitOrders([]);
      setLimitOrdersError("");
      return;
    }
    let active = true;
    const refreshOrders = async () => {
      try {
        const payload = await getJupiterLimitOrders(publicKey);
        if (active) {
          setLimitOrders(orderRows(payload));
          setLimitOrdersError("");
        }
      } catch (error) {
        if (active) setLimitOrdersError(error instanceof Error ? error.message : "Could not load active limit orders.");
      }
    };
    void refreshOrders();
    const timer = window.setInterval(() => void refreshOrders(), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [publicKey]);
  const clear = () => { setQuote(null); setSwapOrder(null); setSimulation(null); setAcknowledledged(false); setSignature(""); setQuotedAt(null); };
  const tokenDecimals = token.address === SOL_MINT ? 9 : risk?.decimals;
  const verificationState = getTokenVerificationState(token, risk);
  const riskClassification = classifyTokenRisk(risk, { verifiedToken: verificationState.verified, poolTvlUsd: poolTvl });
  const inputDecimals = side === "Buy" ? 9 : tokenDecimals ?? 0;
  const outputDecimals = side === "Buy" ? tokenDecimals : 9;
  const quoteInputSnapshot = `${token.address}:${side}:${amount}:${inputDecimals}:${slippage}`;
  const previousQuoteInput = useRef(quoteInputSnapshot);
  useEffect(() => {
    if (previousQuoteInput.current === quoteInputSnapshot) return;
    previousQuoteInput.current = quoteInputSnapshot;
    quoteRequestId.current += 1;
    setQuoting(false);
  }, [quoteInputSnapshot]);
  const reviewQuote = swapOrder ?? quote;
  const outputAmount = reviewQuote && outputDecimals !== undefined ? Number(reviewQuote.outAmount) / 10 ** outputDecimals : null;
  const inputAmountExact = reviewQuote ? formatTokenAmount(reviewQuote.inAmount, inputDecimals) : null;
  const outputAmountExact = reviewQuote && outputDecimals !== undefined ? formatTokenAmount(reviewQuote.outAmount, outputDecimals) : null;
  const feeMint = reviewQuote?.feeMint ?? reviewQuote?.platformFee?.feeMint;
  const minimumOutput = reviewQuote && outputDecimals !== undefined ? formatTokenAmount(minimumAmount(reviewQuote.outAmount, slippage), outputDecimals) : null;
  const providerPriceImpact = getPriceImpactPercent(reviewQuote?.priceImpactPct);
  const quoteInputAmount = reviewQuote ? Number(reviewQuote.inAmount) / 10 ** inputDecimals : 0;
  const quoteOutputValueUsd = outputAmount !== null
    ? outputAmount * (side === "Buy" ? token.price : solUsd ?? 0)
    : 0;
  const quoteInputValueUsd = side === "Buy" ? quoteInputAmount * (solUsd ?? 0) : quoteInputAmount * token.price;
  const quoteOrderSizeUsd = Number.isFinite(quoteInputValueUsd) && quoteInputValueUsd > 0 ? quoteInputValueUsd : quoteOutputValueUsd;
  const hasValidQuoteOutput = Boolean(reviewQuote && /^\d+$/.test(reviewQuote.outAmount) && BigInt(reviewQuote.outAmount) > BigInt(0));
  const liquidityForImpact = poolTvl !== null && poolTvl > 0 ? poolTvl : token.liquidity ?? null;
  const estimatedPriceImpact = providerPriceImpact === null && hasValidQuoteOutput
    ? getEstimatedPriceImpactPercent(quoteOrderSizeUsd, liquidityForImpact)
    : null;
  const priceImpact = providerPriceImpact ?? estimatedPriceImpact;
  const priceImpactEstimated = providerPriceImpact === null && estimatedPriceImpact !== null;
  const quoteFresh = quotedAt !== null && quoteAge < quoteTtlMs;
  const requestedOrderSizeUsd = side === "Buy" ? Number(amount) * (solUsd ?? 0) : Number(amount) * token.price;
  const orderSizeUsd = Number.isFinite(quoteOrderSizeUsd) && quoteOrderSizeUsd > 0 ? quoteOrderSizeUsd : requestedOrderSizeUsd;
  const buyBlockedByVerification = side === "Buy" && verificationAcknowledgementRequired && !verificationAcknowledged;
  const tokenIsNew = token.createdAt !== undefined && token.createdAt <= Date.now() && Date.now() - token.createdAt < 7 * 24 * 60 * 60 * 1000;
  const warnings = [
    ...(riskUnavailable ? ["Risk scan is unavailable. Verify this token independently before trading."] : []),
    ...(tokenIsNew ? [`This token was created ${relativeAge(token.createdAt!)}. Newly created tokens can be especially volatile.`] : []),
    ...(riskClassification.level === "high" ? ["On-chain authority, holder concentration, or liquidity signals classify this token as high risk."] : []),
    ...(risk?.mintAuthorityDisabled === false ? ["Mint authority is active."] : []),
    ...(risk?.freezeAuthorityDisabled === false ? ["Freeze authority is active."] : []),
    ...(risk?.topHolderPct !== undefined && risk.topHolderPct >= 10 ? ["One holder controls 10% or more of supply."] : []),
    ...(risk?.topTenPct !== undefined && risk.topTenPct >= 50 ? ["The top ten holders control 50% or more of supply."] : []),
    ...(token.liquidity !== undefined && token.liquidity < 100_000 ? ["Liquidity is below $100k; price movement can be sharp."] : []),
    ...(priceImpact !== null && priceImpact >= 1 ? [`${priceImpactEstimated ? "Estimated pool" : "Route"} price impact is ${priceImpact.toFixed(2)}%.`] : []),
  ];
  const requestQuote = useCallback(async () => {
    setMessage("");
    if (side === "Buy" && verificationAcknowledgementRequired && !verificationAcknowledged) return setMessage("Acknowledge the token risk before requesting a buy quote.");
    if (side === "Sell" && token.address !== SOL_MINT && risk?.decimals === undefined) return setMessage("Token metadata is still loading.");
    const rawAmount = rawTokenAmount(amount, inputDecimals);
    if (!rawAmount) return setMessage(`Enter a positive amount with no more than ${inputDecimals} decimal places.`);
    setSwapOrder(null); setSimulation(null); setAcknowledledged(false);
    setSimulationStatus(null);
    setQuoting(true);
    const requestId = ++quoteRequestId.current;
    try {
      const fresh = await getJupiterQuote(side === "Buy" ? SOL_MINT : token.address, side === "Buy" ? token.address : SOL_MINT, rawAmount, slippage);
      if (requestId !== quoteRequestId.current) return;
      setQuote(fresh);
      setQuotedAt(Date.now());
    } catch (error) {
      if (requestId === quoteRequestId.current) setMessage(error instanceof Error ? error.message : "Could not fetch the live Jupiter quote.");
    } finally {
      if (requestId === quoteRequestId.current) setQuoting(false);
    }
  }, [amount, inputDecimals, risk?.decimals, side, slippage, token.address, verificationAcknowledgementRequired, verificationAcknowledged]);

  useEffect(() => {
    if (!amount || Number(amount) <= 0 || (side === "Sell" && token.address !== SOL_MINT && risk?.decimals === undefined)) return;
    const timer = window.setTimeout(() => void requestQuote(), 450);
    return () => window.clearTimeout(timer);
  }, [amount, requestQuote, risk?.decimals, side, slippage, token.address]);

  useEffect(() => {
    if (!quotedAt) return;
    const updateAge = () => setQuoteAge(Date.now() - quotedAt);
    updateAge();
    const timer = window.setInterval(updateAge, 1_000);
    return () => window.clearInterval(timer);
  }, [quotedAt]);

  useEffect(() => {
    if (!quote) return;
    const timer = window.setTimeout(() => void requestQuote(), 12_000);
    return () => window.clearTimeout(timer);
  }, [publicKey, quote, requestQuote]);

  useEffect(() => {
    if (!quote || !publicKey || !signTransaction) {
      setSimulation(null);
      setSimulationStatus(null);
      setSwapOrder(null);
      return;
    }
    if (side === "Buy" && token.address !== SOL_MINT && risk?.decimals === undefined) {
      setSimulation({ ok: false, error: "Token decimals are unavailable.", unitsConsumed: null, logs: [], diagnostics: { code: "metadata_unavailable", message: "Token mint decimals have not loaded. The route cannot be reviewed or signed yet." } });
      setSimulationStatus("failed");
      setSwapOrder(null);
      return;
    }

    const controller = new AbortController();
    let timeout: number | undefined;
    setSimulation(null);
    setSimulationStatus("checking");
    setSwapOrder(null);

    const debounce = window.setTimeout(() => {
      timeout = window.setTimeout(() => {
        controller.abort();
        setSimulation({ ok: false, error: "Simulation request timed out.", unitsConsumed: null, logs: [], diagnostics: { code: "rpc_timeout", message: "The simulation request exceeded the client timeout." } });
        setSimulationStatus("unavailable");
      }, 21_000);

      void (async () => {
        try {
          const order = await getJupiterSwapOrder(quote.inputMint, quote.outputMint, quote.inAmount, slippage, publicKey, controller.signal);
          // Keep the fresh route visible if simulation is slow or an RPC is
          // unavailable. It is never signable until a later simulation passes.
          setSwapOrder(order);
          setQuotedAt(Date.now());
          const result = await simulateJupiterSwap(order, controller.signal);
          if (controller.signal.aborted) return;
          setSimulation(result);
          if (result.ok) {
            setSwapOrder(order);
            setSimulationStatus("ready");
          } else {
            setSimulationStatus(simulationFailureStatus(result));
          }
        } catch (error) {
          if (controller.signal.aborted) return;
          const diagnostics = getSwapErrorDiagnostics(error);
          const message = diagnostics.message;
          const rpcUnavailable = diagnostics.code.startsWith("rpc_") || diagnostics.code === "provider_unavailable" || diagnostics.code === "provider_rate_limited";
          setSimulation({
            ok: false,
            error: message,
            unitsConsumed: null,
            logs: [],
            diagnostics,
          });
          setSimulationStatus(rpcUnavailable ? "unavailable" : "failed");
        } finally {
          if (timeout !== undefined) window.clearTimeout(timeout);
        }
      })();
    }, 1_500);

    return () => {
      window.clearTimeout(debounce);
      if (timeout !== undefined) window.clearTimeout(timeout);
      controller.abort();
    };
  }, [publicKey, quote, risk?.decimals, side, signTransaction, slippage, token.address]);

  const updateTargetDraft = (id: ExitTargetId, update: Partial<TargetDraft>) => setTargetDrafts(current => current.map(target => target.id === id ? { ...target, ...update } : target));
  const setTargetPercent = (id: ExitTargetId, value: string) => {
    const percent = Number(value);
    updateTargetDraft(id, { price: Number.isFinite(percent) ? String(token.price * (1 + percent / 100)) : "" });
  };
  const stopPercent = stopPrice && token.price ? ((Number(stopPrice) / token.price) - 1) * 100 : 0;
  const allocationTotal = targetDrafts.reduce((sum, target) => sum + (Number(target.allocation) || 0), 0);
  const riskDistance = token.price - Number(stopPrice);
  const weightedReward = targetDrafts.reduce((sum, target) => sum + Math.max(0, Number(target.price) - token.price) * (Number(target.allocation) || 0) / 100, 0);
  const riskReward = riskDistance > 0 ? weightedReward / riskDistance : null;
  const addTargets = () => {
    if (!publicKey) { setMessage("Connect a wallet before arming SL / TP targets."); return; }
    const position = Number(positionAmount);
    const stop = Number(stopPrice);
    const targets: ExitTarget[] = targetDrafts.map(target => ({ id: target.id, price: Number(target.price), allocation: Number(target.allocation) }));
    if (!Number.isFinite(position) || position <= 0) { setMessage(`Enter the ${token.symbol} position amount to protect.`); return; }
    if (!Number.isFinite(stop) || stop <= 0 || stop >= token.price) { setMessage("Set a stop-loss price below the current price."); return; }
    if (targets.some(target => !Number.isFinite(target.price) || target.price <= token.price || !Number.isFinite(target.allocation) || target.allocation <= 0) || Math.abs(allocationTotal - 100) > .0001) { setMessage("Each take-profit must be above the current price and TP allocations must total 100%."); return; }
    const order: ExitOrder = { id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, wallet: publicKey, tokenAddress: token.address, tokenSymbol: token.symbol, positionAmount: position, entryPrice: token.price, stopLoss: { price: stop }, targets, createdAt: Date.now() };
    addExitOrder(order);
    setMessage(""); setTargetsOpen(false);
    if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  };
  useEffect(() => {
    if (!publicKey || !exitOrders.length || !Number.isFinite(token.price) || token.price <= 0) return;
    for (const order of exitOrders.filter(hasActiveExitLevels)) {
      const stopTriggered = !order.stopLoss.triggered && token.price <= order.stopLoss.price;
      const targetHits = stopTriggered ? [] : order.targets.filter(target => !target.triggered && token.price >= target.price);
      if (!stopTriggered && !targetHits.length) continue;
      const amountToSell = stopTriggered ? order.positionAmount : targetHits.reduce((sum, target) => sum + order.positionAmount * target.allocation / 100, 0);
      updateExitOrder(order.id, current => stopTriggered
        ? { ...current, stopLoss: { ...current.stopLoss, triggered: true }, targets: current.targets.map(target => ({ ...target, triggered: true })) }
        : (() => { const targets = current.targets.map(target => targetHits.some(hit => hit.id === target.id) ? { ...target, triggered: true } : target); return { ...current, targets, stopLoss: targets.every(target => target.triggered) ? { ...current.stopLoss, triggered: true } : current.stopLoss }; })());
      const label = stopTriggered ? "Stop-loss" : targetHits.map(target => target.id.toUpperCase()).join(" + ");
      const notice = `${label} hit at $${token.price.toPrecision(6)}. Sell ${amountToSell.toLocaleString(undefined, { maximumFractionDigits: 9 })} ${token.symbol} when ready.`;
      setExitAlert(notice); setSide("Sell"); setAmount(String(amountToSell)); setQuote(null); setSwapOrder(null); setSimulation(null); setAcknowledledged(false); setQuotedAt(null);
      if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification(`${token.symbol} ${label} triggered`, { body: notice });
    }
  }, [exitOrders, publicKey, token.price, token.symbol]);

  const prepareSwap = async () => {
    if (side === "Buy" && verificationAcknowledgementRequired && !verificationAcknowledged) return setMessage("Acknowledge the token risk before preparing a buy.");
    if (publicKey && !signTransaction) return setMessage("The connected wallet cannot sign transactions. Choose a wallet that supports transaction signing.");
    if (publicKey) { void requestQuote(); return; }
    if (!publicKey) { try { await connect(); } catch (error) { setMessage(error instanceof Error ? error.message : "Connect a wallet to trade."); } return; }
    const rawAmount = rawTokenAmount(amount, inputDecimals);
    if (!rawAmount) return setMessage(`Enter a positive amount with no more than ${inputDecimals} decimal places.`);
    setBusy(true); setMessage("");
    try {
      const fresh = await getJupiterSwapOrder(side === "Buy" ? SOL_MINT : token.address, side === "Buy" ? token.address : SOL_MINT, rawAmount, slippage, publicKey);
      const nextSimulation = await simulateJupiterSwap(fresh);
      setQuote(fresh); setSwapOrder(fresh); setSimulation(nextSimulation); setQuotedAt(Date.now()); setAcknowledledged(false);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not prepare the Jupiter swap."); }
    finally { setBusy(false); }
  };
  const confirm = async () => {
    if (side === "Buy" && verificationAcknowledgementRequired && !verificationAcknowledged) return setMessage("Acknowledge the token risk before signing a buy.");
    if (!quoteFresh) return setMessage("The live quote expired. Wait for the refreshed quote and simulation before signing.");
    if (!publicKey) return setMessage("Connect a wallet and simulate this route before signing.");
    if (!signTransaction) return setMessage("The connected wallet cannot sign transactions. Choose a wallet that supports transaction signing.");
    if (!swapOrder || !simulation?.ok || !acknowledged) return setMessage("Review the successful simulation and acknowledge the trade risk before signing.");
    setBusy(true); setMessage(""); setSignature("");
    try { setSignature(await executeJupiterSwap(swapOrder, signTransaction)); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Swap failed. No transaction was sent if you rejected signing."); }
    finally { setBusy(false); }
  };
  const limitInputDecimals = side === "Buy" ? 9 : tokenDecimals;
  const limitOutputDecimals = side === "Buy" ? tokenDecimals : 9;
  const limitOutputAmount = Number(limitAmount) > 0 && Number(limitPrice) > 0 && solUsd
    ? side === "Buy" ? Number(limitAmount) * solUsd / Number(limitPrice) : Number(limitAmount) * Number(limitPrice) / solUsd
    : null;
  const submitLimitOrder = async () => {
    setMessage("");
    if (!publicKey) {
      try { await connect(); } catch (error) { setMessage(error instanceof Error ? error.message : "Connect a wallet to create a limit order."); }
      return;
    }
    if (!signTransaction) return setMessage("This wallet cannot sign transactions. Choose a wallet that supports transaction signing.");
    if (side === "Buy" && verificationAcknowledgementRequired && !verificationAcknowledged) return setMessage("Acknowledge the token risk before creating a buy order.");
    if (limitInputDecimals === undefined || limitOutputDecimals === undefined) return setMessage("Token metadata is still loading.");
    const makingAmount = rawTokenAmount(limitAmount, limitInputDecimals);
    const takingAmount = limitOutputAmount === null ? null : roundedRawAmount(limitOutputAmount, limitOutputDecimals);
    const target = Number(limitPrice);
    if (!makingAmount) return setMessage(`Enter a positive amount with no more than ${limitInputDecimals} decimal places.`);
    if (!Number.isFinite(target) || target <= 0 || !takingAmount) return setMessage("Enter a valid target price and wait for the live SOL price.");
    const expirySeconds = limitExpiry === "1h" ? 3_600 : limitExpiry === "24h" ? 86_400 : limitExpiry === "7d" ? 604_800 : null;
    const inputMint = side === "Buy" ? SOL_MINT : token.address;
    const outputMint = side === "Buy" ? token.address : SOL_MINT;
    setBusy(true);
    try {
      const result = await createJupiterLimitOrder({
        maker: publicKey,
        payer: publicKey,
        inputMint,
        outputMint,
        makingAmount,
        takingAmount,
        ...(expirySeconds ? { expiredAt: Math.floor(Date.now() / 1000) + expirySeconds } : {}),
      }, signTransaction);
      setMessage("Limit order transaction signed and submitted.");
      const payload = await getJupiterLimitOrders(publicKey);
      setLimitOrders(orderRows(payload));
      if (typeof result.signature === "string") setSignature(result.signature);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Jupiter could not create the limit order.");
    } finally {
      setBusy(false);
    }
  };
  const cancelLimitOrder = async (row: Record<string, unknown>) => {
    if (!publicKey || !signTransaction) return setLimitOrdersError("Connect a transaction-signing wallet to cancel this order.");
    const order = typeof row.publicKey === "string" ? row.publicKey : typeof row.order === "string" ? row.order : typeof row.id === "string" ? row.id : "";
    if (!order) return setLimitOrdersError("Jupiter did not return an order address for cancellation.");
    setLimitOrdersBusy(true);
    setLimitOrdersError("");
    try {
      await cancelJupiterLimitOrder(order, publicKey, signTransaction);
      setLimitOrders(current => current.filter(item => item !== row));
    } catch (error) {
      setLimitOrdersError(error instanceof Error ? error.message : "Jupiter could not cancel the limit order.");
    } finally {
      setLimitOrdersBusy(false);
    }
  };
  const orderAmount = (row: Record<string, unknown>, key: "makingAmount" | "takingAmount") => {
    const params = row.params && typeof row.params === "object" ? row.params as Record<string, unknown> : {};
    const value = typeof row[key] === "string" ? row[key] : params[key];
    return typeof value === "string" && /^\d+$/.test(value) ? value : null;
  };
  const orderIdentity = (row: Record<string, unknown>) => typeof row.publicKey === "string" ? row.publicKey : typeof row.order === "string" ? row.order : typeof row.id === "string" ? row.id : "";
  return <section className={`trade-panel ${swapOrder ? "order-ready" : "quote-preview"}`}>
    <div className="panel-title"><div className="execution-mode-tabs" role="group" aria-label="Execution type"><button type="button" className={executionMode === "swap" ? "selected" : ""} aria-pressed={executionMode === "swap"} onClick={() => setExecutionMode("swap")}>Swap</button><button type="button" className={executionMode === "limit" ? "selected" : ""} aria-pressed={executionMode === "limit"} onClick={() => setExecutionMode("limit")}>Limit</button></div><span className="route-status"><i /> {executionMode === "swap" ? "Jupiter route" : "Jupiter Trigger"}</span></div>
    {executionMode === "swap" ? <>
    <div className="trade-tabs">{(["Buy", "Sell"] as const).map(item => <button key={item} type="button" aria-pressed={side === item} className={(side === item ? "active " : "") + item.toLowerCase()} onClick={() => { setSide(item); setAmount(item === "Buy" ? "" : "1000"); clear(); setMessage(""); }}>{item}</button>)}</div>
    <div className="amount-label"><span>You pay</span><span>{side === "Buy" ? "SOL" : token.symbol}</span></div>
    <div className="amount-input"><input type="number" min="0" step="any" value={amount} onChange={event => { setAmount(event.target.value); clear(); }} /><span>{side === "Buy" ? "SOL" : token.symbol}</span></div>
    <div className="quick-amounts">{(side === "Buy" ? ["0.1", "0.5", "1"] : ["1000", "10000", "100000"]).map(value => <button key={value} onClick={() => { setAmount(value); clear(); }}>{value}</button>)}</div>
    {exitAlert && <div className="exit-alert" role="alert"><strong>Exit target triggered</strong><span>{exitAlert}</span><button type="button" onClick={() => setExitAlert("")} aria-label="Dismiss exit alert">×</button></div>}
    <section className="exit-orders-module">
      <button type="button" className="exit-orders-heading" aria-expanded={targetsOpen} onClick={() => setTargetsOpen(open => !open)}><span><strong>SL &amp; TP1 / TP2 / TP3 Targets</strong><small>Local price monitor · Jupiter-ready exit</small></span><b>{targetsOpen ? "−" : "+"}</b></button>
      {targetsOpen && <div className="exit-order-form">
        <label className="exit-position">Position amount <input type="number" min="0" step="any" value={positionAmount} onChange={event => setPositionAmount(event.target.value)} placeholder={`Amount of ${token.symbol}`} /><span>{token.symbol}</span></label>
        <div className="exit-level stop"><strong>Stop-loss <em>SELL 100%</em></strong><label>Price <input type="number" min="0" step="any" value={stopPrice} onChange={event => setStopPrice(event.target.value)} /></label><label>% drop <input type="number" max="0" step="any" value={Number.isFinite(stopPercent) ? stopPercent.toFixed(2) : ""} onChange={event => { const value = Number(event.target.value); setStopPrice(Number.isFinite(value) ? String(token.price * (1 + value / 100)) : ""); }} /></label></div>
        {targetDrafts.map(target => { const percent = token.price ? ((Number(target.price) / token.price) - 1) * 100 : 0; return <div className="exit-level target" key={target.id}><strong>{target.id.toUpperCase()}</strong><label>Price <input type="number" min="0" step="any" value={target.price} onChange={event => updateTargetDraft(target.id, { price: event.target.value })} /></label><label>% gain <input type="number" min="0" step="any" value={Number.isFinite(percent) ? percent.toFixed(2) : ""} onChange={event => setTargetPercent(target.id, event.target.value)} /></label><label>Sell % <input type="number" min="0" max="100" step="any" value={target.allocation} onChange={event => updateTargetDraft(target.id, { allocation: event.target.value })} /></label></div>; })}
        <div className="risk-reward"><span>Live R:R <b>{riskReward === null ? "—" : `1 : ${riskReward.toFixed(2)}`}</b></span><span>TP allocation <b className={allocationTotal > 100.0001 ? "negative" : ""}>{allocationTotal.toFixed(0)}%</b></span><span>Entry <b>${token.price.toPrecision(6)}</b></span></div>
        <button type="button" className="arm-exit-orders" onClick={addTargets}>Arm SL / TP targets</button>
      </div>}
      {exitOrders.length > 0 && <div className="active-exit-orders"><strong>Active SL / TP Orders</strong>{exitOrders.filter(hasActiveExitLevels).map(order => <div className="active-exit-order" key={order.id}><div><b>{order.positionAmount.toLocaleString(undefined, { maximumFractionDigits: 6 })} {token.symbol}</b><small>Armed {new Date(order.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></div><div className="active-exit-levels">{!order.stopLoss.triggered && <span className="sl">SL ${order.stopLoss.price.toPrecision(5)} · {(((order.stopLoss.price / token.price) - 1) * 100).toFixed(1)}% away</span>}{order.targets.filter(target => !target.triggered).map(target => <span className="tp" key={target.id}>{target.id.toUpperCase()} ${target.price.toPrecision(5)} · {(((target.price / token.price) - 1) * 100).toFixed(1)}% away · {target.allocation}%</span>)}</div><button type="button" onClick={() => removeExitOrder(order.id)}>Cancel</button></div>)}</div>}
    </section>
    <div className="amount-label output-label"><span>You receive</span><button type="button" className="estimate" onClick={() => void requestQuote()} disabled={quoting}>{quoting ? "LOADING QUOTE..." : "REQUEST A QUOTE"}</button></div>
    <div className="output-box"><strong>{outputAmount === null ? "—" : outputAmount.toLocaleString("en-US", { maximumFractionDigits: 9 })}</strong><span>{side === "Buy" ? token.symbol : "SOL"}</span></div>
    <div className="slippage-row"><span>Slippage tolerance</span><div>{[50, 100, 300].map(value => <button key={value} className={slippage === value ? "selected" : ""} onClick={() => { setSlippage(value); clear(); }}>{value / 100}%</button>)}</div></div>
    <div className="quote-details"><span>Price impact <strong className={priceImpact !== null && priceImpact > .05 ? "negative" : "positive"}>{priceImpact === null ? "Unavailable" : `${priceImpactEstimated ? "Est. " : ""}${priceImpact.toFixed(2)}%`}</strong></span><span>Slippage <strong>{(slippage / 100).toFixed(2)}%</strong></span></div>
    {quote && <div className="trade-review trade-review-live" role="status">
      <strong>Live pre-sign review</strong>
      <span>Exact input <b>{inputAmountExact} {side === "Buy" ? "SOL" : token.symbol}</b></span>
      <span>Expected output <b>{outputAmountExact ?? "Unavailable"} {side === "Buy" ? token.symbol : "SOL"}</b></span>
      <span>Minimum received <b>{minimumOutput ?? "Unavailable"} {side === "Buy" ? token.symbol : "SOL"}</b></span>
      <span>Price impact <b className={priceImpact !== null && priceImpact >= 1 ? "negative" : "positive"}>{priceImpact === null ? "Unavailable" : `${priceImpactEstimated ? "Estimated · " : ""}${priceImpact.toFixed(2)}%`}</b></span>
      <span>Jupiter route <b>{quote.router ?? "Jupiter aggregator"}</b></span>
      <span className="fee-mint-row whitespace-nowrap">Fee asset <b>{feeMint === SOL_MINT ? "Wrapped SOL" : feeMint ? short(feeMint) : "None reported"}</b></span>
      <span>Token verification <b className={verificationState.verified ? "positive" : verificationState.status === "impersonator" ? "negative" : "unknown-verification"}>{verificationState.label}</b></span>
      <span>Mint authority <b>{isNativeSolAddress(token.address) ? "Not applicable" : authorityStatus(risk?.mintAuthorityDisabled, risk)}</b></span>
      <span>Freeze authority <b>{isNativeSolAddress(token.address) ? "Not applicable" : authorityStatus(risk?.freezeAuthorityDisabled, risk)}</b></span>
      <span>Liquidity lock <b>{isNativeSolAddress(token.address) ? "Not applicable" : liquidityStatus(risk)}</b></span>
      <span>Simulation <b className={!publicKey || !signTransaction ? "simulation-muted" : simulationStatus === "ready" ? "positive" : simulationStatus === "unavailable" || simulationStatus === "failed" ? "negative" : "simulation-muted"}>
        {!publicKey ? "Connect wallet to simulate" : !signTransaction ? "Wallet cannot sign transactions" : simulationStatus === "ready"
          ? `Ready${simulation?.unitsConsumed != null ? " · " + simulation.unitsConsumed.toLocaleString() + " units" : ""}`
          : simulationStatus === "unavailable" ? "Service unavailable — retry" : simulationStatus === "failed" ? "Blocked — inspect diagnostic" : "Checking"}
      </b></span>
      <span>Quote status <b className={quoteFresh ? "positive" : "negative"}>{quoteFresh ? `Live · refreshes in ${Math.max(0, Math.ceil((12_000 - quoteAge) / 1_000))}s` : "Expired — refreshing"}</b></span>
      {simulationStatus === "unavailable" && <small>The simulation or swap service is unavailable. Route details remain visible; retry before signing.</small>}
      {simulation?.diagnostics?.message && <small>{simulation.diagnostics.message}</small>}
      {simulation?.diagnostics?.rpcAttempts && simulation.diagnostics.rpcAttempts.length > 0 && <details><summary>RPC attempts</summary><ul>{simulation.diagnostics.rpcAttempts.map((attempt, index) => <li key={`${attempt.endpoint}-${index}`}>{attempt.endpoint}: {attempt.code}</li>)}</ul></details>}
      {simulation?.error && simulation.error !== simulation.diagnostics?.message && <details><summary>Simulation program details</summary><pre>{[simulation.error, ...simulation.logs].join("\n")}</pre></details>}
    </div>}
    <PoolAudit tokenAddress={token.address} orderSizeUsd={Number.isFinite(orderSizeUsd) ? orderSizeUsd : 0} onPoolTvlChange={onPoolTvlChange} />
    {warnings.length > 0 && <div className="trade-warnings" role="alert"><strong>Trade warning</strong>{warnings.map(warning => <span key={warning}>{warning}</span>)}</div>}
    {swapOrder && simulation?.ok && <label className="trade-acknowledgement"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledledged(event.target.checked)} /> I reviewed the output, fees, simulation, and risk warnings.</label>}
    {!swapOrder && <button className={"swap-button preview-action " + side.toLowerCase()} onClick={() => { if (!quote) void requestQuote(); else void prepareSwap(); }} disabled={buyBlockedByVerification || busy || quoting || Boolean(publicKey && simulationStatus === "checking")}>{quoting ? "Fetching live quote..." : busy ? "Preparing Jupiter route..." : quote ? <><Wallet size={15} />{!publicKey ? "Connect wallet to simulate" : simulationStatus === "unavailable" ? "Retry simulation" : "Checking simulation..."}</> : "Request a quote"}</button>}
    <button className={"swap-button " + side.toLowerCase()} onClick={quote ? !publicKey || !signTransaction ? () => void prepareSwap() : simulationStatus === "ready" ? confirm : () => void requestQuote() : requestQuote} disabled={buyBlockedByVerification || busy || Boolean(quote && publicKey && !signTransaction) || Boolean(quote && simulationStatus === "ready" && (!simulation?.ok || !acknowledged || !quoteFresh))}>{busy ? (quote ? "Refreshing live route…" : "Fetching route…") : token.impersonates && verificationAcknowledged ? "Trade Impersonator Token" : quote ? !publicKey ? "Connect wallet to simulate" : !signTransaction ? "Wallet cannot sign" : simulationStatus === "ready" ? <><Wallet size={15} /> Confirm & sign</> : "Retry simulation" : "Get quote"}</button>
    {message && <p className="trade-message" role="alert">{message}</p>}{signature && <a className="trade-success" href={"https://solscan.io/tx/" + signature} target="_blank" rel="noreferrer">Swap confirmed <ExternalLink size={12} /></a>}
    </> : <>
      <div className="trade-tabs">{(["Buy", "Sell"] as const).map(item => <button key={item} type="button" aria-pressed={side === item} className={(side === item ? "active " : "") + item.toLowerCase()} onClick={() => { setSide(item); setLimitAmount(""); setMessage(""); }}>{item}</button>)}</div>
      <div className="amount-label"><span>You pay</span><span>{side === "Buy" ? "SOL" : token.symbol}</span></div>
      <div className="amount-input"><input aria-label="Limit input amount" type="number" min="0" step="any" value={limitAmount} onChange={event => setLimitAmount(event.target.value)} /><span>{side === "Buy" ? "SOL" : token.symbol}</span></div>
      <div className="limit-price-label"><span>Target execution price</span><span>USD / {token.symbol}</span></div>
      <div className="amount-input"><input aria-label="Target execution price" type="number" min="0" step="any" value={limitPrice} onChange={event => setLimitPrice(event.target.value)} /><span>USD</span></div>
      <div className="limit-quick-prices">{[["Market", 0], ["-5%", -5], ["-10%", -10], ["+10%", 10], ["+25%", 25]].map(([label, percent]) => <button type="button" key={label} onClick={() => setLimitPrice(String(token.price * (1 + Number(percent) / 100)))}>{label}</button>)}</div>
      <label className="limit-expiry"><span>Expiry</span><select value={limitExpiry} onChange={event => setLimitExpiry(event.target.value as typeof limitExpiry)}><option value="never">Never</option><option value="1h">1 Hour</option><option value="24h">24 Hours</option><option value="7d">7 Days</option></select></label>
      <div className="limit-output"><span>Estimated output at target</span><strong>{limitOutputAmount === null ? "—" : limitOutputAmount.toLocaleString("en-US", { maximumFractionDigits: 9 })} {side === "Buy" ? token.symbol : "SOL"}</strong></div>
      <p className="limit-disclaimer">Your wallet signs the order transaction. The target order is non-custodial; verify details in your wallet before approving.</p>
      {message && <p className="trade-message" role="alert">{message}</p>}
      <button type="button" className={"swap-button limit-submit " + side.toLowerCase()} onClick={() => void submitLimitOrder()} disabled={busy || (side === "Buy" && buyBlockedByVerification)}>{busy ? "Preparing wallet transaction…" : !publicKey ? "Connect wallet to create order" : "Create limit order"}</button>
    </>}
    <section className="open-limit-orders" aria-label="Open limit orders"><div className="open-limit-heading"><strong>Open Limit Orders</strong><span>{limitOrders.length}</span></div>{limitOrdersError && <p role="alert">{limitOrdersError}</p>}{!publicKey ? <small>Connect a wallet to view its active orders.</small> : limitOrders.length ? limitOrders.map((row, index) => {
      const id = orderIdentity(row);
      const inputMint = typeof row.inputMint === "string" ? row.inputMint : "";
      const outputMint = typeof row.outputMint === "string" ? row.outputMint : "";
      const making = orderAmount(row, "makingAmount");
      const taking = orderAmount(row, "takingAmount");
      const inputDecimals = inputMint === SOL_MINT ? 9 : inputMint === token.address ? tokenDecimals ?? 0 : 0;
      const outputDecimals = outputMint === SOL_MINT ? 9 : outputMint === token.address ? tokenDecimals ?? 0 : 0;
      const inputName = inputMint === SOL_MINT ? "SOL" : inputMint === token.address ? token.symbol : short(inputMint);
      const outputName = outputMint === SOL_MINT ? "SOL" : outputMint === token.address ? token.symbol : short(outputMint);
      const expiredAt = typeof row.expiredAt === "number" ? row.expiredAt * 1000 : null;
      return <div className="open-limit-order" key={id || index}><div><strong>{inputName} → {outputName}</strong><small>{making === null ? "—" : formatTokenAmount(making, inputDecimals)} {inputName} → {taking === null ? "—" : formatTokenAmount(taking, outputDecimals)} {outputName}{expiredAt ? ` · Expires ${new Date(expiredAt).toLocaleString()}` : ""}</small></div><button type="button" onClick={() => void cancelLimitOrder(row)} disabled={limitOrdersBusy || !id}>{limitOrdersBusy ? "…" : "Cancel"}</button></div>;
    }) : <small>No active Jupiter limit orders.</small>}</section>
  </section>;
}

function SafetyPanel({ token, risk, unavailable, unavailableReason, poolTvl, intelligence }: { token: MarketToken; risk: TokenRisk | null; unavailable: boolean; unavailableReason: string; poolTvl: number | null; intelligence: WalletIntelligenceData | null }) {
  const verification = getTokenVerificationState(token, risk);
  const alertExplanations = (intelligence?.alerts ?? []).map(({ title, detail, severity }) => ({ label: title, detail, severity }));
  if (isNativeSolAddress(token.address)) return <section className="safety-panel"><div className="panel-title"><strong>Asset safety</strong><span className="demo-chip">NATIVE ASSET</span></div><div className="safety-list"><div><span>Token verification</span><strong className="safe"><Check size={12} />{verification.label}</strong></div><div><span>Mint authority</span><strong className="safe"><Check size={12} />Not applicable</strong></div><div><span>Freeze authority</span><strong className="safe"><Check size={12} />Not applicable</strong></div><div><span>Liquidity lock</span><strong className="safe"><Check size={12} />Not applicable</strong></div></div><p className="risk-note">Native SOL is protocol-native, not an SPL token mint. Token authority and LP-lock checks do not apply.</p></section>;
  if (!risk) {
    const explanations = explainTokenRisk(null, "unknown", alertExplanations);
    return <section className="safety-panel"><div className="panel-title"><strong>Rug checker</strong><span className="demo-chip">{unavailable ? "UNAVAILABLE" : "SCANNING"}</span></div><div className="safety-list"><div><span>Token verification</span><strong className={verification.verified ? "safe" : "unknown"}>{verification.label}</strong></div></div><div className="risk-explanations"><h3>Risk signals</h3>{explanations.map((item, index) => <article className={`risk-explanation risk-explanation-${item.severity}`} key={`${item.label}-${index}`}><ShieldAlert size={12} /><div><strong>{item.label}</strong><span>{item.detail}</span></div></article>)}</div><p className="risk-note">{unavailable ? unavailableReason || "Safety data could not be verified. Do not treat this token as screened." : "Checking mint, liquidity, and holder data…"}</p></section>;
  }
  const percentage = (value: number | undefined) => value === undefined ? "Unknown" : `${value.toFixed(1)}%`;
  const lockStatus = liquidityStatus(risk);
  const checks = [["Liquidity locked", lockStatus, risk.liquidityLocked], ["Mint authority disabled", authorityStatus(risk.mintAuthorityDisabled, risk), risk.mintAuthorityDisabled], ["Freeze authority disabled", authorityStatus(risk.freezeAuthorityDisabled, risk), risk.freezeAuthorityDisabled], ["Top holder", percentage(risk.topHolderPct), risk.topHolderPct === undefined ? undefined : risk.topHolderPct < 10], ["Top 10 holders", percentage(risk.topTenPct), risk.topTenPct === undefined ? undefined : risk.topTenPct < 30]] as const;
  const hasScore = risk.score !== null;
  const classification = classifyTokenRisk(risk, { verifiedToken: verification.verified, poolTvlUsd: poolTvl });
  const scoreTone = classification.level === "high" ? "bad" : classification.level === "low" ? "good" : "medium";
  const sourceLabel = risk.scanStatus === "mint-only" ? "MINT DATA ONLY" : risk.scanStatus === "report-only" ? "RUGCHECK DATA ONLY" : "RUGCHECK SCAN";
  const sourceDetail = hasScore ? "RugCheck + Solana mint data" : risk.scanStatus === "mint-only" ? "Solana mint data; RugCheck unavailable" : risk.scanStatus === "report-only" ? "RugCheck data; Solana authority lookup unavailable" : "RugCheck did not provide a normalized score";
  const explanations = explainTokenRisk({ ...risk, providerRisks: risk.risks }, classification.level, alertExplanations);
  return <section className="safety-panel"><div className="panel-title"><strong>Rug checker</strong><span className="demo-chip">{sourceLabel}</span></div><div className="safety-score"><div className={"score-ring " + scoreTone}><strong>{hasScore ? risk.score : "—"}</strong><small>{hasScore ? "/100" : "N/A"}</small></div><div><strong>{classification.label}</strong><span>{sourceDetail}</span></div></div><div className="safety-list"><div><span>Token verification</span><strong className={verification.verified ? "safe" : "unknown"}>{verification.label}</strong></div>{checks.map(([label, value, good]) => <div key={label}><span>{label}</span><strong className={good ? "safe" : "unknown"}>{good ? <Check size={12} /> : <ShieldAlert size={12} />}{value}</strong></div>)}</div><div className="risk-explanations"><h3>Why this risk rating</h3>{explanations.map((item, index) => <article className={`risk-explanation risk-explanation-${item.severity}`} key={`${item.label}-${index}`}><ShieldAlert size={12} /><div><strong>{item.label}</strong><span>{item.detail}</span></div></article>)}</div>{risk.diagnostics?.authority && <p className="risk-note">{risk.diagnostics.authority.message}</p>}{risk.diagnostics?.liquidity && <p className="risk-note">{risk.diagnostics.liquidity.message}</p>}{unavailable && <p className="risk-note">Refresh failed: {unavailableReason || "Safety data could not be refreshed."} Previously loaded data is shown.</p>}<p className="risk-note">This is a signal, not an audit or investment advice.</p></section>;
}

function VerificationBanner({ token, risk, acknowledgementRequired, acknowledged, acknowledgementError, onAcknowledgementChange, onCopy, copyLabel }: {
  token: MarketToken;
  risk: TokenRisk | null;
  acknowledgementRequired: boolean;
  acknowledged: boolean;
  acknowledgementError: string;
  onAcknowledgementChange: (checked: boolean) => void;
  onCopy: () => void;
  copyLabel: string;
}) {
  const verification = getTokenVerificationState(token, risk);
  const isImpersonator = verification.status === "impersonator";
  const isNative = isNativeSolAddress(token.address);
  const isVerified = verification.verified && !isNative;
  const isUnverified = verification.status === "unverified";
  const communityChecksLoaded = verification.status === "unverified_checks_loaded";
  const hasRiskDetails = Boolean(risk && (risk.mintAuthorityDisabled !== undefined || risk.freezeAuthorityDisabled !== undefined || risk.topHolderPct !== undefined || risk.topTenPct !== undefined || risk.liquidityLocked !== undefined || risk.liquidityLockedPct !== undefined));
  const variant = isImpersonator ? "impersonator" : isNative ? "native" : isVerified ? "verified" : isUnverified ? "unverified" : "unknown";
  const title = isImpersonator
    ? `Impersonator Warning — This is NOT Real ${token.impersonates}`
    : isNative
      ? "Verified Token"
      : isVerified
      ? "Verified Token"
      : communityChecksLoaded
        ? "Unverified Community Token"
      : isUnverified
        ? "Unverified Token — High Risk"
        : "Unknown Token — Not Verified";
  const body = isImpersonator
    ? `This token uses the name and ticker of ${token.impersonates}, but its contract address does not match the official ${token.impersonates} contract. This is NOT the real ${token.impersonates} token. Impersonator tokens are commonly used to mislead traders.`
    : isNative
      ? "Native SOL is a protocol asset. Token authority and liquidity-lock checks do not apply."
      : isVerified
      ? "This token's contract has been verified by Birdeye / Jupiter. Verification reduces risk, but does not guarantee safety. Always trade responsibly."
      : communityChecksLoaded
        ? "— Not on official allowlists. Review on-chain authority and liquidity metrics below before trading."
      : isUnverified
        ? "This token failed verification checks. It may have an active mint authority, freeze authority, unlocked liquidity, or concentrated holders. High risk of rug pull or inability to sell."
        : "SolGain could not verify this token's contract, team, or liquidity status. This does not mean it is a scam, but it has not passed verification checks.";
  const acknowledgementText = isImpersonator
    ? `I understand this is NOT the real ${token.impersonates}. I am trading an impersonator token at my own risk and I could lose all funds.`
    : communityChecksLoaded
      ? "I understand this community token is not verified. I am trading at my own risk and I could lose all funds."
    : isUnverified
      ? "I understand this token is Unverified and high risk. I am trading at my own risk and I could lose all funds."
      : "I understand this token is Unknown and not verified. I am trading at my own risk and I could lose all funds.";
  const copyText = copyLabel === "Copied" || copyLabel === "Copy failed" ? copyLabel : "Copy";

  const isTrustedDisplay = isVerified || isNative;
  return <section className={`token-verification-banner token-verification-${isTrustedDisplay ? "verified" : variant}`} role={isTrustedDisplay || variant === "unknown" ? "status" : "alert"} aria-labelledby="token-verification-title">
    <div className="verification-banner-heading">
      <span className="verification-banner-icon">{isTrustedDisplay ? <Check size={18} /> : <ShieldAlert size={18} />}</span>
      <div>
        <h2 id="token-verification-title">{title}</h2>
        <p>{body}</p>
      </div>
    </div>
    <div className="verification-details">
      {isImpersonator ? <>
        <div className="verification-detail"><span>This Token:</span><code>{token.address}</code><button type="button" onClick={onCopy} aria-label="Copy this token address"><Copy size={12} />{copyText}</button></div>
        <div className="verification-detail"><span>Official {token.impersonates}:</span><code>{token.officialMint ?? "Not available"}</code></div>
      </> : isNative ? <>
        <div className="verification-detail"><span>Asset:</span><strong>Native SOL</strong></div>
        <div className="verification-detail"><span>Mint Authority:</span><strong>Not applicable</strong></div>
        <div className="verification-detail"><span>Freeze Authority:</span><strong>Not applicable</strong></div>
        <div className="verification-detail"><span>Liquidity Lock:</span><strong>Not applicable</strong></div>
      </> : <>
        <div className="verification-detail"><span>Contract:</span><code>{token.address}</code><button type="button" onClick={onCopy} aria-label="Copy contract address"><Copy size={12} />{copyText}</button></div>
        {hasRiskDetails ? <>
          {risk?.mintAuthorityDisabled !== undefined && <div className="verification-detail"><span>Mint Authority:</span><strong>{authorityStatus(risk.mintAuthorityDisabled, risk)}</strong></div>}
          {risk?.freezeAuthorityDisabled !== undefined && <div className="verification-detail"><span>Freeze Authority:</span><strong>{authorityStatus(risk.freezeAuthorityDisabled, risk)}</strong></div>}
          {risk?.topHolderPct !== undefined && <div className="verification-detail"><span>Top Holder:</span><strong>{risk.topHolderPct.toFixed(1)}%</strong></div>}
          {risk?.topTenPct !== undefined && <div className="verification-detail"><span>Top 10 Holders:</span><strong>{risk.topTenPct.toFixed(1)}%</strong></div>}
          {risk?.liquidityLocked !== undefined && risk.liquidityLockedPct !== undefined && <div className="verification-detail"><span>Liquidity Lock:</span><strong>{liquidityStatus(risk)}</strong></div>}
        </> : <>
          <div className="verification-detail"><span>Mint Authority:</span><strong>Unknown</strong></div>
          <div className="verification-detail"><span>Freeze Authority:</span><strong>Unknown</strong></div>
          <div className="verification-detail"><span>Liquidity Lock:</span><strong>Unknown</strong></div>
        </>}
      </>}
    </div>
    {acknowledgementRequired && <label className="verification-acknowledgement"><input type="checkbox" checked={acknowledged} onChange={event => onAcknowledgementChange(event.target.checked)} /><span>{acknowledgementText}</span></label>}
    {acknowledgementError && <p className="verification-acknowledgement-error" role="alert">{acknowledgementError}</p>}
  </section>;
}

export default function TokenPage() {
  const { address } = useParams<{ address: string }>();
  const [token, setToken] = useState<MarketToken | null>(null);
  const [risk, setRisk] = useState<TokenRisk | null>(null);
  const [loading, setLoading] = useState(true);
  const [riskUnavailable, setRiskUnavailable] = useState(false);
  const [riskUnavailableReason, setRiskUnavailableReason] = useState("");
  const [walletIntelligence, setWalletIntelligence] = useState<WalletIntelligenceData | null>(null);
  const [walletIntelligenceLoading, setWalletIntelligenceLoading] = useState(false);
  const [walletIntelligenceError, setWalletIntelligenceError] = useState("");
  const [copyLabel, setCopyLabel] = useState("Copy address");
  const [riskAcknowledgement, setRiskAcknowledgement] = useState<{ address: string; acknowledged: boolean }>({ address: "", acknowledged: false });
  const [riskAcknowledgementError, setRiskAcknowledgementError] = useState("");
  const [quoteCurrency, setQuoteCurrency] = useState<"USD" | "SOL">("USD");
  const [poolTvl, setPoolTvl] = useState<number | null>(null);
  const [solUsd, setSolUsd] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>("Overview");
  const [tradingMode, setTradingMode] = useState<TradingMode>("instant");
  const [exitOrders, setExitOrders] = useState<ExitOrder[]>([]);
  const tokenAddress = token?.address;
  const marketRequestInFlight = useRef(false);
  const handleExitOrdersChange = useCallback((orders: ExitOrder[]) => setExitOrders(orders), []);
  useEffect(() => { setActiveToken(address); setPoolTvl(null); }, [address]);
  useEffect(() => {
    let active = true;
    const load = async (initial: boolean) => {
      if (marketRequestInFlight.current) return;
      marketRequestInFlight.current = true;
      try { const next = await fetchBirdeyeToken(address); if (active) setToken(next); }
      // Retain the last confirmed market snapshot on a temporary refresh
      // failure. Only an initial request can show the unavailable state.
      catch { if (active && initial) setToken(null); }
      finally { marketRequestInFlight.current = false; if (active) setLoading(false); }
    };
    const cached = readCachedBirdeyeToken(address);
    marketRequestInFlight.current = false;
    setToken(cached?.value ?? null); setLoading(!cached); void load(!cached);
    const refresh = window.setInterval(() => void load(false), 5_000);
    return () => { active = false; window.clearInterval(refresh); };
  }, [address]);
  useEffect(() => {
    if (!tokenAddress) return;
    try {
      const acknowledged = window.sessionStorage.getItem(`solgain:risk-ack:${tokenAddress}`) === "true";
      setRiskAcknowledgement({ address: tokenAddress, acknowledged });
      setRiskAcknowledgementError("");
    } catch {
      setRiskAcknowledgement({ address: tokenAddress, acknowledged: false });
      setRiskAcknowledgementError("Session storage is unavailable. The required risk acknowledgement cannot be saved.");
    }
  }, [tokenAddress]);
  useEffect(() => {
    let active = true;
    void fetchBirdeyeToken(SOL_MINT).then(item => { if (active && item?.price) setSolUsd(item.price); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!tokenAddress) return;
    const localRisk = readLocalRisk(tokenAddress);
    let active = true;
    const load = async () => {
      const results = await Promise.allSettled([
        fetch("/api/rugcheck/" + encodeURIComponent(tokenAddress), { cache: "no-store", signal: AbortSignal.timeout(6_000) })
          .then(async response => {
            const payload = await response.json().catch(() => ({})) as Partial<TokenRisk> & { error?: string };
            if (!response.ok) throw new Error(payload.error || `Safety scan failed (${response.status}).`);
            return payload as TokenRisk;
          }),
        fetchWalletIntelligence(tokenAddress),
      ]);
      if (!active) return;
      const [riskResult, intelligenceResult] = results;
      if (riskResult.status === "fulfilled") {
        setRisk(riskResult.value);
        writeLocalRisk(tokenAddress, riskResult.value);
        setRiskUnavailable(false);
        setRiskUnavailableReason("");
      } else {
        if (localRisk) setRisk(localRisk);
        setRiskUnavailable(true);
        setRiskUnavailableReason(localRisk ? "Live safety data is unavailable; showing this browser's last saved scan." : riskResult.reason instanceof Error ? riskResult.reason.message : "Safety data could not be retrieved.");
      }
      if (intelligenceResult.status === "fulfilled") {
        setWalletIntelligence(intelligenceResult.value);
        setWalletIntelligenceError("");
      } else setWalletIntelligenceError(intelligenceResult.reason instanceof Error ? intelligenceResult.reason.message : "Wallet intelligence could not be retrieved.");
    };
    setRisk(localRisk); setRiskUnavailable(false); setRiskUnavailableReason(""); setWalletIntelligence(null); setWalletIntelligenceError(""); setWalletIntelligenceLoading(true);
    void load().finally(() => { if (active) setWalletIntelligenceLoading(false); });
    const refresh = window.setInterval(() => void load(), 60_000);
    return () => { active = false; window.clearInterval(refresh); };
  }, [tokenAddress]);
  if (!token && loading) return <main className="token-loading"><ThemeToggle /><div className="loading-mark" /><strong>Loading token market</strong><span>Checking live market data</span><Link href="/pairs">Back to markets</Link></main>;
  if (!token) return <main className="token-loading"><ThemeToggle /><ShieldAlert size={26} /><strong>Token market unavailable</strong><span>This address could not be resolved to a tradeable Solana token.</span><Link href="/pairs">Back to markets</Link></main>;
  const up = token.change >= 0;
  const verificationAcknowledgementRequired = getTokenVerificationState(token, risk).requiresAcknowledgement;
  const verificationAcknowledged = riskAcknowledgement.address === token.address && riskAcknowledgement.acknowledged;
  const displayPrice = quoteCurrency === "SOL" && solUsd ? token.price / solUsd : token.price;
  const formattedPrice = displayPrice < .01 ? displayPrice.toPrecision(4) : displayPrice.toLocaleString("en-US", { maximumFractionDigits: 6 });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token.address);
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Copy failed");
    }
    window.setTimeout(() => setCopyLabel("Copy address"), 1600);
  };
  const updateRiskAcknowledgement = (acknowledged: boolean) => {
    try {
      const key = `solgain:risk-ack:${token.address}`;
      if (acknowledged) window.sessionStorage.setItem(key, "true");
      else window.sessionStorage.removeItem(key);
      setRiskAcknowledgement({ address: token.address, acknowledged });
      setRiskAcknowledgementError("");
    } catch {
      setRiskAcknowledgement({ address: token.address, acknowledged: false });
      setRiskAcknowledgementError("Could not save your risk acknowledgement for this session. Trading remains disabled.");
    }
  };
  const selectDetailTab = (tab: DetailTab) => {
    setDetailTab(tab);
    document.getElementById(tab.toLowerCase())?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <main className="token-page">
      <header className="token-topbar">
        <Link href="/" className="brand"><span className="brand-mark"><i /></span><span>SOL<span>GAIN</span></span></Link>
        <nav><Link href="/pairs">Markets</Link><Link href="/portfolio">Portfolio</Link><Link href="/watchlist">Watchlist</Link><Link href="/wallets">Wallets</Link></nav>
        <div className="token-utilities">
          <button onClick={() => setSearchOpen(true)}><Search size={14} /> Search</button>
          <WatchlistButton address={token.address} />
          <ShareAppButton className="share-app-button" title={`${token.symbol} on SolGain`} text={`Follow ${token.name} (${token.symbol}) with live Solana market data on SolGain.`} />
          <ThemeToggle />
          <button className="currency-toggle" onClick={() => setQuoteCurrency(value => value === "USD" ? "SOL" : "USD")}>{quoteCurrency}</button>
        </div>
        <Link className="back-markets" href="/pairs"><ArrowLeft size={14} /> Markets</Link>
      </header>
      <nav className="token-subnav" aria-label="Token detail navigation">
        {detailTabs.map(item => (
          <button key={item} className={detailTab === item ? "active" : ""} aria-pressed={detailTab === item} onClick={() => selectDetailTab(item)}>{item}</button>
        ))}
      </nav>
      <div className="token-layout">
        <div className="token-content">
          <div className="token-crumb"><Link href="/pairs">Markets</Link><span>/</span><strong>{token.symbol}</strong></div>
          <section className="token-hero" id="overview">
            <div className="hero-identity">
              <span className="token-mark hero-mark" style={{ "--token-color": token.color } as React.CSSProperties}>{token.symbol.slice(0, 2)}</span>
              <div>
                <div className="hero-name"><h1>{token.name}</h1><span>{token.symbol}</span></div>
                <div className="hero-address"><span>{short(token.address)}</span><button onClick={copy} aria-label={copyLabel}><Copy size={12} /></button><a href={"https://solscan.io/token/" + token.address} target="_blank" rel="noreferrer"><ExternalLink size={12} /></a></div>
              </div>
            </div>
            <div className="hero-price">
              <strong>{quoteCurrency === "USD" ? "$" : "◎"}{formattedPrice}</strong>
              <span className={up ? "positive" : "negative"}>{up ? "+" : ""}{token.change.toFixed(2)}% <small>{token.changeWindow.toUpperCase()}</small></span>
              <small className="pair-conversion">{solUsd ? (quoteCurrency === "USD" ? `◎ ${(token.price / solUsd).toPrecision(4)}` : `$${token.price.toPrecision(4)}`) : "Loading SOL pair…"}</small>
            </div>
            <button className="hero-alert-button" onClick={() => setAlertOpen(true)}><Bell size={16} /><span>Price alert</span></button>
            <div className="hero-metrics"><div><span>MARKET CAP</span><strong>{money(token.marketCap)}</strong>{token.unstableMarketCap && <small className="market-cap-unstable">⚠️ Unstable Data</small>}</div><div><span>LIQUIDITY</span><strong>{token.liquidity === undefined ? "Not reported" : money(token.liquidity)}</strong></div><div><span>HOLDERS</span><strong>{token.holders?.toLocaleString() ?? "Not reported"}</strong></div></div>
          </section>
          <VerificationBanner token={token} risk={risk} acknowledgementRequired={verificationAcknowledgementRequired} acknowledged={verificationAcknowledged} acknowledgementError={riskAcknowledgementError} onAcknowledgementChange={updateRiskAcknowledgement} onCopy={() => { void copy(); }} copyLabel={copyLabel} />
          <div id="markets"><span id="activity" /><PriceChart address={token.address} token={token} expandActivity={detailTab === "Activity"} exitOrders={exitOrders} /></div>
          <div id="wallets"><WalletIntelligence mint={token.address} data={walletIntelligence} dataLoading={walletIntelligenceLoading} errorMessage={walletIntelligenceError} compact /></div>
        </div>
        <aside className="token-sidebar">
          <section className="trade-mode-picker">
            <div className="panel-title"><strong>Choose trading mode</strong><span>{tradingMode === "instant" ? "WALLET-HELD" : "MANAGED VAULT"}</span></div>
            <div>
              <button className={tradingMode === "instant" ? "selected" : ""} onClick={() => setTradingMode("instant")}><strong>Instant swap</strong><small>Sign now. Funds stay in your wallet until execution.</small></button>
              <button className={tradingMode === "strategy" ? "selected" : ""} onClick={() => setTradingMode("strategy")}><strong>Target / DCA</strong><small>Automate later with a limited Jupiter-managed deposit.</small></button>
            </div>
          </section>
          <div hidden={tradingMode !== "instant"}><TradePanel key={token.address} token={token} risk={risk} riskUnavailable={riskUnavailable} solUsd={solUsd} poolTvl={poolTvl} onPoolTvlChange={setPoolTvl} verificationAcknowledgementRequired={verificationAcknowledgementRequired} verificationAcknowledged={verificationAcknowledged} onExitOrdersChange={handleExitOrdersChange} /></div>
          {tradingMode === "strategy" && <TriggerStrategy token={token} decimals={risk?.decimals} verificationAcknowledgementRequired={verificationAcknowledgementRequired} verificationAcknowledged={verificationAcknowledged} />}
          <TokenAlerts token={token} />
          <div id="info"><SafetyPanel token={token} risk={risk} unavailable={riskUnavailable} unavailableReason={riskUnavailableReason} poolTvl={poolTvl} intelligence={walletIntelligence} /></div>
          <div className="sidebar-link"><span>Trade at your own risk</span><a href={"https://birdeye.so/token/" + token.address + "?chain=solana"} target="_blank" rel="noreferrer">View on Birdeye <ArrowLeft size={12} /></a></div>
        </aside>
      </div>
      {searchOpen && <TokenSearchModal onClose={() => setSearchOpen(false)} />}
      {alertOpen && <div className="token-modal-backdrop" role="presentation" onMouseDown={() => setAlertOpen(false)}><section className="token-modal alert-modal" role="dialog" aria-modal="true" aria-label={`Price alert for ${token.symbol}`} onMouseDown={event => event.stopPropagation()}><button className="modal-close" onClick={() => setAlertOpen(false)} aria-label="Close price alert">×</button><TokenAlerts token={token} /></section></div>}
      <MobileDock active="chart" activeToken={token.address} />
    </main>
  );
}
