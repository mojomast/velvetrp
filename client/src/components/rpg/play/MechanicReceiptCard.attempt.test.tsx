import { render, screen } from "@testing-library/react";
import type { CampaignHistoryHttpPublicReceiptResponse } from "@velvet/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  MechanicReceiptCard,
  isAttemptReceipt,
  type AttemptReceipt,
  type MechanicReceiptApi,
} from "./MechanicReceiptCard";

const attempt: AttemptReceipt = {
  kind: "attempt",
  summary: "Mara slips past the watch and lifts the ledger",
  ruling: "check",
  check: { ability: "dex", skill: "stealth", difficulty: "hard", dc: 15, total: 17, outcome: "success" },
  effects: ["The ledger changed hands", "Mara is now wanted by the harbor watch"],
  occurredAt: "2030-01-01T10:00:00.000Z",
};

function apiReturning(receipt: unknown): MechanicReceiptApi {
  return {
    getCampaignCommandReceipt: vi
      .fn()
      .mockResolvedValue({ receipt } as unknown as CampaignHistoryHttpPublicReceiptResponse),
  };
}

const links = [{ commandId: "command-1", proposalId: null, linkedAt: "2030-01-01T10:00:00.000Z" }];

describe("attempt receipt", () => {
  it("recognises only well-formed attempt payloads", () => {
    expect(isAttemptReceipt(attempt)).toBe(true);
    expect(isAttemptReceipt({ ...attempt, check: null })).toBe(true);
    expect(isAttemptReceipt({ ...attempt, check: { ability: "dex" } })).toBe(false);
    expect(isAttemptReceipt({ ...attempt, effects: [3] })).toBe(false);
    expect(isAttemptReceipt({ kind: "check" })).toBe(false);
    expect(isAttemptReceipt(null)).toBe(false);
  });

  it("renders the summary, ruling, check result and consequences", async () => {
    render(<MechanicReceiptCard campaignId="campaign" links={links} api={apiReturning(attempt)} />);
    expect(await screen.findByText(attempt.summary)).toBeTruthy();
    expect(screen.getByText("check")).toBeTruthy();
    expect(screen.getByText(/stealth \(dex\)/)).toBeTruthy();
    expect(screen.getByText(/total 17 vs DC 15/)).toBeTruthy();
    expect(screen.getByText("The ledger changed hands")).toBeTruthy();
    expect(screen.getByText("Mara is now wanted by the harbor watch")).toBeTruthy();
  });

  it("renders a dense line in compact surfaces without the check when there is none", async () => {
    render(
      <MechanicReceiptCard
        campaignId="campaign"
        links={links}
        api={apiReturning({ ...attempt, ruling: "conversation", check: null, effects: [] })}
        compact
      />,
    );
    expect(await screen.findByText(`Attempt · ${attempt.summary}`)).toBeTruthy();
  });

  it("shows a fallback for a malformed attempt payload instead of crashing the card", async () => {
    render(
      <MechanicReceiptCard
        campaignId="campaign"
        links={links}
        api={apiReturning({
          kind: "attempt",
          summary: "x",
          ruling: "check",
          check: { ability: "dex" },
          effects: [],
          occurredAt: "2030-01-01T10:00:00.000Z",
        })}
      />,
    );
    expect(await screen.findByText("Attempt details could not be displayed.")).toBeTruthy();
  });

  it("says what a narrow success is", async () => {
    const narrow = { ...attempt, check: { ...attempt.check!, outcome: "partial" } };
    render(<MechanicReceiptCard campaignId="campaign" links={links} api={apiReturning(narrow)} />);
    expect(await screen.findByText(/success at a cost/)).toBeTruthy();
  });
});
