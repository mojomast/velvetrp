/*
 * Development-only page for E2E tests of the sentence builder: the real input, story names, people and sheet entries
 * around a hero that needs no server. Vite's production build takes only index.html as input, so it never ships.
 *
 * Query: fight, theme=light|dark, bare (nobody here, nothing carried).
 */
import { StrictMode, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import "../theme/tokens.css";
import "../styles.css";
import "../components/rpg/play/adventureTable.css";
import "../components/rpg/play/storyTurn.css";
import { ConversationText } from "../components/rpg/play/ConversationText";
import { IntentProvider } from "../components/rpg/play/intent/IntentProvider";
import { PressableNames } from "../components/rpg/play/intent/StoryWords";
import { useIntent } from "../components/rpg/play/intent/useIntent";
import { useSentenceBuilder } from "../components/rpg/play/intent/useSentenceBuilder";
import { TableComposer } from "../components/rpg/play/TableComposer";
import { WREN, YARD, YARD_FIGHT } from "./intentFixtureData";

const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get("theme") ?? "light";
const HUES = new Map([
  ["wren", 262],
  ["orra", 20],
]);

function Things() {
  const intent = useIntent();
  return (
    <aside className="table-companion" aria-label="Beside the story">
      {YARD.here.map(({ name }) => (
        <button type="button" key={name} {...intent.bind(intent.person(name))}>
          {name}
        </button>
      ))}
      {[...WREN.weapons, ...WREN.magic!.spells, ...WREN.skills, ...WREN.things].map((entry) => (
        <button type="button" key={entry.name} {...intent.bind(entry)}>
          {entry.name}
        </button>
      ))}
    </aside>
  );
}

function Fixture() {
  const bare = query.has("bare");
  const [swordGone, setSwordGone] = useState(false);
  const [sent, setSent] = useState<{ words: string; references: unknown } | null>(null);
  const inputRef = useRef<HTMLElement>(null);
  const builder = useSentenceBuilder({
    campaignId: "fixture",
    sessionId: "fixture",
    actorId: "wren",
    sheet: bare ? null : swordGone ? { ...WREN, weapons: [] } : WREN,
    view: bare ? null : query.has("fight") ? YARD_FIGHT : YARD,
  });
  return (
    <IntentProvider builder={builder} ready hues={HUES}>
      <main className="adventure-table">
        <div className="table-layout">
          <section className="table-stage" aria-label="Adventure room">
            <section className="table-story">
              <div className="story-log">
                <div className="campaign-conversation-log">
                  <PressableNames stops>
                    <ConversationText
                      kind="narration"
                      text="The shortsword slips clean under Rennick Voss's hilt. Rennick swears, and Orra Staple laughs."
                    />
                  </PressableNames>
                </div>
              </div>
            </section>
            <div className="table-action">
              <TableComposer
                heroes={[{ actorId: "wren", name: "Wren Tallow" }]}
                heroId="wren"
                onHero={() => undefined}
                onSend={(words) => {
                  builder.rememberSent();
                  setSent({ words, references: builder.draft.sheetContext.map(({ reference }) => reference) });
                  builder.draft.clearDraft();
                }}
                blocked={null}
                inputRef={inputRef}
              />
              <output data-testid="sent">{sent && JSON.stringify(sent)}</output>
              <button type="button" onClick={() => setSwordGone(true)}>
                Lose the weapons
              </button>
            </div>
          </section>
          <Things />
        </div>
      </main>
    </IntentProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>,
);
