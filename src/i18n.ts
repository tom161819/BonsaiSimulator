// Překlady. Klíčem je český text (tak, jak je v kódu); slovníky src/i18n/<jazyk>.json ho mapují na překlad.
// _t('Text') vrátí překlad, _tf('Odstraní {0} %…', a, b) navíc dosadí hodnoty. Chybí-li překlad, zůstane čeština.
// Jazyk se volí při načtení stránky (?lang=, uložená volba, jazyk prohlížeče) a jeho změna stránku načte znovu,
// takže texty v datech (druhy, misky, glazury) se přeloží jednou při startu.
import en from './i18n/en.json';
import de from './i18n/de.json';
import es from './i18n/es.json';
import fr from './i18n/fr.json';
import pl from './i18n/pl.json';

export type Lang = 'cs' | 'en' | 'de' | 'es' | 'fr' | 'pl';
export const LANGS: { id: Lang; name: string; locale: string }[] = [
  { id: 'cs', name: 'Čeština', locale: 'cs-CZ' },
  { id: 'en', name: 'English', locale: 'en-GB' },
  { id: 'de', name: 'Deutsch', locale: 'de-DE' },
  { id: 'es', name: 'Español', locale: 'es-ES' },
  { id: 'fr', name: 'Français', locale: 'fr-FR' },
  { id: 'pl', name: 'Polski', locale: 'pl-PL' },
];
type Dict = Record<string, string>;
const DICTS: Record<Lang, Dict> = { cs: {}, en: en as Dict, de: de as Dict, es: es as Dict, fr: fr as Dict, pl: pl as Dict };
const KEY = 'bonsai-lang';

function detect(): Lang {
  const ok = (x: unknown): x is Lang => typeof x === 'string' && x in DICTS;
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'cs'; // Node (testy, skripty)
  // jazyková adresa (bonsaier.com/en/, /de/) má přednost: odkaz z vyhledávače otevře hru v jazyce stránky
  try {
    const m = LANG_PATHS ? /^\/(en|de|es|fr|pl)\//.exec(location.pathname) : null;
    if (m && !new URLSearchParams(location.search).get('lang')) { try { localStorage.setItem(KEY, m[1]); } catch { /* bez uložení */ } return m[1] as Lang; }
  } catch { /* bez adresy (Node) */ }
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (ok(q)) { try { localStorage.setItem(KEY, q); } catch { /* bez uložení */ } return q; }
  } catch { /* bez adresy (Node) */ }
  try { const s = localStorage.getItem(KEY); if (ok(s)) return s; } catch { /* bez úložiště */ }
  try {
    for (const l of navigator.languages ?? [navigator.language]) {
      const b = l.slice(0, 2).toLowerCase();
      if (b === 'cs' || b === 'sk') return 'cs';
      if (ok(b)) return b;
    }
    return 'en';
  } catch { return 'cs'; }
}

/** web s jazykovými adresami (/en/, /de/; čeština v kořeni) – značku do stránky vkládá sestavení pro web */
export const LANG_PATHS = (() => { try { return !!document.querySelector('meta[name="bonsai-lang-paths"]'); } catch { return false; } })();
/** Kořen webu je česká stránka: vyhledávací roboti na ní dostanou češtinu, návštěvník s jiným jazykem je přesměrován
 *  na svou jazykovou adresu (dotaz i kotva v adrese zůstanou – např. návrat z potvrzovacího e-mailu). */
function routed(l: Lang): Lang {
  try {
    if (!LANG_PATHS || !/^\/(index\.html)?$/.test(location.pathname) || new URLSearchParams(location.search).get('lang')) return l;
    if (/bot|crawl|spider|slurp|lighthouse|inspection/i.test(navigator.userAgent)) return 'cs';
    if (l !== 'cs') location.replace(`/${l}/` + location.search + location.hash);
  } catch { /* bez adresy */ }
  return l;
}
export const LANG: Lang = routed(detect());
export const LOCALE = LANGS.find((l) => l.id === LANG)!.locale;
/** desetinný oddělovač pro ručně formátovaná čísla (toFixed) */
export const DEC = LANG === 'en' ? '.' : ',';
const dict = DICTS[LANG];

/** přeložený text (klíčem je český originál) */
export function _t(cs: string): string {
  return dict[cs] ?? cs;
}
/** přeložený text s dosazenými hodnotami {0}, {1}… */
export function _tf(cs: string, ...args: unknown[]): string {
  return _t(cs).replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

/** Uloží jazyk a načte stránku znovu (texty v datech se překládají při startu). */
export function setLang(l: Lang, extra = '') {
  try { localStorage.setItem(KEY, l); } catch { /* bez uložení */ }
  const u = new URL(location.href);
  u.searchParams.delete('lang');
  location.href = (LANG_PATHS ? (l === 'cs' ? '/' : `/${l}/`) : u.pathname) + (u.search ? u.search : '') + extra;
}

/** Den a měsíc ve zvoleném jazyce („20. června“, „20 June“, „20. Juni“). */
export function dayMonth(day: number, month: number): string {
  try { return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long' }).format(new Date(2001, month, day)); }
  catch { return `${day}. ${month + 1}.`; }
}

// ---- statický text stránky (page.html): text uzlů a atributy title / aria-label / placeholder
const orig = new WeakMap<Node, string>();
/** Přeloží statický text v podstromu podle slovníku (porovnává se oříznutý český text). */
export function translateDom(root: ParentNode) {
  if (LANG === 'cs') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest('script,style,textarea,[data-i18n-skip]')) continue;
    const raw = orig.get(n) ?? n.nodeValue ?? '';
    const key = raw.trim().replace(/\s+/g, ' ');
    if (!key || !dict[key]) continue;
    orig.set(n, raw);
    n.nodeValue = raw.replace(raw.trim(), dict[key]);
  }
  const els = (root instanceof Element ? [root] : []).concat([...root.querySelectorAll('[title],[aria-label],[placeholder]')]);
  for (const el of els) for (const a of ['title', 'aria-label', 'placeholder']) {
    const v = el.getAttribute(a);
    if (v && dict[v.trim().replace(/\s+/g, ' ')]) el.setAttribute(a, dict[v.trim().replace(/\s+/g, ' ')]);
  }
}
