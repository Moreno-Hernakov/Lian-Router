import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "../../components/ui/button";

/** Body-only phase: the registration dialog keeps one portal and focus trap. */
export function XingchiRegistrationPromotion({ pending, error, onContinue, onClose }: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly onContinue: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const continueRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { continueRef.current?.focus(); }, []);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <p style={{ margin: 0, fontSize: "13px", lineHeight: 1.5, color: "var(--text-secondary)" }}>Registration verified. Before creating your API key, you can optionally follow Xingchi’s Telegram promotion.</p>
      <ol style={{ margin: 0, paddingLeft: "22px", display: "grid", gap: "12px", fontSize: "13px", lineHeight: 1.5, color: "var(--text-primary)" }}>
        <li>Open the Telegram bot and click <strong>START</strong>.
          <div style={{ marginTop: "6px" }}><a className="btn btn-secondary btn-sm" href="/console/api/quota/xingchi-promo/telegram" target="_blank" rel="noopener noreferrer">Open Telegram bot</a></div>
        </li>
        <li>Join the channel(s) requested by the bot, return to the bot, then click <strong>START</strong> again to receive your code.</li>
      </ol>
      <p style={{ margin: 0, fontSize: "12px", lineHeight: 1.5, color: "var(--text-secondary)" }}>Eligibility for up to $1,000 depends on Xingchi’s terms, eligibility requirements, and availability. The promotion is not guaranteed. You do not need to complete it to create an API key.</p>
      <p style={{ margin: 0, fontSize: "11px", lineHeight: 1.5, color: "var(--text-tertiary)" }}>This link uses the owner’s referral. Telegram receives referral information when you open the bot.</p>
      {error ? <p role="alert" style={{ margin: 0, fontSize: "12px", color: "var(--red)" }}>{error}</p> : null}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: "8px" }}>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onClose}>Not now</Button>
        <Button ref={continueRef} variant="primary" size="sm" disabled={pending} onClick={onContinue}>{pending ? "Preparing…" : "Continue to Create API Key"}</Button>
      </div>
    </div>
  );
}
