import { useEffect, useMemo, useState } from "react";
import type { TurnRoll } from "@velvet/contracts";
import {
  isAttemptReceipt,
  type AttemptReceipt,
  type MechanicReceiptApi,
  type MechanicReceiptLink,
} from "./MechanicReceiptCard";

type Receipt = Awaited<ReturnType<MechanicReceiptApi["getCampaignCommandReceipt"]>>["receipt"] | AttemptReceipt;

/** Several parts of a turn read the same receipts. This asks the server once for each; a failed read may be repeated. */
export function sharedReceipts(api: MechanicReceiptApi): MechanicReceiptApi {
  const known = new Map<string, ReturnType<MechanicReceiptApi["getCampaignCommandReceipt"]>>();
  return {
    getCampaignCommandReceipt(campaignId, commandId) {
      const key = `${campaignId}\0${commandId}`;
      let read = known.get(key);
      if (!read) {
        read = api.getCampaignCommandReceipt(campaignId, commandId);
        known.set(key, read);
        read.catch(() => known.delete(key));
      }
      return read;
    },
  };
}

const smallWords = new Set(["of", "and", "the"]);
/** "sleight of hand" and "sleight-of-hand" both become "Sleight of Hand". */
const skillName = (skill: string) =>
  skill
    .replaceAll("-", " ")
    .split(" ")
    .map((word) => (smallWords.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");

const outcomes: readonly string[] = ["success", "partial", "failure"];

/** The roll that decided a turn, read from what the server recorded, before the history can say it. */
export function rollOf(receipts: readonly Receipt[]): TurnRoll | undefined {
  for (const receipt of receipts) {
    const check = isAttemptReceipt(receipt) ? receipt.check : receipt.kind === "check" ? receipt : null;
    if (check && outcomes.includes(check.outcome))
      return {
        skill: skillName(check.skill ?? check.ability),
        total: check.total,
        needed: check.dc,
        outcome: check.outcome as TurnRoll["outcome"],
      };
  }
  return undefined;
}

/** The roll and the changes already say all there is about an attempt or a check. Fights, trades and the like have more. */
const saysMore = (receipt: Receipt) => !["attempt", "check", "administration"].includes(receipt.kind);

export function useTurnReceipts(
  links: readonly MechanicReceiptLink[],
  source: { campaignId: string; api: MechanicReceiptApi } | undefined,
): { roll: TurnRoll | undefined; more: boolean } {
  const ids = [...new Set(links.map((link) => link.commandId))].join("\0");
  const [read, setRead] = useState<{ ids: string; receipts: Receipt[]; failed: boolean } | null>(null);
  const campaignId = source?.campaignId;
  const api = source?.api;
  useEffect(() => {
    if (!ids || !api || !campaignId) return;
    let current = true;
    void Promise.allSettled(ids.split("\0").map((id) => api.getCampaignCommandReceipt(campaignId, id))).then(
      (results) => {
        if (!current) return;
        setRead({
          ids,
          receipts: results.flatMap((result) => (result.status === "fulfilled" ? [result.value.receipt] : [])),
          failed: results.some((result) => result.status === "rejected"),
        });
      },
    );
    return () => {
      current = false;
    };
  }, [api, campaignId, ids]);
  return useMemo(() => {
    const known = read?.ids === ids ? read : null;
    return {
      roll: known ? rollOf(known.receipts) : undefined,
      more: known !== null && (known.failed || known.receipts.some(saysMore)),
    };
  }, [ids, read]);
}
