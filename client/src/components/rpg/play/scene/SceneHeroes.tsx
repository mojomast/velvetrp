import { callName, listed } from "../playWords";
import { useHeroStyle } from "../heroColors";
import "./sceneHeroes.css";

export interface SceneHero {
  actorId: string;
  name: string;
  /** Null while nobody knows. */
  place: string | null;
}

/** More tokens than this crowd the picture; the rest are counted. */
const SHOWN = 6;

/** Who stands in this place, and who is somewhere else. A hero whose place is not known is in neither. */
export function whereHeroes(heroes: readonly SceneHero[], place: string | null) {
  const here = heroes.filter((hero) => hero.place !== null && hero.place === place);
  const away = heroes.filter(
    (hero): hero is SceneHero & { place: string } => hero.place !== null && hero.place !== place,
  );
  return { here, away };
}

/** "Rolling Furnace, late afternoon. Orra and Tessel are here." */
export function sceneLabel(place: string | null, words: string | null, heroes: readonly SceneHero[]): string {
  const { here } = whereHeroes(heroes, place);
  const names = listed(here.map((hero) => callName(hero.name)));
  const scene = [place, words].filter(Boolean).join(", ") || "The scene";
  return `${scene}.${names ? ` ${names} ${here.length > 1 ? "are" : "is"} here.` : ""}`;
}

function Token({ hero }: { hero: SceneHero }) {
  return (
    <li style={useHeroStyle(hero.actorId)} title={hero.name}>
      <span aria-hidden="true">{[...callName(hero.name)][0]?.toUpperCase()}</span>
    </li>
  );
}

/** The heroes as small tokens on the ground of the picture. The picture's label already names them. */
export function SceneHeroes({ heroes, place }: { heroes: readonly SceneHero[]; place: string | null }) {
  const { here, away } = whereHeroes(heroes, place);
  if (!here.length && !away.length) return null;
  const extra = here.length - SHOWN;
  // Those who share a place share a line, so that a scattered party stays readable.
  const places = [...new Set(away.map((hero) => hero.place))];
  return (
    <div className="scene-heroes">
      {places.length > 0 && (
        <ul className="scene-heroes-away" aria-label="Heroes elsewhere">
          {places.slice(0, 2).map((other) => (
            <li key={other}>
              {`${listed(away.filter((hero) => hero.place === other).map((hero) => callName(hero.name)))}, at ${other}`}
            </li>
          ))}
        </ul>
      )}
      {here.length > 0 && (
        <ul className="scene-heroes-here" aria-hidden="true">
          {here.slice(0, extra > 0 ? SHOWN - 1 : SHOWN).map((hero) => (
            <Token key={hero.actorId} hero={hero} />
          ))}
          {extra > 0 && (
            <li>
              <span>+{extra + 1}</span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
