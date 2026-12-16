// The self-test's language check (U1), kept apart from the page so it can be tested.

export type Catalogue = Record<string, string | Record<string, string>>;

/** The literal pieces of a template around its `{placeholders}`, long enough to look for. */
export const pieces = (tpl: string): string[] => tpl.split(/\{[^}]*\}/).map((x) => x.trim()).filter((x) => x.length >= 4);

const DEVANAGARI = /[ऀ-ॿ]/;
export const isHindi = (text: string): boolean => DEVANAGARI.test(text);

/** Texts that are the same in both languages, or a name in its own language (the language list). */
function shownAnyway(en: Catalogue, hi: Catalogue): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(en)) if (typeof v === "string" && (v === hi[k] || k.startsWith("common.language."))) out.add(v).add(String(hi[k]));
  return out;
}

/**
 * What is wrong with `texts` (everything on screen, one entry per element or label) when the interface
 * is in `language`: a key shown instead of its text, or a text of the other language. `en` and `hi` are
 * the language files; a text that is in neither (a folder, a theme's name) is never a problem.
 */
export function wrongLanguage(texts: string[], language: "en" | "hi", en: Catalogue, hi: Catalogue): string[] {
  const problems = new Set<string>();
  const anyway = shownAnyway(en, hi);
  const whole = new Map<string, string>();
  const long: [string, string][] = [];
  for (const [k, v] of Object.entries(en)) {
    const forms = typeof v === "string" ? [v] : Object.values(v);
    for (const f of forms) {
      if (anyway.has(f)) continue;
      if (!f.includes("{")) whole.set(f, k);
      // Part of a longer text: only what is too long to be there by chance.
      for (const p of pieces(f)) if (p.length >= 16) long.push([p, k]);
    }
  }
  for (const raw of texts) {
    const text = raw.trim();
    if (!text || anyway.has(text)) continue;
    if (text in en) problems.add(`key ${text} shown instead of its text`);
    if (language === "en") {
      if (isHindi(text)) problems.add(`Hindi left in English: "${text.slice(0, 60)}"`);
      continue;
    }
    const key = whole.get(text) ?? long.find(([p]) => text.includes(p))?.[1];
    if (key) problems.add(`English left in Hindi (${key}): "${text.slice(0, 60)}"`);
  }
  return [...problems];
}
