import { useState } from "react";
import type {
  EconomyHttpCommandRequest,
  EconomyHttpCommandResponse,
  EconomyHttpNpcShopAssociationGetResponse,
  EconomyHttpShopGetResponse,
  EconomyHttpWalletGetResponse,
} from "@velvet/contracts";
import {
  ApiError,
  type FreeformShopHttpRequest,
  type FreeformShopHttpResponse,
  type FreeformShopNoneReason,
} from "../../../api";
import { ShopBrowser } from "../actor/ShopBrowser";
import { createClientId } from "../../../utils/clientId";

/** Narrow transport surface the panel needs; every method is the strict API wrapper. */
export interface MerchantVisitApi {
  visitMerchant: (
    campaignId: string,
    sessionId: string,
    actorId: string,
    input: FreeformShopHttpRequest,
  ) => Promise<FreeformShopHttpResponse>;
  /** Existing association read; `null` means "no shop yet", unexpected failures still throw. */
  getNpcShop: (
    campaignId: string,
    npcId: string,
  ) => Promise<EconomyHttpNpcShopAssociationGetResponse["association"] | null>;
  getShop: (campaignId: string, shopId: string) => Promise<EconomyHttpShopGetResponse>;
  getWallet: (campaignId: string, actorId: string) => Promise<EconomyHttpWalletGetResponse>;
  economyCommand: (
    campaignId: string,
    actorId: string,
    input: EconomyHttpCommandRequest,
  ) => Promise<EconomyHttpCommandResponse>;
}

export interface MerchantVisitPanelProps {
  campaignId: string;
  sessionId: string;
  /** The actor the visit is bound to: the GM's selected actor, or a controller's own actor. */
  actorId: string | null;
  /** Present cast members; the server decides which are merchants. */
  merchants: readonly { npcId: string; name: string }[];
  disabled?: boolean;
  api: MerchantVisitApi;
}

type Phase = "idle" | "visiting" | "ready" | "declined";
type Notice = { kind: "status" | "error"; text: string };

const economyKey = (kind: string) => `ui-merchant-${kind}-${createClientId()}`;

const declineText: Record<FreeformShopNoneReason, string> = {
  "no-merchant": "That person is not a merchant, so there is no shop to visit.",
  "merchant-not-public": "That merchant cannot trade with you yet, so there is no shop to visit.",
  "shop-already-exists": "That merchant already has a shop, and there is nothing new in it.",
  "no-compatible-item": "That merchant has nothing they can sell you.",
};

function failureNotice(error: unknown, operation: "visit" | "quote" | "purchase"): Notice {
  if (error instanceof ApiError) {
    if (error.status >= 500)
      return {
        kind: "error",
        text: `It is not clear whether the ${operation} went through. It was not tried again: reload the page before you go on.`,
      };
    if (error.status === 409)
      return {
        kind: "error",
        text: `Something changed first, such as the stock, your money or the time. Nothing was tried again: reload and try once more.`,
      };
    if (error.status === 400) return { kind: "error", text: `The ${operation} was not accepted. Nothing was changed.` };
    if (error.status === 403 || error.status === 404)
      return {
        kind: "error",
        text: `You cannot make this ${operation}. Nothing was changed.`,
      };
  }
  return { kind: "error", text: `The ${operation} could not be finished. It was not tried again.` };
}

/**
 * Explicit GM/controller action that asks the server to build or bind one closed,
 * catalog-bound shop for a chosen present NPC. It calls the free-form shop command
 * exactly once per click, then reads back the canonical shop projection so the
 * existing `ShopBrowser` can surface stock and prices and route a purchase through
 * the existing economy command. Nothing here fires on mount or navigation, and no
 * write is ever retried automatically.
 */
export function MerchantVisitPanel({
  campaignId,
  sessionId,
  actorId,
  merchants,
  disabled = false,
  api,
}: MerchantVisitPanelProps) {
  const [selected, setSelected] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [shopId, setShopId] = useState("");
  const [shop, setShop] = useState<EconomyHttpShopGetResponse | null>(null);
  const [wallet, setWallet] = useState<EconomyHttpWalletGetResponse | null>(null);
  const [quote, setQuote] = useState<
    Extract<EconomyHttpCommandResponse, { type: "request_purchase_quote" }>["quote"] | null
  >(null);

  const blocked = disabled || !actorId || busy;

  async function visit() {
    if (blocked || !actorId || !selected) return;
    setBusy(true);
    setNotice(null);
    setShop(null);
    setWallet(null);
    setQuote(null);
    setShopId("");
    setPhase("visiting");
    try {
      // Prefer the authoritative association read: a merchant that already has a
      // shop must be reopened from the server, never re-materialized.
      const existing = await api.getNpcShop(campaignId, selected);
      if (existing) {
        const [nextWallet, nextShop] = await Promise.all([
          api.getWallet(campaignId, actorId),
          api.getShop(campaignId, existing.shopId),
        ]);
        setWallet(nextWallet);
        setShop(nextShop);
        setShopId(existing.shopId);
        setPhase("ready");
        setNotice({
          kind: "status",
          text: `${nextShop.shop.name} is already open for ${existing.vendorLabel}. Here is what they have.`,
        });
        return;
      }
      const response = await api.visitMerchant(campaignId, sessionId, actorId, { merchantNpcId: selected });
      const materialization = response.materialization;
      if (materialization?.status !== "materialized") {
        const reason =
          materialization?.reason ??
          (response.classification.intent === "none" ? response.classification.reason : "no-compatible-item");
        setPhase("declined");
        setNotice({ kind: "status", text: declineText[reason] });
        return;
      }
      // Read the canonical shop projection: stock, quantities and exact pinned
      // price currencies all come from the server, never from this client.
      const [nextWallet, nextShop] = await Promise.all([
        api.getWallet(campaignId, actorId),
        api.getShop(campaignId, materialization.shopId),
      ]);
      setWallet(nextWallet);
      setShop(nextShop);
      setShopId(materialization.shopId);
      setPhase("ready");
      setNotice({
        kind: "status",
        text: `${nextShop.shop.name} is open. Ask for a price before you buy.`,
      });
    } catch (error) {
      setPhase("declined");
      setNotice(failureNotice(error, "visit"));
    } finally {
      setBusy(false);
    }
  }

  async function quoteItem(id: string, item: EconomyHttpShopGetResponse["stock"][number]["item"], quantity: number) {
    if (blocked || !actorId || !wallet) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await api.economyCommand(campaignId, actorId, {
        type: "request_purchase_quote",
        shopId: id,
        item,
        quantity,
        expectedRevision: wallet.revision,
        idempotencyKey: economyKey("quote"),
      });
      if (response.type !== "request_purchase_quote") throw new Error("Unexpected economy response");
      setQuote(response.quote);
      setNotice({ kind: "status", text: "Here is the price. Confirm the total to buy it." });
      // A quote advances the actor revision; refresh it before a follow-up purchase.
      try {
        setWallet(await api.getWallet(campaignId, actorId));
      } catch {
        /* the purchase re-reads state server-side */
      }
    } catch (error) {
      setNotice(failureNotice(error, "quote"));
    } finally {
      setBusy(false);
    }
  }

  async function purchase(quoteId: string) {
    if (blocked || !actorId || !wallet) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await api.economyCommand(campaignId, actorId, {
        type: "purchase_from_shop",
        quoteId,
        expectedRevision: wallet.revision,
        idempotencyKey: economyKey("purchase"),
      });
      if (response.type !== "purchase_from_shop") throw new Error("Unexpected economy response");
      setQuote(null);
      setNotice({
        kind: "status",
        text: "Bought. Your purse and the shop are being brought up to date.",
      });
      try {
        const [nextWallet, nextShop] = await Promise.all([
          api.getWallet(campaignId, actorId),
          api.getShop(campaignId, shopId),
        ]);
        setWallet(nextWallet);
        setShop(nextShop);
      } catch {
        /* the confirmed response already settled the purchase */
      }
    } catch (error) {
      setNotice(failureNotice(error, "purchase"));
    } finally {
      setBusy(false);
    }
  }

  const hasMerchants = merchants.length > 0;
  return (
    <section className="actor-section merchant-visit" aria-labelledby="merchant-visit-heading">
      <div className="actor-section-heading">
        <h2 id="merchant-visit-heading">Visit a merchant</h2>
      </div>
      <p className="actor-help">Choose a merchant who is here. What they sell, and for how much, is up to the game.</p>
      <label className="field">
        Merchant to visit
        <select
          aria-label="Merchant to visit"
          value={selected}
          onChange={(event) => {
            setSelected(event.target.value);
            setNotice(null);
          }}
        >
          <option value="">Choose a merchant</option>
          {merchants.map((npc) => (
            <option key={npc.npcId} value={npc.npcId}>
              Visit {npc.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="primary"
        disabled={blocked || !hasMerchants || !selected}
        onClick={() => void visit()}
      >
        {phase === "visiting" ? "Visiting…" : "Visit merchant"}
      </button>
      {!hasMerchants && <p className="actor-help">There is nobody here to visit.</p>}
      {notice && <p role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>}
      {phase === "ready" && wallet && shop && (
        <ShopBrowser
          wallet={wallet}
          shop={shop}
          shopId={shopId}
          quote={quote}
          currencies={new Map()}
          disabled={blocked}
          showKnownShopForm={false}
          itemLabel={(item) => item.definitionId}
          onLoadShop={() => undefined}
          onQuote={(id, item, quantity) => void quoteItem(id, item, quantity)}
          onPurchase={(id) => void purchase(id)}
        />
      )}
    </section>
  );
}
