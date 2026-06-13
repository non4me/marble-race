import { useState } from "react";
import { BetSlip } from "./components/BetSlip";
import { HistoryScreen } from "./components/HistoryScreen";
import { MarketsPanel } from "./components/MarketsPanel";
import { WalletWidget } from "./components/WalletWidget";
import { VerifyPage } from "./pages/VerifyPage";
import { RoundView } from "./race/RoundView";
import { useConnection } from "./race/useConnection";

type View = "play" | "verify";

export function App() {
  useConnection();
  const [view, setView] = useState<View>("play");

  return (
    <div className="app">
      <header className="app-header">
        <h1>🪀 Marble Race</h1>
        <span className="tagline">provably-fair · play-money demo</span>
        <nav className="tabs">
          <button className={view === "play" ? "active" : ""} onClick={() => setView("play")}>
            Play
          </button>
          <button className={view === "verify" ? "active" : ""} onClick={() => setView("verify")}>
            Verify
          </button>
        </nav>
      </header>

      {view === "play" ? (
        // SP9 #71 (Vlad msg 1153 — «History перенеси под игровое поле, а
        // панели для ставок под Bet slip»): the left column is now the
        // "watch" stack (race + recent results) and the right column is the
        // "wager" stack (wallet → slip → markets). Markets sit under the
        // Bet slip so a player adds odds to the slip directly above without
        // jumping across the page.
        <main className="layout">
          <div className="col-main">
            <RoundView />
            <HistoryScreen />
          </div>
          <aside className="col-side">
            <WalletWidget />
            <BetSlip />
            <MarketsPanel />
          </aside>
        </main>
      ) : (
        <main>
          <VerifyPage />
        </main>
      )}
    </div>
  );
}
