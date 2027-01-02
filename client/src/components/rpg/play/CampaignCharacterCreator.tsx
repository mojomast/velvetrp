import { useEffect, useState } from "react";
import { ApiError, listCharacters } from "../../../api";
import { createClientId } from "../../../utils/clientId";
import type { CharacterBuilderApi } from "../character/CharacterBuilderPage";
import { StudioContainer } from "../character/studio/StudioContainer";
import { withStudioExtras, type StudioExtras } from "../character/studio/studioApi";
import { addCampaignRoomParticipant } from "../overview/activationApi";

export interface CampaignCharacterCreatorProps {
  campaignId: string;
  sessionId: string;
  /** The builder's calls; the studio's own (resume list, preview, presets, guide) default to the real ones. */
  builderApi: CharacterBuilderApi & Partial<StudioExtras>;
  /** Reads the current campaign administration revision that guards the join. */
  expectedRevision: () => Promise<number>;
  onJoined?: (actorId: string) => void | Promise<void>;
  /** Kept for callers; the studio's finished screen goes back to the game instead. */
  onOpenCharacter?: (campaignCharacterId: string) => void;
  onExit: () => void;
  /** Optional: how a player who just joined brings the finished hero into the room, instead of the GM's roster join. */
  join?: (campaignCharacterId: string) => Promise<{ actorId: string }>;
}

/**
 * Builds and finalizes a character from inside the play surface. Finalization
 * is followed by one revision-bound join so the new character is immediately a
 * participant of the current room; neither step is retried automatically.
 */
export function CampaignCharacterCreator({
  campaignId,
  sessionId,
  builderApi,
  expectedRevision,
  onJoined,
  onExit,
  join,
}: CampaignCharacterCreatorProps) {
  const [personas, setPersonas] = useState<Array<{ id: string; name: string }> | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  /** A player who just joined may not make characters in this game: they can still play a free hero. */
  const [notOpen, setNotOpen] = useState(false);
  const joining = Boolean(join);

  useEffect(() => {
    let active = true;
    void listCharacters()
      .then(({ characters }) => {
        if (active) setPersonas(characters.map((character) => ({ id: character.id, name: character.name })));
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setPersonas([]);
        if (!joining) {
          setError("Your saved characters could not be loaded. Close this and open it again.");
          return;
        }
        // Somebody who has just joined has nothing saved yet: with no list, they make a new character straight away.
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) setNotOpen(true);
        else setNotice("Your saved characters couldn’t be looked up just now, so start a new one below.");
      });
    return () => {
      active = false;
    };
  }, [joining]);

  const api = withStudioExtras({
    ...builderApi,
    finalize: async (id, draftId, input) => {
      const result = await builderApi.finalize(id, draftId, input);
      if (join) {
        try {
          const seat = await join(result.character.id);
          setError("");
          await onJoined?.(seat.actorId);
        } catch {
          setNotice("");
          setError("Your hero is ready, but couldn’t join the room just now. Close this to try again.");
        }
        return result;
      }
      try {
        const revision = await expectedRevision();
        const joined = await addCampaignRoomParticipant(campaignId, sessionId, {
          campaignCharacterId: result.character.id,
          expectedRevision: revision,
          idempotencyKey: `join-ui-${createClientId()}`,
        });
        setError("");
        setNotice(`Joined this room in position ${joined.position + 1}.`);
        await onJoined?.(joined.actorId);
      } catch {
        setNotice("");
        setError(
          "The character was finalized, but the room join was not confirmed. Open the campaign roster and add the character again; the finalized sheet is preserved.",
        );
      }
      return result;
    },
  });

  if (notOpen)
    return (
      <div className="campaign-character-creator">
        <p role="alert">
          Making your own hero isn’t open to you in this game yet. Pick one of the free heroes, or ask whoever runs the
          game.
        </p>
        <button type="button" className="primary" onClick={onExit}>
          Back to the free heroes
        </button>
      </div>
    );
  if (!personas)
    return (
      <div className="campaign-character-creator">
        {error ? <p role="alert">{error}</p> : <p role="status">Loading your saved characters…</p>}
      </div>
    );
  return (
    <div className="campaign-character-creator">
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <StudioContainer
        campaignId={campaignId}
        personas={personas}
        api={api}
        onExit={onExit}
        exitLabel="Back to the game"
        onDone={onExit}
      />
    </div>
  );
}
