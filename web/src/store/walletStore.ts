import { create } from "zustand";
import { credit, getHistory, getWallet } from "../api/client";
import type { Bet, Wallet } from "../api/types";

const STORAGE_KEY = "marble.bettor";

function initialBettor(): string {
  if (typeof localStorage !== "undefined") {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return saved;
  }
  return "demo";
}

// walletStore owns the bettor's identity (persisted to localStorage so the demo
// survives reloads), their play-money balance, and bet history.
interface WalletStore {
  bettorId: string;
  wallet: Wallet;
  history: Bet[];
  setBettor: (id: string) => void;
  refresh: () => Promise<void>;
  topUp: (amount: number) => Promise<void>;
}

export const useWalletStore = create<WalletStore>((set, get) => ({
  bettorId: initialBettor(),
  wallet: { available: 0, reserved: 0 },
  history: [],

  setBettor: (bettorId) => {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, bettorId);
    set({ bettorId, wallet: { available: 0, reserved: 0 }, history: [] });
    void get().refresh();
  },

  refresh: async () => {
    const id = get().bettorId;
    const [wallet, history] = await Promise.all([getWallet(id), getHistory(id)]);
    set({ wallet, history });
  },

  topUp: async (amount) => {
    const wallet = await credit(get().bettorId, amount);
    set({ wallet });
    void get().refresh();
  },
}));
