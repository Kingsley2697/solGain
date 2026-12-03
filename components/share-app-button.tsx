"use client";

import { Check, Copy, Share2 } from "lucide-react";
import { useRef, useState } from "react";

type ShareAppButtonProps = {
  className?: string;
  title?: string;
  text?: string;
  url?: string;
};

export function ShareAppButton({
  className,
  title = "SolGain | Solana Token Terminal",
  text = "Explore live Solana markets and trade tools on SolGain.",
  url,
}: ShareAppButtonProps) {
  const [status, setStatus] = useState<"idle" | "shared" | "copied" | "unavailable">("idle");
  const timer = useRef<number | null>(null);
  const resetSoon = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 1800);
  };
  const share = async () => {
    const shareUrl = url ?? window.location.href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text, url: shareUrl });
        setStatus("shared"); resetSoon();
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setStatus("copied");
    } catch { setStatus("unavailable"); }
    resetSoon();
  };
  const label = status === "shared" ? "Shared" : status === "copied" ? "Link copied" : status === "unavailable" ? "Copy unavailable" : "Share";
  const Icon = status === "shared" ? Check : status === "copied" ? Copy : Share2;
  return <button type="button" className={className} onClick={() => void share()} title="Share SolGain" aria-label={label}><Icon size={14} /><span>{label}</span></button>;
}
