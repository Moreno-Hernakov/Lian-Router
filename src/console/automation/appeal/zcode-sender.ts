// ZCode branch of the appeal sender: default message + the provider-scoped call.
//
// Kept beside the buddy sender rather than inside it: the two upstreams take
// different payloads (multipart `content` vs JSON ticket), return different
// acknowledgements (`feedback_id` vs `ticket_id`), and are gated by different
// risk systems. A single function that branched on provider id would have to
// lie about at least one of those.

import { sendZcodeAppeal, zcodeAppealEnvironment, type ZcodeAppealOutcome } from "../../../providers/integrations/zcode/zcode-appeal";
import type { AppealSendResult } from "./contracts";

/**
 * Default ZCode appeal body. `{label}` is substituted with the account label so
 * the ticket names the account it is about; the text says only what is true of
 * every account in this pool (own gateway, own infrastructure, no resale) and
 * asks for review rather than asserting innocence.
 */
export const ZCODE_APPEAL_DEFAULT_MESSAGE =
  "This account ({label}) received a Start Plan suspension notice on the plan lane: \"Your account has been suspended for misusing the Start Plan, such as proxying it to non-ZCode clients.\" The account runs on my own gateway, on my own machine, through the official ZCode desktop client — no resale, no credential sharing, no third-party proxy. The plan still shows an active balance and unused quota. Please review the restriction and lift it, or tell me which specific behaviour triggered it so I can correct it. Thank you.";

/** Default message for one ZCode account. */
export function defaultZcodeAppealMessage(label: string): string {
  return ZCODE_APPEAL_DEFAULT_MESSAGE.replace("{label}", label);
}

/** Title line the ticket carries; the upstream has no separate subject field. */
export function zcodeAppealTitle(label: string): string {
  return `Start Plan suspended on ${label} — 405 code 3012, request for review`;
}

/**
 * Files one ZCode appeal under the account's own plan token and maps the
 * outcome onto the shared `AppealSendResult` shape.
 */
export async function sendZcodeAppealForAccount(args: {
  readonly accountId: string;
  readonly label: string;
  readonly credential: string;
  readonly message: string;
  readonly modelId?: string;
  readonly fetcher: typeof fetch;
}): Promise<AppealSendResult> {
  const outcome: ZcodeAppealOutcome = await sendZcodeAppeal({
    credential: args.credential,
    title: zcodeAppealTitle(args.label),
    description: args.message,
    contact: args.label,
    environment: zcodeAppealEnvironment(
      args.modelId === undefined ? {} : { modelId: args.modelId },
    ),
    fetcher: args.fetcher,
  });
  return {
    accountId: args.accountId,
    label: args.label,
    state: outcome.state,
    feedbackId: null,
    ticketId: outcome.ticketId,
    error: outcome.error,
  };
}
