import { useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from "react";
import type { TableView } from "@velvet/contracts";
import { useHeroStyle } from "./heroColors";
import { elsewhere, peopleHere, personLine, sentence, type Member } from "./panelWords";
import { useIntent } from "./intent/useIntent";
import type { Fresh } from "./useFreshPeople";
import { isWriting, partyByPlace, playedByOther, type OwnHeroes } from "./together/togetherWords";

/** The word "Hostile" says it too. */
export const HOSTILE = { "--hero": "var(--bad)" } as CSSProperties;

export function Token({ name }: { name: string }) {
  return (
    <span className="panel-token" aria-hidden="true">
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

/** A row that is a button only when pressing it does something. */
function Row({
  name,
  style,
  fresh,
  press,
  children,
  after,
}: {
  name: string;
  style?: CSSProperties;
  fresh?: Fresh;
  /** What makes the row a button. */
  press?: ComponentPropsWithoutRef<"button">;
  children?: ReactNode;
  after?: ReactNode;
}) {
  const words = (
    <>
      <Token name={name} />
      <span className="panel-words">
        <b>{name}</b>
        {children}
      </span>
    </>
  );
  return (
    <li className="panel-person" style={style} data-fresh={fresh}>
      {press ? (
        <button type="button" className="panel-row" {...press}>
          {words}
        </button>
      ) : (
        <span className="panel-row">{words}</span>
      )}
      {after}
    </li>
  );
}

const mark = (fresh: Fresh | undefined) =>
  fresh && <em className="panel-mark">{fresh === "arrived" ? "Just arrived" : "Changed"}</em>;

function Leaving() {
  return <em className="panel-leaving">Close to leaving</em>;
}

export function HereNow({
  view,
  marks,
  onPicked,
}: {
  view: TableView;
  marks: ReadonlyMap<string, Fresh>;
  onPicked?: () => void;
}) {
  const intent = useIntent();
  const people = peopleHere(view);
  if (!people.length) return null;
  return (
    <section className="panel-section" aria-label="Here now">
      <h3>Here now</h3>
      <ul>
        {people.map((person, index) => (
          <Row
            key={`${person.name}:${index}`}
            name={person.name}
            style={person.attitude === "hostile" ? HOSTILE : undefined}
            fresh={marks.get(person.name)}
            press={intent.plays ? intent.bind(intent.person(person.name), onPicked) : undefined}
          >
            <small>{personLine(person)}</small>
            {mark(marks.get(person.name))}
          </Row>
        ))}
      </ul>
    </section>
  );
}

function PartyMember({
  member,
  view,
  mine,
  onSay,
  onPicked,
}: {
  member: Member;
  view: TableView;
  mine: OwnHeroes;
  onSay: (words: string) => void;
  onPicked?: () => void;
}) {
  const intent = useIntent();
  const style = useHeroStyle(member.actorId);
  const away = elsewhere(member, view);
  const doing = member.acting
    ? "Acting now"
    : isWriting(member, view, mine)
      ? "Writing…"
      : (member.companion?.principles[0] ??
        (member.you ? "You" : playedByOther(member, view, mine) ? `Played by ${member.playedBy}` : null));
  const { health } = member;
  const healthWords = health && `Health ${health.current} of ${health.max}`;
  // Somebody elsewhere cannot be spoken to from here: pressing them says where they are.
  const press = away
    ? { onClick: () => onSay(`${member.name} is at ${away}.`) }
    : !member.you && intent.plays
      ? intent.bind(intent.person(member.name), onPicked)
      : undefined;
  return (
    <Row
      name={member.name}
      style={style}
      press={press}
      after={
        health && (
          <span
            className="panel-health"
            role="meter"
            aria-label={`${member.name}: health`}
            aria-valuemin={0}
            aria-valuemax={health.max}
            aria-valuenow={health.current}
            aria-valuetext={healthWords!}
            title={healthWords!}
          >
            <span>
              <i
                style={{ width: `${Math.max(0, Math.min(100, (health.current / Math.max(1, health.max)) * 100))}%` }}
              />
            </span>
          </span>
        )
      }
    >
      {doing && <small>{doing}</small>}
      {member.conditions.length > 0 && <small>{sentence(member.conditions.join(", "))}</small>}
      {away && <small>At {away}</small>}
      {member.companion?.feeling === "close to leaving" && <Leaving />}
      {member.companion?.feeling === "wary" && <small>Wary of you</small>}
    </Row>
  );
}

export function Party({
  view,
  onPicked,
  mine = null,
}: {
  view: TableView;
  onPicked?: () => void;
  /** The heroes a player plays (see OwnHeroes); null for an owner or GM. */
  mine?: OwnHeroes;
}) {
  const [said, setSaid] = useState("");
  if (!view.party.length) return null;
  // Played together and split up: each place has its own short list, the viewer's first.
  const groups = partyByPlace(view, mine);
  const list = (members: TableView["party"]) => (
    <ul>
      {members.map((member) => (
        <PartyMember key={member.actorId} member={member} view={view} mine={mine} onSay={setSaid} onPicked={onPicked} />
      ))}
    </ul>
  );
  return (
    <section className="panel-section" aria-label="Your party">
      <h3>Your party</h3>
      {groups
        ? groups.map((group) => (
            <div key={group.place ?? ""} className="panel-place-group" role="group" aria-label={group.label}>
              <h4 className="panel-place">{group.label}</h4>
              {list(group.members)}
            </div>
          ))
        : list(view.party)}
      <p className="panel-said" role="status">
        {said}
      </p>
    </section>
  );
}

export function Followers({
  view,
  marks,
  onPicked,
}: {
  view: TableView;
  marks: ReadonlyMap<string, Fresh>;
  onPicked?: () => void;
}) {
  const intent = useIntent();
  if (!view.followers.length) return null;
  return (
    <section className="panel-section" aria-label="Travelling with you">
      <h3>Travelling with you</h3>
      <ul>
        {view.followers.map((follower, index) => (
          <Row
            key={`${follower.name}:${index}`}
            name={follower.name}
            fresh={marks.get(follower.name)}
            press={intent.plays ? intent.bind(intent.person(follower.name), onPicked) : undefined}
          >
            {follower.feeling === "close to leaving" ? <Leaving /> : <small>{sentence(follower.feeling)}</small>}
            {follower.principles[0] && <small>{follower.principles[0]}</small>}
            {mark(marks.get(follower.name))}
          </Row>
        ))}
      </ul>
    </section>
  );
}
