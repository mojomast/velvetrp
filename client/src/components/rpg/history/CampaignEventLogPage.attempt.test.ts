import { describe, expect, it } from "vitest";
import { receiptDetail } from "./CampaignEventLogPage";

describe("event log attempt receipts", () => {
  it("describes the attempt, its check and only its public effects", () => {
    const detail = receiptDetail({
      kind: "attempt",
      summary: "You swipe the ledger.",
      ruling: "check",
      check: { ability: "Dexterity", skill: "Stealth", difficulty: "Medium", dc: 15, total: 18, outcome: "success" },
      effects: ["You now carry a brass ledger."],
      occurredAt: "2030-01-01T00:00:00.000Z",
    });
    expect(detail).toBe("You swipe the ledger. Stealth check: success. You now carry a brass ledger.");
  });
});
