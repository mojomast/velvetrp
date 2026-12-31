import { useState, type CSSProperties, type ReactNode } from "react";
import type { TableView } from "@velvet/contracts";
import { hueColor } from "./ConversationText";
import { useHeroStyle } from "./heroColors";
import { elsewhere, peopleHere, personLine, pickOf, sentence, type Member, type PanelPick } from "./panelWords";
import type { Fresh } from "./useFreshPeople";

/** A warm red that reads in both themes. The words "Hostile" say it too. */
const HOSTILE = { "--hero": `light-dark(${hueColor(8, true)}, ${hueColor(8)})` } as CSSProperties;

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
  onPress,
  children,
  after,
}: {
  name: string;
  style?: CSSProperties;
  fresh?: Fresh;
  onPress?: () => void;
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
      {onPress ? (
        <button type="button" className="panel-row" onClick={onPress}>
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
  onPick,
}: {
  view: TableView;
  marks: ReadonlyMap<string, Fresh>;
  onPick?: (reference: PanelPick) => void;
}) {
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
            onPress={onPick && (() => onPick(pickOf(person.name)))}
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
  onSay,
  onPick,
}: {
  member: Member;
  view: TableView;
  onSay: (words: string) => void;
  onPick?: (reference: PanelPick) => void;
}) {
  const style = useHeroStyle(member.actorId);
  const away = elsewhere(member, view);
  const me = view.party.find((entry) => entry.you)?.playedBy;
  const doing = member.acting
    ? "Acting now"
    : (member.companion?.principles[0] ??
      (member.you ? "You" : member.playedBy && member.playedBy !== me ? `Played by ${member.playedBy}` : null));
  const { health } = member;
  const healthWords = health && `Health ${health.current} of ${health.max}`;
  // Somebody elsewhere cannot be spoken to from here: pressing them says where they are.
  const onPress = away
    ? () => onSay(`${member.name} is at ${away}.`)
    : !member.you && onPick
      ? () => onPick(pickOf(member.name))
      : undefined;
  return (
    <Row
      name={member.name}
      style={style}
      onPress={onPress}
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

export function Party({ view, onPick }: { view: TableView; onPick?: (reference: PanelPick) => void }) {
  const [said, setSaid] = useState("");
  if (!view.party.length) return null;
  return (
    <section className="panel-section" aria-label="Your party">
      <h3>Your party</h3>
      <ul>
        {view.party.map((member) => (
          <PartyMember key={member.actorId} member={member} view={view} onSay={setSaid} onPick={onPick} />
        ))}
      </ul>
      <p className="panel-said" role="status">
        {said}
      </p>
    </section>
  );
}

export function Followers({
  view,
  marks,
  onPick,
}: {
  view: TableView;
  marks: ReadonlyMap<string, Fresh>;
  onPick?: (reference: PanelPick) => void;
}) {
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
            onPress={onPick && (() => onPick(pickOf(follower.name)))}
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
