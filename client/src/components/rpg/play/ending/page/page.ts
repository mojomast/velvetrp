/**
 * The saved replay itself. It runs on its own in a file on somebody's disk: no framework, no address to ask, and every
 * word is set as text, never as markup.
 */
import { hourAt, hourOfClock, sceneTint, skyColors, stepHour } from "../../scene/hours";
import { css } from "../../scene/math";
import { paintScene } from "../../scene/paint";
import type { PageStory, PageTurn } from "./data";

const story = JSON.parse(document.getElementById("story")!.textContent!) as PageStory;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const NO_CLOCK = 14;
const OUTCOMES = { success: "It works", partial: "It works, at a price", failure: "It goes wrong" };

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  set: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  for (const [name, value] of Object.entries(set)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "onclick") made.onclick = value as () => void;
    else if (name.startsWith("--")) made.style.setProperty(name, String(value));
    else made.setAttribute(name, value === true ? "" : String(value));
  }
  made.append(...children.filter((child): child is Node | string => Boolean(child)));
  return made;
}
function svg(tag: string, set: Record<string, string | number>, ...children: (Node | string)[]): SVGElement {
  const made = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(set)) made.setAttribute(name, String(value));
  made.append(...children);
  return made;
}
const colour = (hero: number) => `var(--hero-${story.heroes[hero]?.color ?? 1})`;
const token = (hero: number) =>
  el("span", { class: "token", "--hero": colour(hero), "aria-hidden": "true" }, story.heroes[hero]!.letter);
const whenOf = (turn: PageTurn) => (turn.time ? `Day ${turn.time.day}, ${turn.time.words}` : "");
/** Paragraphs of a telling; *so* is said with weight. */
const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/u)
    .filter((part) => part.trim())
    .map((part) =>
      el(
        "p",
        {},
        ...part
          .split(/(\*[^*\n]+\*)/u)
          .map((piece) => (/^\*[^*]+\*$/u.test(piece) ? el("em", {}, piece.slice(1, -1)) : piece)),
      ),
    );

const last = story.turns.length - 1;
const key = new Set([0, last, ...story.moments.map((moment) => moment.turn)]);
/** In a short story every turn counts. */
let everything = story.turns.length < 12;
let now = 0;
let playing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let speed = 1;

// The picture

const picture = el("div", { class: "picture", role: "img" });
const placeName = el("h2", {});
const when = el("p", { class: "when" });
const painted = new Map<string, HTMLCanvasElement>();
let wanted = "";

/** Where the turn takes place: the last known place of whoever acts. */
function placeAt(index: number): number | null {
  for (let at = index; at >= 0; at -= 1) {
    const turn = story.turns[at]!;
    const place = turn.heroes[turn.hero]?.[0];
    if (place !== null && place !== undefined) return place;
  }
  return null;
}
function orderAt(index: number) {
  const at = placeAt(index);
  const time = story.turns[index]?.time;
  const hour = stepHour(time ? hourOfClock(time.clock) : NO_CLOCK);
  const place = at === null ? null : story.places[at]!;
  const width = Math.max(360, Math.round(picture.clientWidth));
  const height = Math.round(picture.clientHeight);
  return {
    place,
    hour,
    key: [at, hour, width, height, hour < 5.5 || hour > 20 ? (time?.day ?? 1) % 28 : 0].join("|"),
    spec: place && {
      place: place.name,
      look: place.look,
      hour,
      day: hour < 5.5 || hour > 20 ? (time?.day ?? 1) % 28 : 0,
      width: Math.min(2560, width),
      height,
      density: Math.min(1.5, devicePixelRatio || 1),
      details: place.details,
    },
  };
}
const makeCanvas = (width: number, height: number) => {
  const made = document.createElement("canvas");
  made.width = width;
  made.height = height;
  return made;
};
/** Paints a little at a time, so that the page never stands still; gives up as soon as `needed` says no. */
async function paint(order: ReturnType<typeof orderAt>, needed: () => boolean): Promise<HTMLCanvasElement | null> {
  const known = painted.get(order.key);
  if (known || !order.spec) return known ?? null;
  const canvas = document.createElement("canvas");
  try {
    const steps = paintScene(canvas, order.spec, makeCanvas);
    for (let done = false; !done;) {
      await new Promise((go) => setTimeout(go, 4));
      if (!needed()) return null;
      const until = performance.now() + 9;
      while (!done && performance.now() < until) done = Boolean(steps.next().done);
    }
  } catch {
    // A browser that cannot paint keeps the plain sky.
    return null;
  }
  painted.set(order.key, canvas);
  if (painted.size > 8) painted.delete(painted.keys().next().value!);
  return canvas;
}
function hang(canvas: HTMLCanvasElement) {
  if (canvas === picture.lastElementChild) return;
  picture.append(canvas);
  while (picture.childElementCount > 2) picture.firstElementChild!.remove();
  if (!still) canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: "ease-out" });
}
async function showScene(index: number) {
  const order = orderAt(index);
  const turn = story.turns[index]!;
  placeName.textContent = order.place?.name ?? "";
  when.textContent = whenOf(turn);
  picture.setAttribute("aria-label", [order.place?.name, turn.time?.words].filter(Boolean).join(", ") || "The scene");
  const hour = hourAt(order.hour);
  const [top, middle, low] = skyColors(hour).map((color) => css(color));
  picture.style.background = `linear-gradient(${top}, ${middle} 45%, ${low} 75%, ${css(hour.shade)})`;
  if (order.place) document.documentElement.style.setProperty("--scene-tint", sceneTint(order.place.look, order.hour));
  if (wanted === order.key) return;
  wanted = order.key;
  const canvas = await paint(order, () => wanted === order.key);
  if (canvas && wanted === order.key) hang(canvas);
  // The next picture is made ready while this one is looked at.
  const next = following(index);
  if (canvas && playing && next >= 0) void paint(orderAt(next), () => wanted === order.key);
}

// The road: every place of the story in the order it was reached, with the heroes where they are

const stops = [...new Set(story.turns.flatMap((turn) => turn.heroes.flatMap(([place]) => place ?? [])))];
const road = stops.length > 1 ? el("div", { class: "road" }) : null;
const roadLine = el("ol", {});
const travellers = story.heroes.map((_, hero) => token(hero));
if (road) {
  roadLine.append(...stops.map((place) => el("li", {}, el("i", {}), story.places[place]!.name)));
  road.append(el("div", { class: "road-track" }, roadLine, ...travellers));
}
function showRoad(turn: PageTurn) {
  if (!road) return;
  const marks = [...roadLine.children] as HTMLElement[];
  const crowd = new Map<number, number[]>();
  turn.heroes.forEach(([place], hero) => {
    travellers[hero]!.hidden = place === null;
    if (place !== null) crowd.set(place, [...(crowd.get(place) ?? []), hero]);
  });
  const near = road.clientWidth < 600 ? 18 : 26;
  for (const [place, heroes] of crowd) {
    const mark = marks[stops.indexOf(place)]!;
    const middle = mark.offsetLeft + mark.offsetWidth / 2;
    heroes.forEach((hero, index) => {
      travellers[hero]!.style.transform = `translateX(${middle - 15 + (index - (heroes.length - 1) / 2) * near}px)`;
    });
  }
  marks.forEach((mark, index) => mark.toggleAttribute("data-here", crowd.has(stops[index]!)));
  const at = placeAt(now);
  const mark = at === null ? null : marks[stops.indexOf(at)];
  if (mark)
    road.scrollTo({
      left: mark.offsetLeft + mark.offsetWidth / 2 - road.clientWidth / 2,
      behavior: still ? "auto" : "smooth",
    });
}

// The party

const cards = story.heroes.map((hero, index) =>
  el(
    "li",
    { "--hero": colour(index) },
    token(index),
    el("b", {}, hero.name),
    el("small", {}),
    el("span", { class: "health" }, el("i", {})),
  ),
);
function showParty(turn: PageTurn) {
  turn.heroes.forEach(([, health, most], hero) => {
    const card = cards[hero]!;
    card.toggleAttribute("data-acting", hero === turn.hero);
    card.querySelector("small")!.textContent = health === null ? "" : `${health} of ${most}`;
    const bar = card.querySelector<HTMLElement>(".health")!;
    bar.hidden = health === null;
    (bar.firstElementChild as HTMLElement).style.width = `${most ? (100 * (health ?? 0)) / most : 0}%`;
  });
}

// The turn

const turnBox = el("section", { class: "turn", "aria-live": "polite", "aria-label": "The turn", tabindex: -1 });
function die(roll: NonNullable<PageTurn["roll"]>, fresh: boolean) {
  return el(
    "div",
    { class: "roll", "data-outcome": roll.outcome, "data-fresh": fresh },
    svg(
      "svg",
      { viewBox: "0 0 64 64", "aria-hidden": "true" },
      svg("path", { d: "M32 2 58 17v30L32 62 6 47V17Z" }),
      svg("text", { x: 32, y: 41, "text-anchor": "middle" }, String(roll.total)),
    ),
    el("p", {}, el("b", {}, OUTCOMES[roll.outcome]), `${roll.skill}: rolled ${roll.total}, needed ${roll.needed}`),
  );
}
function showTurn(turn: PageTurn, fresh: boolean) {
  turnBox.style.setProperty("--hero", colour(turn.hero));
  turnBox.replaceChildren(
    el("h3", {}, story.heroes[turn.hero]!.name),
    el("blockquote", {}, ...paragraphs(turn.say)),
    ...(turn.roll ? [die(turn.roll, fresh)] : []),
    el("div", { class: "told", "data-fresh": fresh }, ...paragraphs(turn.told)),
  );
}

// The fight

const fightBox = el("section", { class: "fight", "aria-label": "The fight" });
const GROUND: Record<string, string> = {
  "#": "wall",
  d: "door",
  w: "water",
  r: "rubble",
  s: "sand",
  g: "grass",
  t: "stone",
};
function board(fight: NonNullable<PageTurn["fight"]>): SVGElement | null {
  const rows = story.maps.find((map) => map.fight === fight.id)?.rows;
  if (!rows?.length) return null;
  const squares = rows.flatMap((row, y) =>
    [...row].flatMap((ground, x) =>
      ground === " "
        ? []
        : [
            svg("rect", {
              x: x * 20 + 0.5,
              y: y * 20 + 0.5,
              width: 19,
              height: 19,
              rx: 2,
              class: GROUND[ground] ?? "floor",
            }),
          ],
    ),
  );
  const people = fight.units.flatMap((unit) => {
    if (!unit.at) return [];
    const [x, y] = [unit.at[0] * 20 + 10, unit.at[1] * 20 + 10];
    const mark = svg("g", { class: unit.foe ? "foe" : "friend", opacity: unit.out ? 0.5 : 1 });
    if (unit.hero !== null) mark.style.setProperty("--hero", colour(unit.hero));
    mark.append(
      unit.foe ? svg("path", { d: `M${x} ${y - 11}l11 11-11 11-11-11z` }) : svg("circle", { cx: x, cy: y, r: 9.5 }),
      svg("text", { x, y: y + 4, "text-anchor": "middle" }, [...unit.name][0]!.toUpperCase()),
    );
    return [mark];
  });
  return svg(
    "svg",
    { viewBox: `0 0 ${rows[0]!.length * 20} ${rows.length * 20}`, role: "img", "aria-label": "Map of the fight" },
    ...squares,
    ...people,
  );
}
function showFight(turn: PageTurn) {
  const { fight } = turn;
  fightBox.hidden = !fight;
  if (!fight) return;
  const map = board(fight);
  fightBox.replaceChildren(
    el("h2", {}, fight.over ? "The fight is over" : `A fight, round ${fight.round}`),
    ...(map ? [map] : []),
    el(
      "ul",
      {},
      ...fight.units.map((unit) =>
        el(
          "li",
          { "data-out": unit.out, "--hero": unit.hero === null ? null : colour(unit.hero) },
          el("b", {}, unit.name),
          el("span", {}, unit.state),
        ),
      ),
    ),
  );
}

// What the world remembers

const memory = el("ul", { tabindex: 0, "aria-label": "What has happened so far" });
const TIME_PASSES = /^\d+ minutes? pass(?:es)?$/u;
function showMemory(fresh: boolean) {
  const items: Node[] = [];
  for (let at = now; at >= 0 && items.length < 80; at -= 1) {
    const turn = story.turns[at]!;
    turn.changes
      .filter((change) => !TIME_PASSES.test(change))
      .forEach((change, line) =>
        items.push(
          el(
            "li",
            { "data-new": at === now, "data-fresh": at === now && fresh },
            line === 0 &&
              el("small", {}, [story.heroes[turn.hero]!.name, whenOf(turn).toLowerCase()].filter(Boolean).join(", ")),
            change,
          ),
        ),
      );
  }
  memory.replaceChildren(...(items.length ? items : [el("li", {}, "Nothing yet.")]));
  memory.scrollTop = 0;
}

// Playing

const play = el("button", { class: "play", type: "button", onclick: () => (playing ? pause() : start()) });
const back = el("button", { type: "button", "aria-label": "Turn before", onclick: () => step(-1) }, "Back");
const forth = el("button", { type: "button", "aria-label": "Next turn", onclick: () => step(1) }, "Next");
const seek = el("input", { type: "range", min: 0, max: last, value: 0, "aria-label": "Turn" });
const where = el("span", { class: "where" });
const mode = el("button", {
  type: "button",
  onclick: () => {
    everything = !everything;
    nameButtons();
    if (playing) wait();
  },
});
const SPEEDS: [number, string][] = [
  [1, "Normal speed"],
  [2, "Fast"],
  [0.6, "Slow"],
];
const pace = el(
  "button",
  {
    type: "button",
    onclick: () => {
      const next = SPEEDS[(SPEEDS.findIndex(([value]) => value === speed) + 1) % SPEEDS.length]!;
      speed = next[0];
      pace.textContent = next[1];
      if (playing) wait();
    },
  },
  "Normal speed",
);
const chapters = story.chapters.map(({ title, turn }) =>
  el("button", { type: "button", onclick: () => jump(turn) }, title),
);

function following(index: number): number {
  if (index >= last) return -1;
  if (everything) return index + 1;
  for (let next = index + 1; next <= last; next += 1) if (key.has(next)) return next;
  return -1;
}
function nameButtons() {
  play.textContent = playing ? "Pause" : now >= last ? "Play again" : "Play";
  mode.textContent = everything ? "Play highlights" : "Play every turn";
  mode.hidden = key.size >= story.turns.length || key.size < 3;
}
function wait() {
  clearTimeout(timer);
  const next = following(now);
  if (next < 0) {
    timer = setTimeout(pause, 2500);
    return;
  }
  const turn = story.turns[now]!;
  const words = `${turn.say} ${turn.told}`.split(/\s+/u).length;
  timer = setTimeout(() => show(next, true), (2200 + words * 205) / speed);
}
function pause() {
  playing = false;
  clearTimeout(timer);
  nameButtons();
}
function start() {
  playing = true;
  show(now >= last ? 0 : now, true);
}
function step(by: number) {
  pause();
  show(now + by, true);
}
function jump(turn: number) {
  pause();
  show(turn, true);
}
function show(index: number, fresh: boolean) {
  now = Math.max(0, Math.min(last, index));
  const turn = story.turns[now]!;
  const moving = fresh && !still;
  void showScene(now);
  showRoad(turn);
  showParty(turn);
  showTurn(turn, moving);
  showFight(turn);
  showMemory(moving);
  seek.value = String(now);
  seek.style.setProperty("--at", `${last ? (100 * now) / last : 100}%`);
  seek.setAttribute("aria-valuetext", `Turn ${now + 1} of ${last + 1}`);
  where.textContent = `${now + 1} of ${last + 1}`;
  back.disabled = now === 0;
  forth.disabled = now === last;
  const here = story.chapters.reduce((found, chapter, at) => (chapter.turn <= now ? at : found), 0);
  chapters.forEach((button, at) => {
    button.setAttribute("aria-current", String(at === here));
    const row = button.parentElement!;
    if (at === here && fresh)
      row.scrollTo({ left: button.offsetLeft - row.offsetLeft - 40, behavior: still ? "auto" : "smooth" });
  });
  nameButtons();
  if (playing) wait();
  if (!fresh) return;
  // A new turn begins at its beginning, wherever the last one was read to.
  const top = turnBox.getBoundingClientRect().top;
  if (top < 0 || top > innerHeight * 0.7)
    scrollBy({ top: top - innerHeight * 0.12, behavior: still ? "auto" : "smooth" });
}
seek.oninput = () => jump(Number(seek.value));
addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest("input, summary, ul")) return;
  if (event.key === "ArrowRight") step(1);
  else if (event.key === "ArrowLeft") step(-1);
  else if (event.key === " " && !(event.target as Element).closest("button")) {
    event.preventDefault();
    if (playing) pause();
    else start();
  }
});
let resized: ReturnType<typeof setTimeout> | undefined;
addEventListener("resize", () => {
  clearTimeout(resized);
  resized = setTimeout(() => {
    void showScene(now);
    showRoad(story.turns[now]!);
  }, 200);
});

// The page

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
function summary(): string {
  const rolls = story.turns.flatMap((turn) => turn.roll ?? []);
  const lost = rolls.filter((roll) => roll.outcome === "failure").length;
  const days = story.turns[last]?.time?.day;
  const first = story.turns[0]?.time?.day ?? 1;
  return [
    count(story.turns.length, "turn"),
    ...(days ? [count(days - first + 1, "day")] : []),
    ...(rolls.length ? [`${count(rolls.length - lost, "roll")} won and ${lost} lost`] : []),
  ].join(", ");
}
const marks = el(
  "span",
  { class: "marks", "aria-hidden": "true" },
  ...(last > 0 ? story.moments.map(({ turn }) => el("i", { "--at": `${(100 * turn) / last}%` })) : []),
);

if (story.turns.length === 0)
  document.body.append(el("main", { class: "empty" }, el("h1", {}, story.title), el("p", {}, "There are no turns.")));
else {
  document.body.append(
    el(
      "header",
      { class: "stage" },
      picture,
      el(
        "div",
        { class: "words" },
        el(
          "div",
          {},
          el("h1", {}, story.title),
          el("p", {}, `${summary()}.${story.cut ? " The beginning is not in here: the story was too long." : ""}`),
        ),
        el("div", { class: "scene-name" }, placeName, when),
      ),
    ),
    ...(road ? [road] : []),
    ...(chapters.length > 1 ? [el("nav", { class: "chapters", "aria-label": "Chapters" }, ...chapters)] : []),
    el(
      "main",
      {},
      el("ul", { class: "party", "aria-label": "The heroes", "--many": story.heroes.length }, ...cards),
      turnBox,
      el("aside", {}, fightBox, el("section", {}, el("h2", {}, "What the world remembers"), memory)),
    ),
    ...(story.moments.length > 1
      ? [
          el(
            "section",
            { class: "moments" },
            el("h2", {}, "Turns that mattered"),
            el(
              "ol",
              {},
              ...story.moments.map(({ turn, title }) =>
                el(
                  "li",
                  { "--hero": colour(story.turns[turn]!.hero) },
                  el(
                    "button",
                    { type: "button", onclick: () => jump(turn) },
                    title,
                    el(
                      "small",
                      {},
                      [story.heroes[story.turns[turn]!.hero]!.name, whenOf(story.turns[turn]!).toLowerCase()]
                        .filter(Boolean)
                        .join(", "),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ]
      : []),
    el(
      "footer",
      {},
      el(
        "details",
        {},
        el("summary", {}, "Read the whole story as text"),
        ...story.turns.map((turn) =>
          el(
            "article",
            { "--hero": colour(turn.hero) },
            el("h3", {}, story.heroes[turn.hero]!.name),
            el("blockquote", {}, ...paragraphs(turn.say)),
            ...paragraphs(turn.told),
          ),
        ),
      ),
      el("p", {}, "Played with VelvetRP."),
    ),
    el(
      "nav",
      { class: "player", "aria-label": "Replay" },
      el("div", { class: "track" }, marks, seek),
      el("div", { class: "buttons" }, back, play, forth, where, el("span", { class: "space" }), mode, pace),
    ),
  );
  show(0, false);
}
