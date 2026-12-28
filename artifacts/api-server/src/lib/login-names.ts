import crypto from "crypto";

// Login names for generated student accounts: simple German nouns, all lowercase.
// Children type them, so: no umlauts or ß, no two words that differ by one letter,
// and nothing that could be used for teasing.
export const ONE_SYLLABLE = [
  "haus", "baum", "ball", "mond", "stern", "schatz", "brot", "tisch", "buch", "wald",
  "berg", "schiff", "blatt", "feld", "wind", "schnee", "licht", "nacht", "tag", "ring",
  "dach", "turm", "tor", "korb", "helm", "zelt", "zug", "bus", "rad", "heft",
  "stift", "hut", "schuh", "knopf", "milch", "saft", "keks", "obst", "salz", "klee",
  "wolf", "fuchs", "storch", "hirsch", "pferd", "herz", "kreis", "punkt", "bild", "film",
  "lied", "park", "zoo", "hand", "meer", "gold", "netz", "pfeil", "zahl", "wort",
  "kran", "zaun", "mais", "post", "herbst", "blitz", "quiz",
];
// Only used once the one-syllable words are taken.
export const TWO_SYLLABLES = [
  "blume", "auto", "sonne", "wolke", "regen", "insel", "feder", "tiger", "tafel", "kiste",
  "lampe", "tasse", "gabel", "teller", "apfel", "birne", "kuchen", "honig", "nudel", "pizza",
  "kerze", "roller", "hammer", "garten", "kissen", "anker", "muschel", "delfin", "tulpe", "zebra",
  "panda", "adler", "rose", "wiese", "spiegel", "trommel", "paket", "pokal", "magnet",
];

function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Returns `count` different names, none of them in `taken` (login ignores case). */
export function generateLoginNames(count: number, taken: string[]): string[] {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  const names: string[] = [];
  // Numbers ("haus2") only start once every word is taken.
  for (let round = 1; names.length < count; round++) {
    const suffix = round === 1 ? "" : String(round);
    const free = [...shuffled(ONE_SYLLABLE), ...shuffled(TWO_SYLLABLES)]
      .map((word) => word + suffix)
      .filter((name) => !used.has(name));
    names.push(...free.slice(0, count - names.length));
  }
  return names;
}
