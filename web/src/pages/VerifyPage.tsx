import { useMemo, useState } from "react";
import { useRoundStore } from "../store/roundStore";
import { loadSimulator } from "../verify/wasm";
import { verifyRound, type VerifyInput, type VerifyReport } from "../verify/verify";

// A round can be verified once its seed is revealed (SETTLED/ARCHIVED).
function inputFromSnapshot(): VerifyInput | null {
  const snap = useRoundStore.getState().snapshot;
  if (!snap || !snap.seed || !snap.outcome) return null;
  return {
    seedHex: snap.seed,
    commit: snap.commit,
    descriptor: snap.descriptor,
    publishedFinish: snap.outcome.finish,
    publishedCheckpoints: snap.outcome.checkpoints ?? [],
  };
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={ok ? "check ok" : "check bad"}>
      <span className="mark">{ok ? "✓" : "✗"}</span>
      {label}
    </li>
  );
}

export function VerifyPage() {
  const snapshot = useRoundStore((s) => s.snapshot);
  const available = useMemo(inputFromSnapshot, [snapshot?.round_id, snapshot?.seed]);

  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [roundLabel, setRoundLabel] = useState("");

  const run = async () => {
    if (!available) return;
    setBusy(true);
    setReport(null);
    setRoundLabel(snapshot?.round_id ?? "");
    try {
      const simulate = await loadSimulator();
      setReport(await verifyRound(available, simulate));
    } catch (err) {
      setReport({
        commitOk: false,
        computedCommit: "",
        finishOk: false,
        checkpointsOk: false,
        computedFinish: [],
        verified: false,
        error: String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="verify">
      <h2>Provably-fair verification</h2>
      <p className="verify-intro">
        Before betting opens, the server publishes <code>commit = sha256(seed)</code>. After the race it reveals
        the seed. Below, your browser hashes the revealed seed (must equal the commit) and re-runs the open-source
        simulator on it — the finishing order and every checkpoint ranking must match what was shown. No trust in
        the server required.
      </p>

      {!available ? (
        <p className="verify-wait">
          Waiting for a settled round… the current round must reveal its seed before it can be verified.
        </p>
      ) : (
        <>
          <dl className="verify-data">
            <div>
              <dt>Round</dt>
              <dd>{snapshot?.round_id}</dd>
            </div>
            <div>
              <dt>Commit (pre-betting)</dt>
              <dd className="mono">{available.commit}</dd>
            </div>
            <div>
              <dt>Revealed seed</dt>
              <dd className="mono">{available.seedHex}</dd>
            </div>
            <div>
              <dt>Published finish</dt>
              <dd className="mono">[{available.publishedFinish.join(", ")}]</dd>
            </div>
          </dl>

          <button className="submit" disabled={busy} onClick={() => void run()}>
            {busy ? "Verifying in your browser…" : "Verify this round"}
          </button>
        </>
      )}

      {report && (
        <div className={`verify-result ${report.verified ? "pass" : "fail"}`}>
          {report.error ? (
            <p className="verify-error">Error: {report.error}</p>
          ) : (
            <>
              <h3>
                {report.verified ? `✓ Round ${roundLabel} verified` : `✗ Round ${roundLabel} did NOT verify`}
              </h3>
              <ul className="checks">
                <Check ok={report.commitOk} label="sha256(seed) equals the published commit" />
                <Check ok={report.finishOk} label="Re-simulated finishing order matches" />
                <Check ok={report.checkpointsOk} label="Re-simulated checkpoint rankings match" />
              </ul>
              <p className="mono small">computed finish: [{report.computedFinish.join(", ")}]</p>
              <p className="mono small">computed commit: {report.computedCommit}</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
