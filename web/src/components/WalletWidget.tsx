import { useState } from "react";
import { useWalletStore } from "../store/walletStore";
import { formatMoney } from "../format";

const TOPUPS = [10000, 50000]; // minor units: +100, +500 PLN

export function WalletWidget() {
  const { bettorId, wallet, setBettor, topUp } = useWalletStore();
  const [draft, setDraft] = useState(bettorId);

  const commitName = () => {
    const name = draft.trim();
    if (name && name !== bettorId) setBettor(name);
  };

  return (
    <section className="wallet">
      <div className="wallet-id">
        <label>
          <span>Player</span>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => e.key === "Enter" && commitName()}
          />
        </label>
      </div>

      <div className="balances">
        <div className="bal">
          <span>Available</span>
          <strong>{formatMoney(wallet.available)}</strong>
        </div>
        <div className="bal reserved">
          <span>Reserved</span>
          <strong>{formatMoney(wallet.reserved)}</strong>
        </div>
      </div>

      <div className="topups">
        {TOPUPS.map((amt) => (
          <button key={amt} onClick={() => void topUp(amt)}>
            + {formatMoney(amt).replace(" PLN", "")}
          </button>
        ))}
      </div>
      <p className="wallet-note">Play money — top up freely.</p>
    </section>
  );
}
