"use client";

import { ConnectionProvider, WalletProvider as SolanaWalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { WalletReadyState, type WalletError, type WalletName } from "@solana/wallet-adapter-base";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, createContext, type ReactNode } from "react";
import Image from "next/image";
import type { VersionedTransaction } from "@solana/web3.js";

export type WalletOption = { id: string; name: string; icon?: string; installed: boolean };

type WalletContextValue = {
  publicKey: string;
  connecting: boolean;
  wallets: WalletOption[];
  selectedWalletId: string;
  selectWallet: (walletId: string) => void;
  signTransaction?: (transaction: VersionedTransaction) => Promise<VersionedTransaction>;
  signMessage?: (message: Uint8Array) => Promise<Uint8Array>;
  connect: (walletId?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  openWalletModal: () => void;
};

const WalletContext = createContext<WalletContextValue | null>(null);
const rpcEndpoint = process.env.NEXT_PUBLIC_SOLANA_RPC_ENDPOINT ?? "https://api.mainnet-beta.solana.com";
const walletChoices = [
  { id: "phantom", name: "Phantom", browse: "https://phantom.app/ul/browse/" },
  { id: "solflare", name: "Solflare", browse: "https://solflare.com/ul/v1/browse/" },
  { id: "backpack", name: "Backpack", browse: "https://backpack.app/ul/v1/browse/" },
] as const;

function normalizedName(name: string) {
  return name.toLowerCase().replace(/[^a-z]/g, "");
}

function isMobileBrowser() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : "Wallet connection failed. Please try again.";
}

function WalletSelector({
  open,
  wallets,
  connecting,
  error,
  notice,
  onClose,
  onSelect,
  onClearError,
}: {
  open: boolean;
  wallets: WalletOption[];
  connecting: boolean;
  error: string;
  notice: string;
  onClose: () => void;
  onSelect: (walletId: string) => void;
  onClearError: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !connecting) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [connecting, onClose, open]);

  if (!open) return null;

  return (
    <div
      className="solgain-wallet-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !connecting) onClose();
      }}
    >
      <section
        className="solgain-wallet-selector"
        role="dialog"
        aria-modal="true"
        aria-labelledby="solgain-wallet-title"
        aria-describedby="solgain-wallet-description"
      >
        <button className="solgain-wallet-close" type="button" onClick={onClose} disabled={connecting} aria-label="Close wallet selector">
          ×
        </button>
        <div className="solgain-wallet-mark" aria-hidden="true">S</div>
        <h2 id="solgain-wallet-title">Connect wallet</h2>
        <p id="solgain-wallet-description">Choose a Solana wallet to connect to SolGain.</p>
        <div className="solgain-wallet-options">
          {walletChoices.map(choice => {
            const option = wallets.find(wallet => wallet.id === choice.name);
            return (
              <button
                className="solgain-wallet-choice"
                key={choice.id}
                type="button"
                onClick={() => {
                  onClearError();
                  onSelect(choice.id);
                }}
                disabled={connecting}
              >
                {option?.icon
                  ? <Image className="solgain-wallet-icon" src={option.icon} alt="" width={34} height={34} unoptimized />
                  : <span className="solgain-wallet-icon-fallback" aria-hidden="true">{choice.name.slice(0, 1)}</span>}
                <span className="solgain-wallet-choice-copy">
                  <strong>{choice.name}</strong>
                  <small>{connecting ? "Connecting…" : option?.installed ? "Detected in this browser" : "Select to continue"}</small>
                </span>
                <span className="solgain-wallet-arrow" aria-hidden="true">›</span>
              </button>
            );
          })}
        </div>
        {error && <p className="solgain-wallet-error" role="alert">{error}</p>}
        {notice && <p className="solgain-wallet-notice" role="status">{notice}</p>}
        <p className="solgain-wallet-footnote">SolGain never receives or stores your private keys.</p>
      </section>
    </div>
  );
}

function WalletBridge({
  children,
  modalOpen,
  setModalOpen,
  walletError,
  setWalletError,
  reportError,
}: {
  children: ReactNode;
  modalOpen: boolean;
  setModalOpen: (open: boolean) => void;
  walletError: string;
  setWalletError: (message: string) => void;
  reportError: (error: unknown) => void;
}) {
  const {
    publicKey,
    connecting,
    wallet,
    wallets,
    select,
    connect: connectSelected,
    disconnect: disconnectSelected,
    signMessage,
    signTransaction,
  } = useWallet();
  const pendingWallet = useRef<WalletName | null>(null);
  const [connectionPending, setConnectionPending] = useState(false);
  const [mobileNotice, setMobileNotice] = useState("");

  useEffect(() => {
    if (sessionStorage.getItem("solgain-mobile-wallet-handoff") !== "external-return") return;
    sessionStorage.removeItem("solgain-mobile-wallet-handoff");
    setMobileNotice("You returned to your external browser. Reconnect here, or continue inside your wallet app to approve and swap.");
  }, []);

  const options = useMemo<WalletOption[]>(() => walletChoices.map(choice => {
    const match = wallets.find(({ adapter }) => normalizedName(adapter.name) === choice.id);
    return {
      id: match?.adapter.name ?? choice.name,
      name: choice.name,
      icon: match?.adapter.icon,
      installed: Boolean(match && (
        match.adapter.readyState === WalletReadyState.Installed
        || match.adapter.readyState === WalletReadyState.Loadable
      )),
    };
  }), [wallets]);

  const openWalletModal = useCallback(() => {
    setWalletError("");
    setModalOpen(true);
  }, [setModalOpen, setWalletError]);

  const selectWallet = useCallback((walletId: string) => {
    const selected = wallets.find(({ adapter }) => adapter.name === walletId);
    if (selected) select(selected.adapter.name);
  }, [select, wallets]);

  const connectWallet = useCallback(async (walletId?: string) => {
    if (!walletId) {
      openWalletModal();
      return;
    }

    const choice = walletChoices.find(item => item.id === walletId);
    if (!choice) {
      setWalletError("That wallet is not supported. Choose Phantom, Solflare, or Backpack.");
      setModalOpen(true);
      return;
    }

    const selected = wallets.find(({ adapter }) => normalizedName(adapter.name) === choice.id);
    const ready = selected && (
      selected.adapter.readyState === WalletReadyState.Installed
      || selected.adapter.readyState === WalletReadyState.Loadable
    );

    if (!ready) {
      if (isMobileBrowser()) {
        sessionStorage.setItem("solgain-mobile-wallet-handoff", "external-return");
        // The complete current URL (path, query, and hash) is the wallet browse target.
        const target = `${choice.browse}${encodeURIComponent(window.location.href)}`;
        window.location.href = target;
        return;
      }
      setWalletError(`${choice.name} was not detected. Install or enable its browser extension, then try again.`);
      setModalOpen(true);
      return;
    }

    setWalletError("");
    // The selector has done its job. Let the wallet extension/in-app browser
    // own the approval interaction and surface the connected badge in place.
    setModalOpen(false);
    setConnectionPending(true);
    if (wallet?.adapter.name === selected.adapter.name) {
      try {
        await connectSelected();
        setModalOpen(false);
      } catch (error) {
        reportError(error);
      } finally {
        setConnectionPending(false);
      }
      return;
    }

    pendingWallet.current = selected.adapter.name;
    select(selected.adapter.name);
  }, [connectSelected, openWalletModal, reportError, select, setModalOpen, setWalletError, wallet, wallets]);

  useEffect(() => {
    const nextWallet = pendingWallet.current;
    if (!nextWallet || wallet?.adapter.name !== nextWallet || connecting) return;
    pendingWallet.current = null;
    void Promise.resolve().then(() => connectSelected()).then(() => {
      setWalletError("");
      setModalOpen(false);
    }).catch(reportError).finally(() => setConnectionPending(false));
  }, [connectSelected, connecting, reportError, setModalOpen, setWalletError, wallet]);

  useEffect(() => {
    if (!publicKey) return;
    pendingWallet.current = null;
    setConnectionPending(false);
    setWalletError("");
    setModalOpen(false);
  }, [publicKey, setModalOpen, setWalletError]);

  const disconnect = useCallback(async () => {
    try {
      await disconnectSelected();
    } catch (error) {
      reportError(error);
    }
  }, [disconnectSelected, reportError]);

  const signVersionedTransaction = useMemo(() => signTransaction
    ? async (transaction: VersionedTransaction) => signTransaction(transaction) as Promise<VersionedTransaction>
    : undefined, [signTransaction]);

  const value = useMemo<WalletContextValue>(() => ({
    publicKey: publicKey?.toBase58() ?? "",
    connecting: connecting || connectionPending,
    wallets: options,
    selectedWalletId: wallet?.adapter.name ?? "",
    selectWallet,
    signTransaction: signVersionedTransaction,
    signMessage,
    connect: connectWallet,
    disconnect,
    openWalletModal,
  }), [connectWallet, connecting, connectionPending, disconnect, openWalletModal, options, publicKey, selectWallet, signMessage, signVersionedTransaction, wallet]);

  return (
    <WalletContext.Provider value={value}>
      {children}
      <WalletSelector
        open={modalOpen}
        wallets={options}
        connecting={connecting || connectionPending}
        error={walletError}
        notice={mobileNotice}
        onClose={() => setModalOpen(false)}
        onSelect={walletId => void connectWallet(walletId)}
        onClearError={() => setWalletError("")}
      />
    </WalletContext.Provider>
  );
}

function WalletProviderContent({ children }: { children: ReactNode }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [walletError, setWalletError] = useState("");

  const reportError = useCallback((error: unknown) => {
    const message = errorMessage(error);
    console.error("SolGain wallet connection error:", error);
    setWalletError(message);
    setModalOpen(true);
  }, []);

  const handleWalletError = useCallback((error: WalletError) => {
    reportError(error);
  }, [reportError]);

  return (
    <SolanaWalletProvider wallets={[]} autoConnect={false} onError={handleWalletError}>
      <WalletModalProvider>
        <WalletBridge
          modalOpen={modalOpen}
          setModalOpen={setModalOpen}
          walletError={walletError}
          setWalletError={setWalletError}
          reportError={reportError}
        >
          {children}
        </WalletBridge>
      </WalletModalProvider>
    </SolanaWalletProvider>
  );
}

export function WalletProvider({ children }: { children: ReactNode }) {
  return (
    <ConnectionProvider endpoint={rpcEndpoint}>
      <WalletProviderContent>{children}</WalletProviderContent>
    </ConnectionProvider>
  );
}

export function useSolanaWallet() {
  const wallet = useContext(WalletContext);
  if (!wallet) throw new Error("useSolanaWallet must be used inside WalletProvider.");
  return wallet;
}
