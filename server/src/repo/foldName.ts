/** Lower-cases a name and drops accents and curly apostrophes, so "Café" and "Cafe" are one place. */
export const foldName = (value: string): string =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .toLowerCase();
