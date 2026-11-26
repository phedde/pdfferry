import en from "./en.json";

export type Locale = "en" | "ar";
export type Strings = typeof en;

const dictionaries: Record<Locale, Strings> = { en, ar: en }; // ar.json arrives in P5

export function strings(locale: Locale): Strings {
  return dictionaries[locale];
}

/** Replace {placeholders} in a string. */
export function fmt(s: string, vars: Record<string, string | number> = {}) {
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}

export function localePath(locale: Locale, slug = "") {
  const p = slug ? `/${slug}` : "";
  return locale === "en" ? p || "/" : `/ar${p}`;
}
