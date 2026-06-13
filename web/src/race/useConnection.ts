import { useEffect } from "react";
import { Connection } from "../api/connection";
import { useRoundStore } from "../store/roundStore";
import { useWalletStore } from "../store/walletStore";

// useConnection opens the live stream for the component tree's lifetime, feeding
// snapshots and events into the round store. It also refreshes the wallet once a
// round settles so balances reflect payouts without a manual reload.
export function useConnection(): void {
  useEffect(() => {
    const conn = new Connection({
      onSnapshot: (s) => useRoundStore.getState().setSnapshot(s),
      onEvent: (e) => {
        useRoundStore.getState().setEvent(e);
        if (e.state === "SETTLED" || e.state === "VOID") {
          void useWalletStore.getState().refresh();
        }
      },
    });
    void conn.start();
    void useWalletStore.getState().refresh();
    return () => conn.close();
  }, []);
}
