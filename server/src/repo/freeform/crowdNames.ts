/** Names that stand for several people, or for something worn. A story may mention them, but nobody can meet one of them. */

const words = (list: string) => new Set(list.split(/\s+/u).filter(Boolean));

/** Several people under one word. */
const COLLECTIVE = words(`audience band bunch clergy company congregation couple crew crowd entourage family folk folks
  gang garrison group guild horde household line lot men militia mob others pair pack patrol people posse public
  queue rabble regulars rest squad staff team throng townsfolk trio troop troupe villagers watch women children
  gentlemen everyone everybody`);
/** Clothes get mistaken for whoever wears them. */
const WORN = words("apron cap cape cloak coat gown hat helmet hood jacket mask robe scarf shawl uniform veil");
/** Plurals that a capital letter does not turn into a family name, as it does for Rivers or Masters. */
const PLURAL_PEOPLE = words(`bandits bystanders citizens cultists customers farmers fishermen goblins guards guests
  labourers laborers locals merchants onlookers passers-by passersby patrons pilgrims porters sailors servants
  soldiers strangers thieves thugs townspeople travellers travelers villagers workers youths`);
/** "guards at the gate" are guards. */
const DETAIL = /\s+(?:of|in|with|from|at|by|on|near|behind|beside|around|who|that|outside|inside)\s.*$/iu;
/** Words that belong to the sentence, not the name: "the carters instead". */
const TRAILING = /\s+(?:instead|again|too|nearby|here|there|now|alone|together)$/iu;
/** A lower-case word ending like this is several people; "boss" and "thomas" are one, and so is a capitalised name. */
const PLURAL = /^\p{Ll}[\p{Ll}-]+(?:(?<![suia])s|men|folk|people)$/u;

/** True when a name means a crowd or a garment rather than one person. */
export function namesNoSinglePerson(name: string): boolean {
  const head = name.trim().replace(TRAILING, "").replace(DETAIL, "").split(/\s+/u).at(-1)!;
  const word = head.toLowerCase();
  // "The Mask" may well be what somebody is called.
  return COLLECTIVE.has(word) || PLURAL_PEOPLE.has(word) || PLURAL.test(head) || WORN.has(head);
}
