import type { TableView } from "@velvet/contracts";
import { fightWords } from "./panelWords";

function Pips({ done, of }: { done: number; of: number }) {
  // One step alone is not progress worth drawing; the words say it.
  if (of < 2 || of > 12) return null;
  return (
    <span className="panel-pips" aria-hidden="true">
      {Array.from({ length: of }, (_, index) => (
        <i key={index} data-done={index < done} />
      ))}
    </span>
  );
}

export function FightCard({ fight }: { fight: TableView["fight"] }) {
  if (!fight) return null;
  const { title, detail } = fightWords(fight);
  const { goal } = fight;
  return (
    <section className="panel-fight" aria-label="The fight">
      <b>{title}</b>
      <span>
        {detail}
        {goal && !/\bround\b/i.test(detail) && `, round ${fight.round}`}
      </span>
      {goal && <Pips done={goal.done} of={goal.of} />}
    </section>
  );
}

export function Aims({ aims }: { aims: TableView["aims"] }) {
  if (!aims.length) return null;
  return (
    <section className="panel-section" aria-label="Your aims">
      <h3>Your aims</h3>
      {aims.map((aim, index) =>
        aim.steps.length ? (
          <details className="panel-aim" key={aim.title} open={index === 0}>
            <summary>{aim.title}</summary>
            <ul>
              {aim.steps.map((step) => (
                <li key={step.text} data-done={step.done}>
                  <span className="sr-only">{step.done ? "Done: " : "To do: "}</span>
                  {step.text}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <p className="panel-aim" key={aim.title}>
            {aim.title}
          </p>
        ),
      )}
    </section>
  );
}

export function Clocks({ clocks }: { clocks: TableView["clocks"] }) {
  if (!clocks.length) return null;
  return (
    <section className="panel-section" aria-label="Something is coming">
      <h3>Something is coming</h3>
      <ul>
        {clocks.map((clock, index) => (
          <li className="panel-clock" key={`${clock.name}:${index}`}>
            <span>{clock.name}</span>
            <small>
              {clock.filled} of {clock.segments}
            </small>
            <Pips done={clock.filled} of={clock.segments} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Wanted({ wanted }: { wanted: TableView["wanted"] }) {
  if (!wanted.length) return null;
  return (
    <section className="panel-wanted" aria-label="Wanted">
      {wanted.map((entry) => (
        <p key={entry.around}>
          <b>
            Wanted around {entry.around} for {entry.crimes}.
          </b>{" "}
          The fine is {entry.fine}
          {entry.currency ? ` ${entry.currency}` : ""}.
        </p>
      ))}
    </section>
  );
}
