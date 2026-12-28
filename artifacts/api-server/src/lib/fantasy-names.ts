import crypto from "crypto";

// Login names for generated student accounts, e.g. "Sternfuchs".
// Children type them, so: one word, no umlauts, nothing that could be used for teasing.
const FIRST = [
  "Stern", "Mond", "Sonnen", "Wolken", "Blitz", "Donner", "Regen", "Schnee",
  "Wald", "Berg", "Fluss", "Insel", "Pixel", "Robo", "Turbo", "Laser",
  "Kometen", "Raketen", "Silber", "Gold", "Kristall", "Rubin", "Smaragd", "Kupfer",
];
const SECOND = [
  "fuchs", "wolf", "panda", "tiger", "adler", "delfin", "otter", "luchs",
  "falke", "drache", "pinguin", "koala", "igel", "dachs", "leopard", "rabe",
  "biber", "gepard", "puma", "hirsch", "kolibri", "waschbaer", "gecko", "marder",
];

function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Returns `count` different names, none of them in `taken` (login ignores case).
 * Words repeat within a batch only after every word was used once, so the names
 * of one group are easy to tell apart.
 */
export function generateFantasyNames(count: number, taken: string[]): string[] {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const first = shuffled(FIRST);
  const second = shuffled(SECOND);
  const names: string[] = [];

  // Number suffixes ("Sternfuchs2") only start once all combinations are taken.
  for (let round = 1; names.length < count; round++) {
    const suffix = round === 1 ? "" : String(round);
    for (let shift = 0; shift < second.length && names.length < count; shift++) {
      for (let i = 0; i < first.length && names.length < count; i++) {
        const name = first[i] + second[(i + shift) % second.length] + suffix;
        if (used.has(name.toLowerCase())) continue;
        used.add(name.toLowerCase());
        names.push(name);
      }
    }
  }
  return names;
}
