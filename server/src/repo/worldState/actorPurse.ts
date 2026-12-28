import type DatabaseDriver from "better-sqlite3";
import type { HarmSeverity } from "@velvet/contracts";

/** Share of maximum health, in percent, so a fall hurts a novice and a veteran alike. */
export const SEVERITY_PERCENT: Record<HarmSeverity, readonly [number, number]> = {
  minor: [5, 15],
  moderate: [15, 35],
  serious: [35, 65],
  deadly: [65, 120],
};

export interface ActorPurse {
  currencyCode: string;
  currency: string;
  minorPerMajor: number;
  /** Whole units the actor can pay with. */
  balance: number;
}

/** The actor's main wallet: the fullest one, or the campaign's first currency when they own none. */
export function actorPurse(db: DatabaseDriver.Database, campaignId: string, actorId: string): ActorPurse | null {
  const row = db
    .prepare(
      `SELECT reference.currency_code code,COALESCE(wallet.balance_minor,0) balance,definition.definition_json json
      FROM rpg_currency_references_v25 reference
      JOIN rpg_catalog_definitions definition ON definition.pack_id=reference.pack_id
        AND definition.pack_version=reference.pack_version AND definition.kind=reference.kind
        AND definition.definition_id=reference.definition_id
      LEFT JOIN rpg_wallets_v25 wallet ON wallet.campaign_id=reference.campaign_id
        AND wallet.currency_code=reference.currency_code AND wallet.actor_id=?
      WHERE reference.campaign_id=? ORDER BY balance DESC,reference.currency_code LIMIT 1`,
    )
    .get(actorId, campaignId) as { code: string; balance: number; json: string } | undefined;
  if (!row) return null;
  const { mechanics } = JSON.parse(row.json) as { mechanics?: { symbol?: string; minorPerMajor?: number } };
  const minorPerMajor = mechanics?.minorPerMajor ?? 1;
  return {
    currencyCode: row.code,
    currency: mechanics?.symbol ?? row.code,
    minorPerMajor,
    balance: Math.max(0, Math.floor(row.balance / minorPerMajor)),
  };
}

export const actorHealth = (
  db: DatabaseDriver.Database,
  campaignId: string,
  actorId: string,
): { current: number; max: number } | null =>
  (db
    .prepare("SELECT current,max FROM rpg_actor_resources WHERE campaign_id=? AND actor_id=? AND name='health'")
    .get(campaignId, actorId) as { current: number; max: number } | undefined) ?? null;
