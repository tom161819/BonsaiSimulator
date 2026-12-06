// Aplikační vrstva: propojuje časovou osu (simulace) s 3D pohledem a ovládáním.

import { Timeline } from './sim/timeline';
import { TreeView, Pick, wireGauge } from './render/view';
import { GLAZES, P, POT, POTS, POT_FAMILIES, POT_VOLUMES, RULES_LATEST, START_POT, WEEDS, familyOf, potById, potOf } from './sim/params';
import type { PotSpec } from './sim/params';
import { createPicker, uiZoom } from './picker';
import { createBackend, czError, shrinkThumb, type CloudTree } from './online';
import { initOnline } from './onlineUi';
import { BACKDROPS, TABLES, loadSettings, saveSettings } from './scenery';
import type { Quality } from './scenery';
import { dateOf } from './sim/climate';
import { YEAR, bendLimit, bendStress, breakRisk, computeFrames, heldArc, mossCover, potStatus, shootPoint, weedLoad, doyOf, potCapFor, radiusOf, repotSeason, repotStress, rootFill, stats, yearOf , wireBiting } from './sim/util';
import type { Action, ActionInput, PotType, Shoot, State, Vec3 } from './sim/types';
import { bendShoot, deadwood, splitShoot, wholeBranch , twistLimit, twistRisk, twistShoot, twistStrain } from './sim/actions';
import { computeLeafLight } from './sim/light';
import { createKeyHints } from './keyhints';
import { SPECIES, SPECIES_ORDER, speciesOf } from './sim/species';
import samplesJson from './samples.json';
import sampleThumbs from './sampleThumbs.json';
import { _t, _tf, DEC, LANG, LANGS, LOCALE, dayMonth, setLang, translateDom } from './i18n';
import type { Lang } from './i18n';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
// statický text stránky (page.html) do zvoleného jazyka; dynamické texty jdou přes _t / _tf
translateDom(document.body);
document.documentElement.lang = LANG;
const SAVE = 'bonsai-simulator-v1';
/** rules = verze pravidel růstu; hry uložené před zavedením verzí ji nemají a rostly podle v1 */
interface Save { seed: number; actions: Action[]; day: number; rules?: number; species?: string }

function loadSave(): Save | null {
  const hot = (window as any).claude?.hot?.data;
  if (hot && typeof hot.seed === 'number') return hot as Save;
  try {
    const raw = localStorage.getItem(SAVE);
    if (raw) return JSON.parse(raw) as Save;
  } catch { /* úložiště nemusí být dostupné */ }
  return null;
}

let tl: Timeline;
let playing = false;
let speed = 7;
let acc = 0;
let hover: Pick | null = null;
let pending: Described | null = null;
type Tool = 'cut' | 'bud' | 'leaf' | 'wire'; // bud = pinzeta: zasahuje jen pupeny; leaf = odstraňování listů (prosvětlení)
let tool: Tool = 'cut';
let repotOpen = false;
let keyHints: ReturnType<typeof createKeyHints> | null = null; // nápověda ovládání vlevo dole

// ---- vzhled (Nastavení): tmavý (výchozí), světlý, nebo podle systému / hostitelské stránky; volba se pamatuje
type ThemeMode = 'auto' | 'light' | 'dark';
const THEME_KEY = 'bonsai-theme';
let hostTheme = (window as { __preTheme?: boolean }).__preTheme ? undefined : document.documentElement.dataset.theme; // (vzhled předvolený úvodním skriptem webu není volba hostitele)
//  poslední hodnota od hostitelské stránky (volba „podle systému“ ji vrací)
let themeMode: ThemeMode = 'dark';
try { const t = localStorage.getItem(THEME_KEY); if (t === 'light' || t === 'dark' || t === 'auto') themeMode = t; } catch { /* bez uložení */ }
// hostitelská stránka změnila vzhled sama: její volba má přednost před naší (vlastní změny se zahazují)
const hostWatch = new MutationObserver(() => {
  hostTheme = document.documentElement.dataset.theme;
  if (themeMode !== 'auto') { themeMode = 'auto'; try { localStorage.setItem(THEME_KEY, 'auto'); } catch { /* bez uložení */ } syncThemeButtons(); }
  view.applyTheme();
});
function setThemeAttr(mode: ThemeMode) {
  const root = document.documentElement;
  const v = mode === 'auto' ? hostTheme : mode;
  if (v === undefined) delete root.dataset.theme; else root.dataset.theme = v;
  hostWatch.takeRecords();
}
setThemeAttr(themeMode);
hostWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
const view = new TreeView($<HTMLCanvasElement>('scene'));
let online = createBackend(); // null = hra bez serveru (stromy jen v prohlížeči)

function start(save: Save | null) {
  tl = new Timeline(save?.seed ?? Math.floor(Math.random() * 1e9), save?.actions ?? [], save ? save.rules ?? 1 : RULES_LATEST, save?.species ?? 'pine');
  $<HTMLSelectElement>('rules').value = String(tl.rules);
  if (save) tl.seek(save.day);
  view.recenter();
  refresh();
}

function persist() {
  try { localStorage.setItem(SAVE, JSON.stringify({ seed: tl.seed, actions: tl.actions, day: tl.day, rules: tl.rules, species: tl.species })); } catch { /* bez uložení */ }
}

// ---------------------------------------------------------------- texty

const fmtDate = (day: number) => {
  const d = dateOf(doyOf(day));
  return _tf("{0} · {1}. rok", dayMonth(d.day, d.month), yearOf(day) + 1);
};
const cm = (x: number) => (x >= 100 ? `${(x / 100).toFixed(2).replace('.', DEC)} m` : `${x.toFixed(1).replace('.', DEC)} cm`);

function phase(s: State): { name: string; hint: string; season: string } {
  const doy = doyOf(s.day), year = yearOf(s.day);
  const sp = speciesOf(s), leafy = sp.kind === 'leafy';
  if (s.stage === 'seed') return { name: _t("Semínko v zemi"), hint: _t("Vyseto 1. dubna. Vyklíčí, až se půda prohřeje – pusťte čas."), season: 'spring' };
  if (s.stage === 'dead') return { name: _t("Strom odumřel"), hint: _t("Strom nepřežil – přišel o všechno živé nebo nevydržel příliš tvrdé přesazení. Vraťte poslední zásah nebo se posuňte v čase zpět."), season: 'winter' };
  if (year === 0) {
    if (doy < 150) return { name: _t("Klíčení"), hint: sp.hypogeal ? _t("Žalud klíčí pod zemí, dělohy zůstávají v něm. První rok se nic nestříhá.") : _t("Hypokotyl vynáší dělohy nad zem. První rok se nic nestříhá."), season: 'spring' };
    if (doy < P.seedlingBudSetDoy) return { name: _t("Růst epikotylu"), hint: leafy ? _t("Semenáček roste volně a rozvíjí první pravé listy.") : _t("Semenáček roste volně a nese jednotlivé primární jehlice."), season: 'summer' };
  }
  const flushGdd = leafy ? sp.flushGdd : P.flushGdd, span = leafy ? sp.elongSpanGdd : P.elongSpanGdd, budSet = leafy ? sp.budSetGdd : P.budSetGdd;
  const fallStart = leafy ? sp.colorDoy - 8 : P.shedStartDoy, fallEnd = leafy ? sp.fallDoy : P.shedEndDoy;
  if (s.gdd < flushGdd && doy < 180) return { name: _t("Vegetační klid"), hint: _t("Pupeny čekají na teplo. Vhodná doba na výběr pupenů a hrubý řez."), season: doy < 60 ? 'winter' : 'spring' };
  if (s.gdd < Math.min(flushGdd + span + 40, budSet) && doy < 200 && year > 0)
    return leafy
      ? { name: _t("Rašení a růst výhonů"), hint: _t("Nové výhony se prodlužují. Kliknutím na výhon ho zaštípnete; u většiny druhů pak ještě letos vyraší znovu."), season: 'spring' }
      : { name: _t("Prodlužování svíček"), hint: _t("Teď se zaštipují svíčky: kliknutím na svíčku ji zkrátíte. Zkrácený výhon doroste jen ze zbylé části."), season: 'spring' };
  if (s.gdd < budSet && doy < 220) return { name: _t("Vyzrávání letorostů"), hint: leafy ? _t("Výhony dřevnatí. Řez teď ještě vyvolá nový růst nebo pupeny na příští rok.") : _t("Jehlice ještě dorůstají. Řez letorostu teď vyvolá nové pupeny ještě letos."), season: 'summer' };
  if (doy < fallStart) return { name: _t("Zakládání pupenů"), hint: _t("V pupenech se rozhoduje o délce příštích výhonů. Řez po tomto termínu už letos pupeny nevytvoří."), season: 'summer' };
  if (doy < fallEnd) return leafy
    ? { name: _t("Barvení a opad listí"), hint: sp.marcescent > 0 ? _t("Listí se barví; část suchých listů zůstane na stromě do jara.") : _t("Listí se barví a opadává. Po opadu je dobře vidět stavba koruny."), season: 'autumn' }
    : { name: _t("Opad starých jehlic"), hint: _t("Nejstarší ročník jehlic žloutne a opadává. Doba na výběr pupenů – vylomte přebytečné."), season: 'autumn' };
  return { name: _t("Vegetační klid"), hint: leafy ? _t("Strom je bez listí a odpočívá. Vhodná doba na drátování a řez podle stavby koruny.") : _t("Strom odpočívá. Vhodná doba na výběr pupenů a hrubý řez."), season: doy > 330 ? 'winter' : 'autumn' };
}

/** Sloupec období: v prvním roce vývoj semenáčku, pak roční cyklus stromu. Názvy odpovídají phase(). */
const PHASES_SEEDLING: [string, string, string][] = [
  [_t("Semínko v zemi"), _t("duben"), _t("Pusťte čas. Semínko vyklíčí, až se půda prohřeje.")],
  [_t("Klíčení"), _t("duben–květen"), _t("Žádné zásahy. Semenáček žije ze zásob a z děloh.")],
  [_t("Růst epikotylu"), _t("červen–srpen"), _t("Nechte růst. První rok se nestříhá ani nedrátuje.")],
  [_t("Zakládání pupenů"), _t("srpen–září"), _t("Zakládá se první terminální pupen. Žádné zásahy.")],
  [_t("Opad starých jehlic"), _t("září–říjen"), _t("První rok ještě nic neopadává. Bez zásahů.")],
  [_t("Vegetační klid"), _t("listopad–duben"), _t("Na jaře, až začnou nalévat pupeny, lze semenáček přesadit do většího květináče.")],
];
const PHASES_TREE: [string, string, string][] = [
  [_t("Vegetační klid"), _t("listopad–duben"),
    _t("Hrubý řez a odstranění celých větví. Drátování – kůra teď drží na dřevě nejlépe. Výběr pupenů: u silných vrcholů nechte dva. Koncem období, když pupeny nalévají, je nejlepší čas na přesazení.")],
  [_t("Prodlužování svíček"), _t("duben–červen"),
    _t("Zaštipování svíček: silné zkraťte o třetinu až polovinu, slabé nechte být. Nedrátujte a nepřesazujte – kůra se snadno odlupuje a strom je nejzranitelnější.")],
  [_t("Vyzrávání letorostů"), _t("červen–červenec"),
    _t("Zkrácení vyzrálých letorostů tak, aby zůstaly jehlice – u řezu se ještě letos založí nové pupeny. Kontrolujte dráty, v době tloustnutí zarůstají nejrychleji.")],
  [_t("Zakládání pupenů"), _t("červenec–září"),
    _t("Nechte strom růst, v pupenech se rozhoduje o příštím roce. Řez už letos nové pupeny nevytvoří. Koncem srpna je náhradní termín přesazení. Hlídejte zarůstající dráty.")],
  [_t("Opad starých jehlic"), _t("září–říjen"),
    _t("Výběr pupenů – vylomte přebytečné. Začíná vhodná doba na drátování. Sundejte dráty, u kterých tvar už drží.")],
];
const PHASES_LEAFY: [string, string, string][] = [
  [_t("Vegetační klid"), _t("listopad–duben"), _t("Bez listí je vidět celá stavba: hrubý řez, výběr větví a drátování. Koncem období, když pupeny nalévají, je čas na přesazení.")],
  [_t("Rašení a růst výhonů"), _t("duben–červen"), _t("Zaštipování nových výhonů na 1–3 listy. Po zaštípnutí většina druhů vyraší podruhé – tak vzniká jemné větvení. Nedrátovat, kůra se snadno odlupuje.")],
  [_t("Vyzrávání letorostů"), _t("červen–červenec"), _t("Zkracování vyzrálých výhonů. Kontrolujte dráty – listnáče tloustnou rychle a tenká kůra se snadno poznamená.")],
  [_t("Zakládání pupenů"), _t("červenec–září"), _t("Nechte strom nabrat sílu. Řez teď už nový růst nevyvolá, jen pupeny na příští rok.")],
  [_t("Barvení a opad listí"), _t("září–listopad"), _t("Listí se barví a opadává. Začíná doba na drátování a úpravu stavby.")],
];
let phaseKey = '';
function refreshPhases(s: State, active: string) {
  const spc = speciesOf(s);
  const list = yearOf(s.day) === 0 ? PHASES_SEEDLING : spc.kind === 'leafy' ? PHASES_LEAFY : PHASES_TREE;
  const key = `${spc.id}:${list === PHASES_SEEDLING ? 's' : 't'}:${active}`;
  if (key === phaseKey) return;
  phaseKey = key;
  const ol = $('phaseList');
  ol.innerHTML = '';
  for (const [name, months, advice0] of list) {
    const advice = list === PHASES_SEEDLING ? advice0 : `${advice0} ${spc.name}: ${spc.care}`;
    const li = document.createElement('li');
    li.textContent = name;
    li.tabIndex = 0;
    const sp = document.createElement('span');
    sp.textContent = months;
    const tipEl = document.createElement('p');
    tipEl.textContent = advice;
    li.append(sp, tipEl);
    if (name === active) { li.className = 'on'; li.setAttribute('aria-current', 'step'); }
    ol.appendChild(li);
  }
}

interface Described { title: string; detail: string; danger: string; action: ActionInput | null; pick: Pick; own?: boolean }

const deg = (rad: number) => Math.round((rad * 180) / Math.PI);

/** Nástroj Drát: co jde s větví udělat. */
function describeWire(p: Pick): Described | null {
  const s = tl.state;
  const sh = s.shoots.find((x) => x.id === p.shoot);
  if (!sh || sh.dead) return null;
  // značka ukazuje, odkud se větev ohne; zvýrazněná část se pohne
  const pl = p.type === 'shoot' && !sh.elong && sh.parent >= 0 ? bendHint(s, sh, p.t) : null;
  const pick: Pick = { type: 'shoot', shoot: sh.id, t: pl ? pl.at : 0 };
  if (ctrlHeld && p.type === 'shoot' && !sh.elong && sh.parent >= 0) {
    const same = pivot && pivot.shoot === sh.id && Math.abs(pivot.t - p.t) < 0.06;
    return {
      title: same ? _t("Zrušit bod ohybu") : _t("Položit bod ohybu"), pick: { type: 'shoot', shoot: sh.id, t: p.t }, own: true,
      detail: same ? _t("Další tah zase ohne větev podle posuvníku Délka ohybu.") : _t("Příští tah za větev ji ohne odsud k místu, které držíte. Tak jde jednu větev ohnout na víc místech za sebou."),
      danger: '', action: null,
    };
  }
  const fromPivot = pivot && pivot.shoot === sh.id && pl && pl.at > 0 ? _t(" od bodu ohybu") : '';
  if (sh.wire) {
    // drát, který jen drží natočení kolem osy (bez ohybu), se hodnotí podle zafixování natočení
    const twOnly = !!sh.twist && sh.wire.angle === 0;
    const hold = Math.round((twOnly ? sh.twistSet ?? 0 : sh.twist ? Math.min(sh.wire.set, sh.twistSet ?? 0) : sh.wire.set) * 100);
    return {
      title: _t("Sundat drát"), pick,
      detail: _tf("Tvar zatím drží z {0} %{1}. Tažením můžete větev doohnout{2}{3}; Ctrl + klik položí bod ohybu.", hold, hold < 100 ? _t(" – zbytek ohybu se vrátí") : '', fromPivot, pl ? _tf(" (ohne se {0} před rukou)", cm(pl.zone)) : ''),
      danger: wireBiting(s, sh) ? _t("Drát už zarostl do kůry a nechá jizvu.") : '',
      action: { type: 'unwire', shoot: sh.id, label: _tf("Sundán drát (tvar držel z {0} %)", hold) },
    };
  }
  if (sh.parent < 0) return { title: _t("Kmen u země"), detail: _t("Sklon celého stromu se mění při přesazení, ne drátem."), danger: '', action: null, pick };
  if (sh.elong) return { title: _t("Svíčka je příliš měkká"), detail: _t("Drátuje se až vyzrálý výhon."), danger: '', action: null, pick };
  const spring = s.gdd >= P.flushGdd && s.gdd < P.budSetGdd;
  return {
    title: _t("Nadrátovat a ohnout"), pick,
    detail: _tf("Chyťte větev a táhněte: místo, které držíte, jde přesně za kurzorem. Ohne se {0} před ním{1}. Ctrl + klik položí bod ohybu jinam. Bezpečný ohyb do {2}°, drát ø {3} mm.", pl ? cm(pl.zone) : _t("úsek"), fromPivot || _t(", od značky"), deg(pl ? pl.safe : bendLimit(s, sh, 1)), String(wireGauge(radiusOf(sh))).replace('.', DEC)),
    danger: spring ? _t("Strom je v růstu a kůra se snadno odlupuje – větve teď praskají dřív. Lepší je podzim až předjaří.") : '',
    action: null,
  };
}

/** Popíše, co zásah v daném místě udělá – ještě před kliknutím. */
/** Kolik listů výhon právě nese (pro nástroj Listy). */
const leavesOn = (x: State['shoots'][number]) => (!x.dead && x.needleLive > 0.02 && x.kind !== 'hypocotyl' ? Math.round(x.needleCount * Math.min(1, x.needleLive)) : 0);
/** Vyraší po odstranění listů ještě letos znovu? */
const leafReflush = (s: State) => { const sp = speciesOf(s); return sp.reflush > 0 && s.gdd >= sp.flushGdd && doyOf(s.day) < 230 && s.gdd < 1150; };

// ---- borovice: třetí nástroj jsou Svíčky – zaštipuje jen letošní rostoucí výhony, větví se nedotkne
const pineTree = () => speciesOf(tl.state).kind === 'pine';
const isCandle = (x: State['shoots'][number]) => !x.dead && x.elong && x.kind === 'shoot' && x.parent >= 0;
/** Výběr pod kurzorem podle nástroje (Svíčky vybírají jen svíčky). */
const pickAt = (x: number, y: number) => view.pick(x, y, tool === 'bud', tool === 'leaf', tool === 'wire', tool === 'leaf' && pineTree() ? isCandle : undefined);
/** Kolik svíčky ubrat podle síly: silné víc, slabé míň, nejslabší nechat (jak se svíčky zaštipují u borovic).
 *  Hranice síly se berou z celého stromu. Vrací zachovaný podíl délky, nebo 0 = nechat být. */
function candleKeep(all: State['shoots'][number][]) {
  const L = all.map((x) => x.targetLen).sort((a, b) => a - b);
  const q = (f: number) => L[Math.min(L.length - 1, Math.floor(f * L.length))] ?? 0;
  const hi = q(0.67), mid = q(0.34);
  return (x: State['shoots'][number], strongOnly = false) => {
    if (x.targetLen < 2.5) return 0;
    if (x.targetLen >= hi) return 0.35;
    if (strongOnly) return 0;
    return x.targetLen >= mid ? 0.55 : 0.75;
  };
}
function candleCuts(list: State['shoots'][number][], strongOnly = false) {
  const keep = candleKeep(tl.state.shoots.filter(isCandle));
  return list.map((x) => ({ shoot: x.id, t: keep(x, strongOnly) })).filter((c) => c.t > 0);
}
const nCandles = (n: number) => `${n} ${n === 1 ? _t("svíčku") : n < 5 ? _t("svíčky") : _t("svíček")}`;
function describeCandle(p: Pick): Described | null {
  const s = tl.state;
  const sh = s.shoots.find((x) => x.id === p.shoot);
  if (!sh || p.type !== 'shoot' || !isCandle(sh)) return null;
  if (ctrlHeld) {
    const root = wholeBranch(s, sh.id) ?? sh;
    const sub = new Set<number>([root.id]);
    for (const x of s.shoots) if (sub.has(x.parent)) sub.add(x.id);
    const cuts = candleCuts(s.shoots.filter((x) => sub.has(x.id) && isCandle(x)));
    if (!cuts.length) return { title: _t("Svíčky na větvi jsou slabé"), detail: _t("Žádnou není potřeba zaštipovat."), danger: '', action: null, pick: { type: 'shoot', shoot: sh.id, t: 0 }, own: true };
    return {
      title: _t("Zaštípnout svíčky na celé větvi"), own: true, pick: { type: 'shoot', shoot: sh.id, t: 0 },
      detail: _tf("Zaštípne {0} podle síly: silné na třetinu, střední na polovinu, slabší o čtvrtinu, nejslabší nechá. Větví se nedotkne.", nCandles(cuts.length)),
      danger: '', action: { type: 'cutMany', cuts, label: _tf("Zaštípnuty svíčky na větvi ({0})", cuts.length) },
    };
  }
  const t = Math.min(0.9, Math.max(0.15, Math.round(p.t * 20) / 20));
  const pct = Math.round((1 - t) * 100);
  return {
    title: _t("Zaštípnout svíčku"), own: true, pick: { type: 'shoot', shoot: sh.id, t },
    detail: _tf("Odstraní {0} %. Zbytek doroste na {1} místo {2}; u zaštípnutí se v létě založí několik menších pupenů. Větve ani starší dřevo se nedotkne.", pct, cm(sh.targetLen * t), cm(sh.targetLen)),
    danger: '', action: { type: 'cut', shoot: sh.id, t, label: _tf("Zaštípnuta svíčka o {0} %", pct) },
  };
}

/** Nástroj Listy: odstranění listů z výhonu, s Ctrl z celé větve. */
function describeLeaf(p: Pick): Described | null {
  const s = tl.state;
  const sh = s.shoots.find((x) => x.id === p.shoot);
  if (!sh) return null;
  const root = ctrlHeld ? wholeBranch(s, sh.id) ?? sh : sh;
  const ids: number[] = [];
  let n = 0, all = 0;
  const sub = new Set<number>([root.id]);
  for (const x of s.shoots) {
    if (ctrlHeld && sub.has(x.parent)) sub.add(x.id);
    const l = leavesOn(x);
    all += l;
    if (l && sub.has(x.id)) { ids.push(x.id); n += l; }
  }
  if (!n) return null;
  const again = leafReflush(s) ? _t(" Za pár týdnů vyraší z úžlabních pupenů znovu – menší listy a jemnější větvení.") : _t(" Letos už znovu nevyraší, nové listy přijdou až na jaře.");
  const word = n === 1 ? _t("list") : n < 5 ? _t("listy") : _t("listů");
  return {
    title: ctrlHeld ? _t("Odstranit listy z celé větve") : _t("Odstranit listy z výhonu"), own: !ctrlHeld,
    detail: _tf("{0} {1}{2}. Světlo se dostane hlouběji do koruny.{3}", n, word, ctrlHeld ? _tf(" na {0} výhonech", ids.length) : '', again),
    danger: n > all * 0.6 ? _t("Je to většina listů stromu – odlistění ho letos znatelně oslabí.") : '',
    action: { type: 'leaf', shoots: ids, keep: 0, label: ctrlHeld ? _tf("Odlistěna větev ({0} {1})", n, word) : _tf("Odstraněny listy z výhonu ({0})", n) },
    pick: { type: 'shoot', shoot: root.id, t: 0 },
  };
}

function describe(p: Pick): Described | null {
  if (tool === 'wire') return describeWire(p);
  if (tool === 'leaf') return pineTree() ? describeCandle(p) : describeLeaf(p);
  const s = tl.state;
  let sh = s.shoots.find((x) => x.id === p.shoot);
  if (!sh) return null;
  // Ctrl: celá větev až k nejbližšímu rozvětvení (nebo ke kmeni)
  if (p.type === 'shoot' && ctrlHeld && tool === 'cut') {
    const w = wholeBranch(s, sh.id);
    if (w) { sh = w; p = { type: 'shoot', shoot: w.id, t: 0 }; }
  }
  if (p.type === 'bud') {
    const pb = p.bud;
    const b = sh.buds.find((x) => x.id === pb);
    if (!b) return null;
    const kind = b.kind === 'terminal' ? _t("terminální") : b.kind === 'back' ? _t("zpětný") : _t("boční");
    const last = sh.buds.length === 1 && !(sh.needleCount > 0 && sh.needleLive > 0.02);
    return {
      title: _tf("Vylomit {0} pupen", kind), detail: _tf("Na jaře by z něj vyrostl výhon asi {0}.", cm(b.len)),
      danger: last ? _t("Poslední pupen na výhonu bez jehlic – výhon odumře.") : '',
      action: { type: 'bud', shoot: sh.id, bud: b.id, label: _tf("Vylomen {0} pupen", kind) }, pick: p,
    };
  }
  let t = Math.round(p.t * 20) / 20;
  if (sh.dead) t = 0;
  else if (sh.parent >= 0 && t < 0.1) t = 0;
  else t = Math.min(0.95, Math.max(sh.parent < 0 ? 0.15 : 0.1, t));
  const gone = new Set<number>([-2]);
  let sub = 0;
  for (const c of s.shoots) {
    if ((c.parent === sh.id && c.attachT > t) || gone.has(c.parent)) { gone.add(c.id); sub++; }
  }
  const plus = sub ? _tf(" Odstraní se i {0} navazujících výhonů.", sub) : '';
  const pick: Pick = { type: 'shoot', shoot: sh.id, t };
  if (t === 0) {
    return {
      title: sh.dead ? _t("Odstranit suchou větev") : sub ? _t("Odstranit celou větev") : _t("Odstranit celý výhon"), detail: _tf("Řez u báze.{0}", plus),
      danger: '', action: { type: 'cut', shoot: sh.id, t: 0, label: sh.dead ? _t("Odstraněna suchá větev") : _t("Odstraněna větev") }, pick,
    };
  }
  const sp = speciesOf(s);
  if (sp.kind === 'leafy') {
    const pctL = Math.round((1 - t) * 100);
    const leavesLeft = sh.kind !== 'hypocotyl' && sh.needleLive > 0.02 && Math.round(sh.needleCount * t) > 0;
    const budsLeft = Math.round((sh.dormant ?? (sh.bornYear === yearOf(s.day) ? sh.needleCount : 0)) * t) > 0
      || (s.rules >= 15 && yearOf(s.day) > sh.bornYear && Math.round(sh.needleCount * t) > 0); // v15: krátké výhony pod řezem
    const kidsL = s.shoots.some((c) => c.parent === sh.id && c.attachT <= t && !c.dead) || sh.buds.some((b) => b.t <= t);
    const inLeaf = s.gdd >= sp.flushGdd && doyOf(s.day) < 230;
    let dangerL = '';
    const adv26 = s.rules >= 26 && sh.kind === 'shoot' && sh.light > P.lightLive26; // v26: obrazí i z holého dřeva
    if (!leavesLeft && !budsLeft && !kidsL && !adv26) dangerL = _t("Pod řezem nezůstane list ani živý pupen – tento úsek odumře.");
    else if (sp.dieback > 0 && yearOf(s.day) > sh.bornYear) dangerL = inLeaf ? _tf("{0}: řezaná větvička může zaschnout až k větvení.", sp.name) : _tf("{0} se má řezat jen v listu. Teď řezaná větvička nejspíš zaschne až k větvení.", sp.name);
    else if (!leavesLeft && !kidsL && sp.epicormic < 0.5 && !adv26) dangerL = _tf("{0} obráží ze starého dřeva neochotně – nový výhon tu vyrůst nemusí.", sp.name);
    let again = sp.reflush > 0 && inLeaf && s.gdd < 1150 ? _t(" Za pár týdnů z nejvyšších pupenů vyraší znovu.") : _t(" Nové výhony vyrostou z nejvyšších zbylých pupenů příští jaro.");
    // v16: starší větvička zkrácená na pupeny – předem říct, jestli má dost světla se rozvětvit
    // v24: řez mimo dobu růstu – pupeny pod řezem vyraší hned na jaře
    const winterCut = s.rules >= 24 && sh.kind === 'shoot' && !sh.buds.some((b) => b.t <= t) && (s.budSetYear === yearOf(s.day) || s.gdd < sp.flushGdd)
      && (Math.round(sh.needleCount * t) > 0 || Math.round((sh.dormant ?? 0) * t) > 0 || sh.len * t >= sp.internode * 0.4);
    if (winterCut) { again = _t(" Z pupenů pod řezem vyrostou na jaře až dva nové výhony."); if (dangerL === _t("Pod řezem nezůstane list ani živý pupen – tento úsek odumře.")) dangerL = ''; }
    else if (s.rules >= 16 && sp.epicormic < 0.5 && yearOf(s.day) > sh.bornYear && Math.round(sh.needleCount * t) > 0 && !kidsL)
      again = sh.light > 0.3 ? _t(" Z pupenů pod řezem vyrostou příští jaro až dva nové výhony.") : _tf(" Větvička je ve stínu (světlo {0} %) – po řezu se nerozvětví, pupeny jen olistí. Prosvětlete korunu nad ní.", Math.round(sh.light * 100));
    const young = sh.elong && sh.kind === 'shoot';
    return {
      title: young ? _t("Zaštípnout letorost") : sub ? _t("Zkrátit větev") : _t("Zkrátit výhon"),
      detail: `${young ? (s.rules >= 22 ? _tf("Odstraní {0} %. Výhon už nedoroste, zůstane {1}.", pctL, cm(sh.len * t)) : _tf("Odstraní {0} %. Zbytek doroste na {1}.", pctL, cm(sh.targetLen * t))) : _tf("Zůstane {0} z {1}.", cm(sh.len * t), cm(sh.len))}${plus}${leavesLeft || budsLeft || winterCut ? again : adv26 ? _t(" Pod řezem nezbyl list ani pupen, ale dřevo je živé a na světle – založí u řezu nový pupen a obrazí.") : ''}`,
      danger: dangerL, pick,
      action: { type: 'cut', shoot: sh.id, t, label: young ? _tf("Zaštípnut letorost o {0} %", pctL) : sub ? _tf("Zkrácena větev o {0} %", pctL) : _tf("Zkrácen výhon o {0} %", pctL) },
    };
  }
  const bare = sh.kind === 'shoot' && !sh.split ? P.bareBase : 0;
  const needlesLeft = sh.kind !== 'hypocotyl' && sh.needleLive > 0.02 && Math.round((sh.needleCount * Math.max(0, t - bare)) / (1 - bare)) > 0;
  const kidsLeft = s.shoots.some((c) => c.parent === sh.id && c.attachT <= t && !c.dead) || sh.buds.some((b) => b.t <= t);
  const danger = needlesLeft || kidsLeft ? '' : _t("Pod řezem nezůstanou žádné jehlice – výhon odumře. Borovice z holého dřeva neobráží.");
  const pct = Math.round((1 - t) * 100);
  if (sh.elong && sh.kind === 'shoot') {
    return {
      title: _t("Zaštípnout svíčku"), detail: _tf("Odstraní {0} %. Zbytek doroste na {1} místo {2}; u řezu se v létě založí několik menších pupenů.{3}", pct, cm(sh.targetLen * t), cm(sh.targetLen), plus),
      danger, action: { type: 'cut', shoot: sh.id, t, label: _tf("Zaštípnuta svíčka o {0} %", pct) }, pick,
    };
  }
  const when = !needlesLeft ? '' : s.budSetYear < yearOf(s.day) ? _t(" Nové pupeny u řezu se založí ještě letos v létě.") : _t(" Nové pupeny u řezu se založí až příští léto.");
  return {
    title: sub ? _t("Zkrátit větev") : _t("Zkrátit výhon"), detail: _tf("Zůstane {0} z {1}.{2}{3}", cm(sh.len * t), cm(sh.len), plus, when),
    danger, action: { type: 'cut', shoot: sh.id, t, label: sub ? _tf("Zkrácena větev o {0} %", pct) : _tf("Zkrácen výhon o {0} %", pct) }, pick,
  };
}

// ---------------------------------------------------------------- UI

const slider = $<HTMLInputElement>('slider');

/** Časová osa: do 30 let ukazuje jen prvních 30 let (jemnější posuv); jakmile strom 30 let dosáhne, natáhne se na celý rozsah. */
const AXIS_SHORT = 30;
let axisEnd = 0, axisFor: Timeline | null = null;
function axisWanted(): number {
  const short = AXIS_SHORT * YEAR - 1;
  if (short >= tl.maxDay) return tl.maxDay;
  if (axisFor === tl && axisEnd === tl.maxDay) return tl.maxDay; // jednou natažená osa se u téhož stromu nevrací
  return tl.day >= short || tl.actions.some((a) => a.day >= short) ? tl.maxDay : short;
}
function buildTrack() {
  axisEnd = axisWanted(); axisFor = tl;
  slider.min = String(tl.minDay); slider.max = String(axisEnd); slider.step = '1';
  const years = $('years');
  years.innerHTML = '';
  const span = axisEnd - tl.minDay;
  const nY = Math.round((axisEnd + 1) / YEAR);
  const stepY = nY > 40 ? 10 : 5; // popisky osy po 5 nebo 10 letech (1., 10., 20. … rok)
  for (let y = 1; y <= nY - 2; y += y === 1 ? stepY - 1 : stepY) {
    const el = document.createElement('span');
    el.textContent = _tf("{0}. rok", y);
    el.style.left = `${(((y - 1) * YEAR + 180 - tl.minDay) / span) * 100}%`;
    years.appendChild(el);
  }
}

function refreshLog() {
  const log = $('log');
  log.innerHTML = '';
  const marks = $('marks');
  marks.innerHTML = '';
  const span = axisEnd - tl.minDay;
  if (!tl.actions.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = _t("Zatím bez zásahů. Najeďte myší na výhon nebo pupen a klikněte.");
    log.appendChild(li);
  }
  for (const a of [...tl.actions].reverse()) {
    const li = document.createElement('li');
    if (a.day > tl.day) li.className = 'future';
    const b = document.createElement('button');
    b.textContent = a.label || a.type;
    const sp = document.createElement('span');
    sp.textContent = fmtDate(a.day);
    b.appendChild(sp);
    b.onclick = () => { playing = false; tl.seek(a.day); refresh(); };
    li.appendChild(b);
    log.appendChild(li);
    const m = document.createElement('i');
    m.style.left = `${((a.day - tl.minDay) / span) * 100}%`;
    marks.appendChild(m);
  }
  $<HTMLButtonElement>('undo').disabled = !tl.actions.length;
}

let lastLogKey = '';
function refresh() {
  const s = tl.state;
  if (axisFor !== tl || axisEnd !== axisWanted()) { buildTrack(); lastLogKey = ''; }
  view.setState(s);
  setHover(null);
  const st = stats(s);
  const ph = phase(s);
  $('date').textContent = fmtDate(s.day);
  $('phaseName').textContent = ph.name;
  refreshPhases(s, ph.name);
  const fut = tl.futureActions();
  const fill = rootFill(s);
  const pst = potStatus(s);
  const wires = s.shoots.filter((x) => x.wire);
  const biting = wires.filter((x) => wireBiting(s, x)).length;
  const ready = wires.filter((x) => x.wire!.set >= 1).length;
  let hint = ph.hint;
  if (s.stage === 'growing') {
    if (s.stress > 0.45) hint = _t("Strom se vzpamatovává z přesazení – letos poroste slabě. Nestříhejte a nepřesazujte.");
    else if (s.rules >= 9 && pst === 3) hint = Math.floor(s.bound ?? 0) < 5
      ? _tf("Strom chřadne: už {0} roky strádá v přerostlé nádobě a odumírají mu větve. Substrát je vyčerpaný – přesaďte ho a zkraťte kořeny, jinak uhyne.", Math.floor(s.bound ?? 0))
      : _tf("Strom chřadne: už {0} let strádá v přerostlé nádobě a odumírají mu větve. Substrát je vyčerpaný – přesaďte ho a zkraťte kořeny, jinak uhyne.", Math.floor(s.bound ?? 0));
    else if (s.rules >= 9 && pst === 2) hint = _t("Kořeny přerostly nádobu a strom skoro neroste ani netloustne. Je nutné ho přesadit a zkrátit kořeny, nebo dát do větší nádoby. Po několika letech začne chřadnout.");
    else if (s.rules < 9 && fill > 1.2) hint = _t("Kořeny přerostly nádobu: voda neprotéká, strom slábne a bez přesazení se zakrácením kořenů bude chřadnout.");
    else if (biting) hint = _tf("Drát na {0} {1} zarůstá do kůry. Sundejte ho nástrojem Drát.", biting, biting === 1 ? _t("větvi") : _t("větvích"));
    else if (s.rules >= 9 ? pst === 1 : fill > P.rootBoundStart) hint = s.rules >= 9 ? _t("Nádoba je plná kořenů a růst slábne. Naplánujte na předjaří přesazení se zkrácením kořenů, nebo větší nádobu.") : _t("Nádoba je prokořeněná a růst začíná slábnout. Naplánujte přesazení na předjaří.");
    else if (s.rules >= 10 && s.shoots.filter((x) => !x.dead && x.shadedYear === yearOf(s.day) && x.needleLive > 0 && x.needleLive < 1).length >= 4) hint = _t("V koruně je místy tak husto, že vnitřní listy žloutnou a opadávají. Prosvětlete ji nástrojem Listy nebo řezem – zastíněné větvičky pak příští rok znovu olistí.");
    else if (s.rules >= 12 && s.pot !== 'ground' && weedLoad(s) / Math.max(1, s.potCap) > 0.08) hint = _tf("V nádobě roste plevel a bere kořenům {0} % místa. Vytrhejte ho pinzetou.", Math.round((weedLoad(s) / s.potCap) * 100));
    else if (ready) hint = _tf("{0} {1} tvar – drát lze sundat.", ready, ready === 1 ? _t("nadrátovaná větev už drží") : _t("nadrátované větve už drží"));
  }
  $('hint').textContent = fut ? _tf("Jste v minulosti: nový zásah přepíše {0} pozdějších zásahů v deníku.", fut) : hint;
  const sr = $('sRoots');
  const wPct = s.pot === 'ground' ? 0 : Math.round((weedLoad(s) / Math.max(1, s.potCap)) * 100);
  sr.textContent = s.pot === 'ground' ? _t("volná půda") : `${String(potById(s.potId).liters).replace('.', DEC)} l · ${Math.round(fill * 100)} %${wPct ? _tf(" (plevel {0} %)", wPct) : ''}`;
  sr.title = potById(s.potId).name + (wPct ? _tf(" – z toho {0} % zabírá plevel", wPct) : '');
  sr.className = s.rules >= 9 ? (pst >= 2 ? 'bad' : pst === 1 ? 'warn' : '') : fill > 1.2 ? 'bad' : '';
  {
    // výrazné upozornění, že je čas přesadit (pravidla v9); kliknutím se otevře přesazení
    const al = $('potAlert');
    const show = s.rules >= 9 && pst >= 2 && !repotOpen; // plná nádoba (stav 1) má jen tichou nápovědu – u bonsají je to běžný stav
    al.hidden = !show;
    $('repotBtn').classList.toggle('due', show);
    if (show) {
      al.className = pst === 3 ? 'danger' : '';
      const head = pst === 3 ? _t("Strom chřadne – přesaďte ho a zkraťte kořeny") : _t("Je nutné přesadit a zkrátit kořeny");
      const sub2 = pst === 3 ? _t("Odumírají mu větve; bez přesazení uhyne.") : _tf("Kořeny zabírají {0} % nádoby, strom skoro neroste.", Math.round(fill * 100));
      al.innerHTML = '';
      al.append(`⚠ ${head}`);
      const sm = document.createElement('small'); sm.textContent = sub2; al.appendChild(sm);
    }
  }
  const sw = $('sWires');
  sw.textContent = wires.length ? `${wires.length}${biting ? _tf(" · {0} zarůstá", biting) : ''}` : '–';
  sw.className = biting ? 'bad' : '';
  $('season').style.setProperty('--season', `var(--${ph.season})`);
  $('sHeight').textContent = s.stage === 'seed' ? '–' : cm(st.height);
  $('sDia').textContent = s.stage === 'seed' ? '–' : `${(st.baseDiameter * 10).toFixed(1).replace('.', DEC)} mm`;
  $('sShoots').textContent = String(st.shoots);
  $('sBuds').textContent = String(st.buds);
  $('sNeedles').textContent = st.needles.toLocaleString(LOCALE);
  $('sNeedlesLabel').textContent = speciesOf(s).foliageWord[0];
  $('spName').textContent = speciesOf(s).name;
  $('spLatin').textContent = _tf("{0} · ze semínka", speciesOf(s).latin);
  $('sGdd').textContent = _tf("{0} d.d.", Math.round(s.gdd).toLocaleString(LOCALE));
  {
    // v19: rovnováha kořenů a koruny (hodnota z posledního zakládání pupenů)
    const show = s.rootCap !== undefined && s.rootCap > 0;
    $('sBalL').hidden = $('sBal').hidden = !show;
    if (show) {
      // koruna a kořeny podle dnešního stavu (ne podle posledního zakládání pupenů): po řezu nebo přesazení
      // se údaj změní hned. Koruna = olistění, které strom nese (v zimě to, které vyraší), vážené světlem.
      const sp = speciesOf(s);
      let crown = 0;
      const bare = doyOf(s.day) >= sp.colorDoy || s.gdd < sp.flushGdd; // bez listí: počítá se olistění, které na jaře vyraší
      for (const q of s.shoots) {
        if (q.dead || q.needleCount <= 0 || (!bare && q.needleLive <= 0)) continue;
        const size = q.needleLen / sp.leafLen;
        crown += q.needleCount * sp.leafUnits * size * size * (bare ? 1 : q.needleLive) * (q.kind === 'shoot' ? 1 : 1.6) * (s.rules >= 10 ? P.leafComp10 : 1) * (0.25 + 0.75 * q.light);
      }
      const cap = s.pot !== 'ground' ? P.crownPerRoot19 * s.roots : s.rootCap!;
      const r = cap > 0 ? Math.round((crown / cap) * 100) : 0, v = Math.round((s.vigor ?? 1) * 100);
      $('sBal').textContent = _tf("{0} % · zásoby {1} %", Math.min(999, r), v);
      $('sBal').className = v < 30 ? 'warn' : '';
    }
  }
  slider.value = String(s.day);
  { const rs = $<HTMLSelectElement>('rules'); if (document.activeElement !== rs) rs.value = String(s.rules); } // platná pravidla k tomuto dni
  for (const b of $('toolSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  $('toolPanel').dataset.tool = tool;
  if (repotOpen) updateRepot();
  $('wireOpts').hidden = tool !== 'wire';
  $('cutOpts').hidden = tool !== 'cut';
  {
    const nW = s.pot === 'ground' ? 0 : (s.weeds ?? []).length;
    $('budOpts').hidden = tool !== 'bud' || s.rules < 12;
    const wb = $<HTMLButtonElement>('weedAll');
    wb.disabled = !nW;
    wb.textContent = nW ? _tf("Odplevelit ({0} {1})", nW, nW === 1 ? _t("rostlina") : nW < 5 ? _t("rostliny") : _t("rostlin")) : _t("Odplevelit");
  }
  {
    // nástroj Listy je jen pro olistěné druhy a pravidla v10; u borovice je na jeho místě nástroj Svíčky
    const pine = speciesOf(s).kind === 'pine';
    const leafOk = pine || (speciesOf(s).kind === 'leafy' && s.rules >= 10);
    const lb = $<HTMLButtonElement>('tool-leaf');
    lb.disabled = !leafOk;
    lb.querySelector('.tLabel')!.textContent = pine ? _t("Svíčky") : _t("Listy");
    lb.dataset.pine = String(pine);
    lb.title = pine ? _t("Zaštipování svíček: zkracuje jen letošní rostoucí výhony, větví se nedotkne") : leafOk ? _t("Prosvětlování: odstraňuje listy, dřevo ani pupeny se nedotkne") : _t("Odstraňování listů je až v pravidlech v10");
    if (!leafOk && tool === 'leaf') { tool = 'cut'; for (const b of $('toolSeg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool)); $('toolPanel').dataset.tool = tool; $('cutOpts').hidden = false; }
    $('leafOpts').hidden = tool !== 'leaf' || pine;
    $('candleOpts').hidden = tool !== 'leaf' || !pine;
    keyHints?.show(tool, leafOk, pine);
    if (pine) {
      const cs = s.shoots.filter(isCandle), strong = candleCuts(cs, true).length;
      $<HTMLButtonElement>('candleAll').disabled = !candleCuts(cs).length;
      $<HTMLButtonElement>('candleStrong').disabled = !strong;
      $('candleHint').textContent = cs.length
        ? _tf("Na stromě {0}. Klik: zaštípne svíčku v místě pod kurzorem, větví se nedotkne. Ctrl + klik: svíčky na celé větvi.", cs.length === 1 ? _t("roste 1 svíčka") : cs.length < 5 ? _tf("rostou {0} svíčky", cs.length) : _tf("roste {0} svíček", cs.length))
        : _t("Teď žádné svíčky nerostou – rostou v dubnu až červnu (posuňte čas na jaro). Klik: zaštípne svíčku pod kurzorem; Ctrl + klik: svíčky na celé větvi.");
    }
    const any = leafOk && !pine && s.shoots.some((x) => leavesOn(x) > 0);
    $<HTMLButtonElement>('leafInner').disabled = !any; $<HTMLButtonElement>('leafHalf').disabled = !any;
  }
  $<HTMLButtonElement>('cleanDead').disabled = !deadwood(s).size;
  { const pb = $<HTMLButtonElement>('pinchAll'); pb.hidden = speciesOf(s).kind !== 'leafy'; if (!pb.hidden) pb.disabled = !pinchList(s).length; }
  $<HTMLButtonElement>('unwireAll').disabled = !s.shoots.some((x) => x.wire);
  {
    const nb = s.shoots.filter((x) => wireBiting(s, x)).length;
    const bb = $<HTMLButtonElement>('unwireBiting');
    bb.disabled = nb === 0;
    bb.textContent = nb ? _tf("Sundat zarůstající dráty ({0})", nb) : _t("Sundat zarůstající dráty");
  }
  $('play').textContent = playing ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', playing ? _t("Pozastavit čas") : _t("Spustit čas"));
  const banner = $('banner');
  if (s.stage === 'dead') banner.hidden = false; else if (!flashTimer) banner.hidden = true;
  if (s.stage === 'dead') banner.textContent = _t("Strom odumřel. Vraťte poslední zásah nebo se posuňte v čase zpět.");
  const key = `${tl.actions.length}:${tl.actions.filter((a) => a.day > s.day).length}`;
  if (key !== lastLogKey) { lastLogKey = key; refreshLog(); }
  // bod ohybu platí jen pro živý výhon, který ve stromě pořád je (po vrácení zásahu nebo posunu v čase nemusí)
  if (pivot) { const ps = s.shoots.find((x) => x.id === pivot!.shoot); if (!ps || ps.dead || ps.elong || tool !== 'wire') setPivot(null); else view.setPivot(pivot); }
}

const tip = $('tip');
function setHover(d: Described | null, x = 0, y = 0, touch = false) {
  hover = d ? d.pick : null;
  pending = touch ? d : null;
  view.highlight(hover, tool === 'wire' ? 0xd98324 : tool === 'leaf' ? 0x2fa860 : 0xff3b1f, !!d?.own);
  if (!d) { tip.hidden = true; return; }
  tip.hidden = false;
  tip.className = d.danger ? 'danger' : '';
  tip.innerHTML = '';
  const b = document.createElement('b'); b.textContent = d.title;
  const t = document.createElement('span'); t.textContent = d.detail;
  tip.append(b, t);
  if (d.danger) { const e = document.createElement('em'); e.textContent = d.danger; tip.appendChild(e); }
  if (touch && d.action) {
    const btn = document.createElement('button');
    btn.className = 'primary'; btn.textContent = _t("Provést");
    btn.onclick = () => { if (pending) doAction(pending); };
    tip.appendChild(btn);
  }
  const W = window.innerWidth, H = window.innerHeight;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(8, Math.min(W - r.width - 8, x + 16))}px`;
  tip.style.top = `${Math.max(8, Math.min(H - r.height - 8, y + 16))}px`;
}

function doAction(d: Described) {
  if (!d.action) return;
  tl.act(d.action);
  lastLogKey = '';
  persist();
  refresh();
}

// ---------------------------------------------------------------- ukazatel

const canvas = view.canvas;
const pointers = new Map<number, { x: number; y: number }>();
let downAt: { x: number; y: number; button: number } | null = null;
let moved = 0;
let pinch = 0;
let ctrlHeld = false; // Ctrl při řezu = celá větev k rozvětvení
let lastMouse: { ox: number; oy: number; cx: number; cy: number } | null = null;
// Shift + tažení nůžkami = řez podle linie
let cutLine: { x0: number; y0: number; cx0: number; cy0: number; cuts: { shoot: number; t: number }[] } | null = null;
const lineEl = $('cutLine');
function rehover() {
  if (!lastMouse || downAt || repotOpen) return;
  const p = pickAt(lastMouse.ox, lastMouse.oy);
  setHover(p ? describe(p) : null, lastMouse.cx, lastMouse.cy);
}
for (const ev of ['keydown', 'keyup'] as const) window.addEventListener(ev, (e) => {
  const c = e.ctrlKey || e.metaKey;
  if (c !== ctrlHeld) { ctrlHeld = c; rehover(); }
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// ---- drátování: místo, které držíte, jde přesně za kurzorem; ohýbá se úsek těsně před ním
/** Plán ohybu: který úsek se ohne (po případném rozdělení výhonu), odkud a kde ho držíme. */
interface BendPlan {
  id: number; // výhon, za který se tahá
  at: number; // kde se rozdělí (0 = nedělí se, ohýbá se od jeho nasazení)
  to: number; // kde se ohýbaná část rozdělí ještě jednou, na konci zóny (0 = nedělí se)
  z: number; // podíl délky ohýbaného úseku, přes který jde oblouk – končí v drženém místě
  base: State; tid: number; // stav po rozdělení a id ohýbaného úseku
  P: Vec3; d0: Vec3; G: Vec3; // začátek ohybu, směr větve v něm a držené místo (svět)
  gain: number; // kolikrát je ohyb větší než úhel, o který se držené místo odkloní (2 = ruka na konci oblouku)
  zone: number; // délka ohýbaného úseku v cm
  held: number; safe: number;
}
const arcZ = () => Number($<HTMLInputElement>('wArc').value) / 100;
/** Kde se větev ohne, když ji chytím v místě t: [místo rozdělení, držené místo]. */
function bendSpot(sh: State['shoots'][number], t: number): [number, number, number] {
  // bod ohybu položený Ctrl + klikem: větev se zalomí hned za ním (krátký oblouk) a zbytek až k ruce
  // zůstane rovný a jen se otočí – jen když držím dál od kloubu než on
  // (stačí držet kousek za bodem – u bodu těsně před koncem silného dřeva jiný kus ani není)
  if (pivot && pivot.shoot === sh.id && t > pivot.t + 0.004) {
    const hand = Math.min(1, Math.max(t, pivot.t + 0.03));
    const at = sh.kind === 'shoot' && pivot.t >= 0.06 && pivot.t <= 0.94 ? pivot.t : 0;
    const kink = Math.max(0.05, Math.min(0.3, 0.7 / Math.max(sh.len, 0.1))); // zalomení na ~0,7 cm
    return [at, Math.min(hand, at + kink), hand];
  }
  // držené místo: úplně u nasazení by nebyla žádná páka
  const tg = Math.min(1, Math.max(t, 0.15, Math.min(0.9, 1.2 / Math.max(sh.len, 0.1))));
  let at = tg * (1 - arcZ());
  if (sh.kind !== 'shoot' || at < 0.06 || at > 0.94) at = 0;
  return [at, tg, tg];
}
/** Je potřeba ohýbaný úsek rozdělit i na konci zóny? Ano, když dřívější oblouk pokračuje za ruku – jinak by ho
 *  nový ohyb narovnal. Vrací místo dělení v souřadnicích ohýbané části (0 = nedělit). */
function bendTo(sh: State['shoots'][number], at: number, tg: number): number {
  if (!sh.arc || sh.arc.z <= tg + 0.02 || tg >= 0.97 || sh.kind !== 'shoot') return 0;
  const to = at > 0 ? (tg - at) / (1 - at) : tg;
  return to > 0.04 && to < 0.96 ? to : 0;
}
let pivot: { shoot: number; t: number } | null = null; // bod ohybu pro příští tah (nástroj Drát, Ctrl + klik)
function setPivot(p: { shoot: number; t: number } | null) {
  pivot = p;
  view.setPivot(p);
}
/** Jen pro nápovědu při najetí (bez kopírování stromu): odkud se větev ohne, jak dlouhý úsek a kolik snese. */
function bendHint(s: State, sh: State['shoots'][number], t: number): { at: number; zone: number; safe: number } {
  const [at, tg] = bendSpot(sh, t);
  const to = bendTo(sh, at, tg);
  const part = at > 0 ? { ...sh, len: sh.len * (1 - at), arc: null } : sh;
  const z = to ? 1 : at > 0 ? Math.min(1, (tg - at) / (1 - at)) : tg;
  const zp = to ? { ...part, len: part.len * to } : part;
  return { at, zone: (tg - at) * sh.len, safe: bendLimit(s, zp, z) };
}
function planBend(s: State, id: number, t: number): BendPlan | null {
  const sh = s.shoots.find((x) => x.id === id);
  if (!sh || sh.dead || sh.elong || sh.parent < 0) return null;
  // eslint-disable-next-line prefer-const
  let [at, tg, hand] = bendSpot(sh, t);
  const to = bendTo(sh, at, tg);
  const base = structuredClone(s);
  const out = at > 0 ? splitShoot(base, id, at, !!to) : null;
  if (!out) at = 0;
  const tid = out ? out.id : id;
  // dřívější oblouk za rukou: ohýbaný úsek končí v ruce a zbytek větve se jen pootočí
  const cut2 = to ? splitShoot(base, tid, to, true) : null;
  const z = cut2 ? 1 : out ? Math.min(1, (tg - at) / (1 - at)) : tg;
  const fr = computeFrames(base), j = fr.index.get(tid)!, tgt = base.shoots[j];
  const P: Vec3 = [fr.base[j * 3], fr.base[j * 3 + 1], fr.base[j * 3 + 2]];
  // ruka dál než konec oblouku (bod ohybu): držené místo je až u ruky a ohyb vychází menší než dvojnásobek
  // odklonu – oblouk délky a a za ním rovný kus b: odklon ≈ ohyb · (a/2 + b) / (a + b)
  const zh = cut2 || hand <= tg + 1e-6 ? z : out ? Math.min(1, (hand - at) / (1 - at)) : hand;
  const a = z * tgt.len, b2 = Math.max(0, zh - z) * tgt.len;
  const gp = shootPoint(tgt, zh);
  return {
    id, at, to: cut2 ? to : 0, z, base, tid, P, d0: [...tgt.dir] as Vec3, G: [P[0] + gp[0], P[1] + gp[1], P[2] + gp[2]], zone: z * tgt.len, gain: (a + b2) / (a / 2 + b2),
    held: s.rules >= 8 ? heldArc(tgt)?.angle ?? 0 : 0, safe: bendLimit(base, tgt, z),
  };
}
/** Ohyb, po kterém držené místo míří od začátku ohybu přesně k bodu T: oblouk končí v drženém místě,
 *  jeho tětiva tedy svírá se směrem větve polovinu celkového stočení. */
function solveBend(pl: BendPlan, T: Vec3): { axis: Vec3; angle: number } {
  const v: Vec3 = [T[0] - pl.P[0], T[1] - pl.P[1], T[2] - pl.P[2]];
  const vl = Math.hypot(v[0], v[1], v[2]);
  if (vl < 1e-6) return { axis: [0, 1, 0], angle: 0 };
  const d = pl.d0, c = (d[0] * v[0] + d[1] * v[1] + d[2] * v[2]) / vl;
  const ax: Vec3 = [d[1] * v[2] - d[2] * v[1], d[2] * v[0] - d[0] * v[2], d[0] * v[1] - d[1] * v[0]];
  const al = Math.hypot(ax[0], ax[1], ax[2]);
  if (al < 1e-7 * vl) return { axis: [0, 1, 0], angle: 0 };
  const cap = pl.held + pl.safe * (pl.base.rules >= 6 ? 2 : 1.5); // dál už je prasknutí jisté
  return { axis: [ax[0] / al, ax[1] / al, ax[2] / al], angle: Math.min(pl.gain * Math.acos(Math.max(-1, Math.min(1, c))), cap) };
}
let bend: (BendPlan & { axis: Vec3; angle: number; depth: number; cx: number; cy: number; twist: number }) | null = null;
function syncArc() {
  const z = arcZ();
  $('wArcV').textContent = z >= 1 ? _t("od kloubu až k ruce") : _tf("{0} % délky před rukou", Math.round(z * 100));
}
$<HTMLInputElement>('wArc').oninput = syncArc;
syncArc();

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  downAt = { x: e.clientX, y: e.clientY, button: e.button };
  moved = 0;
  bend = null;
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
  else if (tool === 'cut' && e.shiftKey && e.button === 0 && !repotOpen) {
    cutLine = { x0: e.offsetX, y0: e.offsetY, cx0: e.clientX, cy0: e.clientY, cuts: [] };
    setHover(null);
  }
  else if (tool === 'wire' && e.button === 0 && !repotOpen) {
    // tažení za větev = ohyb drátem; tažení mimo strom otáčí pohled
    const p = view.pick(e.offsetX, e.offsetY, false, false, true); // jen výhony – pupen by chytil jiný výhon, než je zvýrazněný
    const sh = p && tl.state.shoots.find((x) => x.id === p.shoot);
    let pl = sh && p.type === 'shoot' ? planBend(tl.state, sh.id, p.t) : null;
    // bod ohybu položený na jiném úseku téže větve (drátovaná větev je rozdělená na úseky): chytím-li větev
    // kdekoli za ním, ohne se v něm – ne až v kloubu úseku, který držím
    if (sh && p.type === 'shoot' && pivot && pivot.shoot !== sh.id) {
      const piv = pivot;
      let child = sh, up = tl.state.shoots.find((x) => x.id === sh.parent);
      while (up && up.id !== piv.shoot) { child = up; const pid: number = up.parent; up = tl.state.shoots.find((x) => x.id === pid); }
      if (up && child.attachT >= piv.t - 0.02) {
        // bod u samého konce úseku = kloub s navazujícím úsekem: ohne se ten od svého začátku
        const alt = piv.t > 0.94 ? planBend(tl.state, child.id, child.id === sh.id ? p.t : 1) : planBend(tl.state, piv.shoot, 1);
        if (alt) pl = alt;
      }
    }
    if (pl) bend = { ...pl, axis: [0, 1, 0], angle: 0, depth: 0, cx: e.offsetX, cy: e.offsetY, twist: 0 };
  }
});
canvas.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (prev && pointers.size === 2) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch > 0) view.zoom(pinch / d);
    pinch = d; moved = 99; bend = null;
    return;
  }
  if (prev && downAt) {
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    moved += Math.abs(dx) + Math.abs(dy);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (moved <= 5) return;
    if (cutLine) {
      cutLine.cuts = view.lineCuts(cutLine.x0, cutLine.y0, e.offsetX, e.offsetY);
      view.highlightCuts(cutLine.cuts);
      const lx = e.clientX - cutLine.cx0, ly = e.clientY - cutLine.cy0;
      lineEl.hidden = false;
      lineEl.style.left = `${cutLine.cx0}px`; lineEl.style.top = `${cutLine.cy0}px`;
      lineEl.style.width = `${Math.hypot(lx, ly)}px`; lineEl.style.transform = `rotate(${Math.atan2(ly, lx)}rad)`;
      tip.hidden = false; tip.className = '';
      tip.textContent = cutLine.cuts.length ? _tf("Řez podle linie: {0} {1}. Pusťte tlačítko pro řez.", cutLine.cuts.length, cutLine.cuts.length === 1 ? _t("větev") : cutLine.cuts.length < 5 ? _t("větve") : _t("větví")) : _t("Řez podle linie: táhněte přes větve.");
      tip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 16)}px`; tip.style.top = `${Math.max(8, e.clientY - 44)}px`;
      return;
    }
    if (bend) {
      // Shift: svislý pohyb myši posouvá držené místo od sebe / k sobě; jinak jde přesně za kurzorem
      // Ctrl: pohyb myši do stran natáčí větev kolem její osy, ohyb zůstává, jak byl
      const twisting = e.ctrlKey || e.metaKey;
      if (twisting) bend.twist = Math.max(-Math.PI, Math.min(Math.PI, bend.twist + dx * 0.012));
      else if (e.shiftKey) bend.depth -= dy * view.cmPerPx(bend.G);
      else { bend.cx = e.offsetX; bend.cy = e.offsetY; }
      const T = view.dragPoint(bend.G, bend.cx, bend.cy, bend.depth);
      if (T) {
        if (!twisting) { const sol = solveBend(bend, T); bend.axis = sol.axis; bend.angle = sol.angle; }
        const tgt = bend.base.shoots.find((x) => x.id === bend!.tid)!;
        const risk = breakRisk(bend.base, tgt, bend.angle, bend.z, bend.axis);
        const extra = bendStress(bend.base, tgt, bend.axis, bend.angle, bend.z);
        const more = Math.abs(extra - bend.angle) > 0.02 ? _tf(", z toho nově {0}°", deg(extra)) : '';
        const tmp = structuredClone(bend.base);
        bendShoot(tmp, bend.tid, bend.axis, bend.angle, bend.z);
        const tw = Math.abs(bend.twist) > 0.01 ? bend.twist : 0;
        const twRisk = tw ? twistRisk(bend.base, tgt, tw) : 0;
        if (tw) twistShoot(tmp, bend.tid, tw);
        // živý náhled: strom se překreslí ohnutý, takže větev jde opravdu pod kurzorem (u obřích stromů jen kostra)
        view.holdCamera = true;
        if (tmp.shoots.length <= 5000) view.setState(tmp);
        view.previewState(tmp, bend.tid, risk > 0 || twRisk > 0);
        const radius = bend.angle > 0.01 ? _tf(" · poloměr {0}", cm(bend.zone / bend.angle)) : '';
        const dep = Math.abs(bend.depth) > 0.3 ? ` · ${bend.depth > 0 ? _t("od sebe") : _t("k sobě")} ${cm(Math.abs(bend.depth))}` : '';
        tip.hidden = false;
        tip.className = risk > 0 || twRisk > 0 ? 'danger' : '';
        tip.textContent = risk > 0
          ? _tf("Ohyb {0}°{1}{2}{3} · riziko prasknutí {4} % (bezpečně do {5}°)", deg(bend.angle), more, radius, dep, Math.round(risk * 100), deg(bend.safe))
          : _tf("Ohyb {0}°{1}{2}{3} · bezpečně do {4}°{5}", deg(bend.angle), more, radius, dep, deg(bend.safe), more ? _t(" navíc") : '');
        if (tw || twisting) {
          const lim = twistLimit(bend.base, tgt), had = twistStrain(tgt);
          const tt = twRisk > 0
            ? _tf("Natočení kolem osy {0}° · riziko prasknutí {1} % (bezpečně do {2}°)", deg(Math.abs(tw)), Math.round(twRisk * 100), deg(Math.max(0, lim - Math.abs(had))))
            : _tf("Natočení kolem osy {0}° · bezpečně do {1}°", deg(Math.abs(tw)), deg(Math.max(0, lim - Math.abs(had))));
          tip.textContent = bend.angle > 0.03 ? `${tip.textContent} · ${tt}` : tt;
        }
        // údaj stranou pod kurzorem, aby nezakrýval ohýbanou větev
        tip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 34)}px`;
        tip.style.top = `${Math.min(window.innerHeight - 60, e.clientY + 30)}px`;
      }
      return;
    }
    if (downAt.button === 2 || e.shiftKey) view.pan(dx, dy); else view.orbit(dx, dy);
    if (hover) setHover(null);
    return;
  }
  ctrlHeld = e.ctrlKey || e.metaKey;
  lastMouse = { ox: e.offsetX, oy: e.offsetY, cx: e.clientX, cy: e.clientY };
  if (e.pointerType === 'mouse' && !repotOpen) {
    const pTree = pickAt(e.offsetX, e.offsetY);
    const onTool = pTree ? null : view.pickTool(e.offsetX, e.offsetY);
    if (onTool) {
      setHover(null);
      canvas.style.cursor = 'pointer';
      tip.hidden = false; tip.className = '';
      tip.textContent = onTool === 'cut' ? _t("Nůžky – zaštipování, řez a vylamování pupenů") : _t("Drát – tažením za větev ji ohnete");
      tip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 16)}px`; tip.style.top = `${e.clientY - 40}px`;
      return;
    }
    canvas.style.cursor = tool === 'wire' ? 'grab' : 'crosshair';
    const p = pTree;
    // pinzeta: plevel má přednost před mechem (roste z něj)
    const wid = !p && tool === 'bud' ? view.pickWeed(e.offsetX, e.offsetY) : null;
    view.highlightWeed(wid);
    if (wid !== null) {
      const w = (tl.state.weeds ?? []).find((x) => x.id === wid);
      if (w) {
        setHover(null);
        const pct = Math.max(1, Math.round(WEEDS[w.kind].load * w.size * 100));
        tip.hidden = false; tip.className = '';
        tip.innerHTML = '';
        const b = document.createElement('b'); b.textContent = _tf("Vytrhnout plevel – {0}", WEEDS[w.kind].name.toLowerCase());
        const sp = document.createElement('span'); sp.textContent = _tf("Zabírá kořenům asi {0} % nádoby; po vytržení se místo uvolní.", pct);
        tip.append(b, sp);
        tip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 16)}px`; tip.style.top = `${Math.max(8, e.clientY - 44)}px`;
        return;
      }
    }
    if (!p && tool === 'bud' && view.pickMoss(e.offsetX, e.offsetY)) {
      setHover(null);
      tip.hidden = false; tip.className = '';
      tip.innerHTML = _t("<b>Odstranit mech</b><span>Sloupne mech z celé misky. Znovu naroste za 1–2 roky.</span>");
      tip.style.left = `${Math.min(window.innerWidth - 270, e.clientX + 16)}px`; tip.style.top = `${Math.max(8, e.clientY - 44)}px`;
      return;
    }
    setHover(p ? describe(p) : null, e.clientX, e.clientY);
  }
});
const up = (e: PointerEvent) => {
  const wasTap = downAt && moved <= 5 && pointers.size === 1 && downAt.button === 0;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = 0;
  if (!pointers.size) downAt = null;
  if (cutLine) {
    const cl = cutLine;
    cutLine = null; lineEl.hidden = true; tip.hidden = true; view.highlight(null);
    if (!wasTap && cl.cuts.length) {
      const nCut = cl.cuts.length;
      tl.act({ type: 'cutMany', cuts: cl.cuts, label: _tf("Řez podle linie ({0} {1})", nCut, nCut === 1 ? _t("větev") : nCut < 5 ? _t("větve") : _t("větví")) });
      lastLogKey = ''; persist(); refresh();
    }
    return;
  }
  ctrlHeld = e.ctrlKey || e.metaKey;
  if (bend && !wasTap) {
    const b = bend;
    bend = null;
    view.holdCamera = false;
    setHover(null);
    const tw = Math.abs(b.twist) > 0.03 ? b.twist : 0;
    if (b.angle <= 0.03 && !tw) refresh(); // nic se neohnulo – vrátit skutečný stav místo náhledu
    if (b.angle <= 0.03 && tw) {
      // jen natočení kolem osy, bez ohybu
      const newId = tl.state.nextId;
      tl.act({ type: 'twist', shoot: b.id, at: b.at || undefined, angle: tw });
      setPivot(null);
      const broke = tl.state.shoots.find((x) => x.id === (b.at ? newId : b.id))?.dead;
      tl.actions[tl.actions.length - 1].label = broke ? _tf("Větev při natočení o {0}° praskla", deg(Math.abs(tw))) : _tf("Větev natočena kolem osy o {0}°", deg(Math.abs(tw)));
      lastLogKey = '';
      persist();
      refresh();
      if (broke) flash(_t("Větev praskla a odumře. Zásah můžete vrátit."));
    }
    if (b.angle > 0.03) {
      const newId = tl.state.nextId; // rozdělený výhon dostane při zásahu právě tohle id
      tl.act({ type: 'wire', shoot: b.id, at: b.at || undefined, to: b.to || undefined, axis: b.axis, angle: b.angle, z: b.z });
      setPivot(null);
      const broke = tl.state.shoots.find((x) => x.id === (b.at ? newId : b.id))?.dead;
      tl.actions[tl.actions.length - 1].label = broke ? _tf("Větev při ohybu o {0}° praskla", deg(b.angle)) : _tf("Nadrátováno, ohyb o {0}° na {1}", deg(b.angle), cm(b.zone));
      if (tw && !broke) {
        // ohyb i natočení jedním tahem: natočení je další zásah na ohnutém úseku
        const seg = b.at ? newId : b.id;
        tl.act({ type: 'twist', shoot: seg, angle: tw });
        const broke2 = tl.state.shoots.find((x) => x.id === seg)?.dead;
        tl.actions[tl.actions.length - 1].label = broke2 ? _tf("Větev při natočení o {0}° praskla", deg(Math.abs(tw))) : _tf("Větev natočena kolem osy o {0}°", deg(Math.abs(tw)));
        if (broke2) flash(_t("Větev praskla a odumře. Zásah můžete vrátit."));
      }
      lastLogKey = '';
      persist();
      refresh();
      if (broke) flash(_t("Větev praskla a odumře. Zásah můžete vrátit."));
    }
    return;
  }
  bend = null;
  if (!wasTap || repotOpen) return;
  const p = pickAt(e.offsetX, e.offsetY);
  if (tool === 'wire' && (e.ctrlKey || e.metaKey) && p && p.type === 'shoot') {
    // bod ohybu: Ctrl + klik ho položí, druhý Ctrl + klik na stejné místo ho zruší
    const sh = tl.state.shoots.find((x) => x.id === p.shoot);
    if (sh && !sh.dead && !sh.elong && sh.parent >= 0) {
      const same = pivot && pivot.shoot === sh.id && Math.abs(pivot.t - p.t) < 0.06;
      setPivot(same ? null : { shoot: sh.id, t: p.t < 0.06 ? 0 : Math.min(0.94, p.t) });
      setHover(null);
    }
    return;
  }
  const wid = !p && tool === 'bud' ? view.pickWeed(e.offsetX, e.offsetY) : null;
  if (wid !== null) {
    const w = (tl.state.weeds ?? []).find((x) => x.id === wid);
    if (w) {
      tl.act({ type: 'weed', id: w.id, label: _tf("Vytržen plevel ({0})", WEEDS[w.kind].name.toLowerCase()) });
      view.highlightWeed(null);
      tip.hidden = true; lastLogKey = ''; persist(); refresh();
      return;
    }
  }
  if (!p && tool === 'bud' && view.pickMoss(e.offsetX, e.offsetY)) {
    tl.act({ type: 'moss', label: _t("Odstraněn mech") });
    tip.hidden = true; lastLogKey = ''; persist(); refresh();
    return;
  }
  // strom má přednost; nářadí na stole se volí jen tam, kde pod kurzorem není výhon ani pupen
  const onTool = p ? null : view.pickTool(e.offsetX, e.offsetY);
  if (onTool) { setTool(onTool); return; }
  const d = p ? describe(p) : null;
  if (e.pointerType === 'mouse') { if (d) doAction(d); }
  else setHover(d, e.clientX, e.clientY, true);
};
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); downAt = null; if (bend) { bend = null; view.holdCamera = false; refresh(); } cutLine = null; lineEl.hidden = true; });
canvas.addEventListener('pointerleave', () => { if (!pending) setHover(null); });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
window.addEventListener('resize', () => view.resize());

// ---------------------------------------------------------------- ovládání času

function go(day: number) { tl.seek(day); refresh(); }
$('play').onclick = () => { playing = !playing; acc = 0; refresh(); };
for (const b of $('speeds').querySelectorAll('button')) {
  b.onclick = () => { speed = Number(b.dataset.speed); syncSpeed(); };
}
function syncSpeed() {
  for (const b of $('speeds').querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === speed));
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-jump]')) b.onclick = () => go(tl.day + Number(b.dataset.jump));
$('j-spring').onclick = () => {
  // krokujeme, dokud nevyraší nové svíčky, a přidáme pár dní, aby byly vidět
  const f0 = tl.state.flushedYear;
  while (tl.day < tl.maxDay && tl.state.flushedYear === f0) tl.seek(tl.day + 1);
  tl.seek(tl.day + 6);
  refresh();
};
slider.oninput = () => { playing = false; go(Number(slider.value)); };
// --- nástroje a přesazení
function setTool(t: Tool) {
  if (t !== tool) setPivot(null);
  tool = t;
  canvas.style.cursor = tool === 'wire' ? 'grab' : 'crosshair';
  view.setActiveTool(t === 'wire' ? 'wire' : 'cut');
  setHover(null);
  refresh();
}
for (const b of $('toolSeg').querySelectorAll('button')) {
  b.onclick = () => setTool(b.dataset.tool as Tool);
}
// nápověda ovládání: čísla 1–4 přepínají nástroje (kromě otevřeného přesazení a překryvných obrazovek)
// ---- nastavení: zobrazení, pozadí a pracovní stůl (pamatuje se v prohlížeči)
const settings = loadSettings();
function applySettings() {
  view.setQuality(settings.quality);
  view.setShadows(settings.shadows);
  view.setProps(settings.props);
  view.setBackdrop(settings.backdrop);
  view.setTable(settings.table);
  $('keys').classList.toggle('off', !settings.keys);
  applyUiScale();
}
/** Velikost rozhraní: celé panely i texty se zvětší (CSS zoom), plocha se scénou zůstane. */
function applyUiScale() {
  document.documentElement.style.setProperty('--uis', String(settings.uiScale / 100));
  $('setScaleV').textContent = `${settings.uiScale} %`;
  fitRight();
  if (!$('shelf').hidden && benchItems.length) layoutBench();
}
{
  const panel = $('settings'), btn = $<HTMLButtonElement>('settingsBtn');
  const place = () => {
    const z = uiZoom(), r = btn.getBoundingClientRect();
    panel.style.top = `${Math.round((r.bottom + 6) / z)}px`;
    panel.style.left = `${Math.round(Math.max(8, Math.min(r.left, window.innerWidth - panel.offsetWidth * z - 8)) / z)}px`;
    panel.style.maxHeight = `${Math.round((window.innerHeight - r.bottom - 18) / z)}px`;
  };
  const open = (o: boolean) => { panel.hidden = !o; btn.setAttribute('aria-expanded', String(o)); if (o) place(); };
  btn.onclick = () => open(!!panel.hidden);
  document.addEventListener('pointerdown', (e) => { if (!panel.hidden && !panel.contains(e.target as Node) && !btn.contains(e.target as Node)) open(false); }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { open(false); btn.focus(); } });
  window.addEventListener('resize', () => { if (!panel.hidden) place(); });
  const save = () => { saveSettings(settings); sync(); };
  const sync = () => {
    for (const b of $('setQuality').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.q === settings.quality));
    $<HTMLInputElement>('setScale').value = String(settings.uiScale);
    $<HTMLInputElement>('setShadows').checked = settings.shadows;
    $<HTMLInputElement>('setKeys').checked = settings.keys;
    $<HTMLInputElement>('setProps').checked = settings.props;
    for (const b of $('setBg').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.id === settings.backdrop));
    for (const b of $('setTable').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.id === settings.table));
  };
  for (const b of $('setQuality').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => { settings.quality = b.dataset.q as Quality; view.setQuality(settings.quality); save(); };
  // posuvník velikosti: hra se zvětšuje už během tažení, uloží se po puštění. Panel Nastavení (s posuvníkem) se
  // během tažení nezvětšuje ani neposouvá – jinak by posuvník ujel zpod kurzoru a hodnota skákala tam a zpět
  {
    const scale = $<HTMLInputElement>('setScale');
    let frozen = false, raf = 0;
    const flush = () => { if (raf) { cancelAnimationFrame(raf); raf = 0; } applyUiScale(); };
    const unfreeze = () => { if (!frozen) return; frozen = false; flush(); panel.style.zoom = ''; place(); };
    scale.oninput = () => {
      if (!frozen) { frozen = true; panel.style.zoom = String(uiZoom()); }
      settings.uiScale = Number(scale.value);
      $('setScaleV').textContent = `${settings.uiScale} %`;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; applyUiScale(); });
    };
    scale.onchange = () => { save(); unfreeze(); };
    for (const ev of ['pointerup', 'pointercancel', 'blur']) scale.addEventListener(ev, unfreeze);
  }
  $<HTMLInputElement>('setShadows').onchange = (e) => { settings.shadows = (e.target as HTMLInputElement).checked; view.setShadows(settings.shadows); save(); };
  $<HTMLInputElement>('setKeys').onchange = (e) => { settings.keys = (e.target as HTMLInputElement).checked; $('keys').classList.toggle('off', !settings.keys); save(); };
  $<HTMLInputElement>('setProps').onchange = (e) => { settings.props = (e.target as HTMLInputElement).checked; view.setProps(settings.props); save(); };
  // dlaždice: najetí myší (nebo fokus) volbu ukáže, kliknutí ji uloží
  const tiles = (host: HTMLElement, list: { id: string; name: string; thumb: string }[], key: 'backdrop' | 'table', show: (id: string) => void) => {
    for (const it of list) {
      const b = document.createElement('button');
      b.className = 'tile'; b.dataset.id = it.id; b.type = 'button';
      const th = document.createElement('span'); th.className = 'th';
      th.style.backgroundImage = it.thumb.startsWith('tex/') ? `url("${it.thumb}")` : it.thumb;
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = it.name;
      b.append(th, nm);
      b.onpointerenter = b.onfocus = () => show(it.id);
      b.onpointerleave = b.onblur = () => show(settings[key]);
      b.onclick = () => { settings[key] = it.id; show(it.id); save(); };
      host.appendChild(b);
    }
  };
  tiles($('setBg'), BACKDROPS, 'backdrop', (id) => view.setBackdrop(id));
  tiles($('setTable'), TABLES, 'table', (id) => view.setTable(id));
  sync();
  applySettings();
}

keyHints = createKeyHints($('keys'), (t) => {
  if (repotOpen || !$('chooser').hidden || !$('shelf').hidden || !$('expo').hidden) return false;
  if (t === 'leaf' && $<HTMLButtonElement>('tool-leaf').disabled) { flash(_t("Odstraňování listů je až v pravidlech v10.")); return false; }
  setTool(t);
  return true;
}, { avoid: $('left'), watch: [$('left'), $('bottom'), $('ui')] });
for (const [id, k] of [['tool-cut', '1'], ['tool-bud', '2'], ['tool-leaf', '3'], ['tool-wire', '4']]) $(id).setAttribute('aria-keyshortcuts', k);
keyHints.show(tool, !$<HTMLButtonElement>('tool-leaf').disabled);
// najetí na tlačítko Drát nebo na řádek „Dráty“ zvýrazní všechny dráty na stromu
for (const el of [$('tool-wire'), $('sWires'), $('sWires').previousElementSibling as HTMLElement]) {
  el.addEventListener('pointerenter', () => view.showWires(true));
  el.addEventListener('pointerleave', () => view.showWires(false));
  el.addEventListener('focus', () => view.showWires(true));
  el.addEventListener('blur', () => view.showWires(false));
}
$('unwireBiting').onclick = () => {
  const cnt = tl.state.shoots.filter((x) => wireBiting(tl.state, x)).length;
  if (!cnt) return;
  tl.act({ type: 'unwireAll', only: 'biting', label: _tf("Sundány zarůstající dráty ({0})", cnt) });
  lastLogKey = '';
  persist();
  refresh();
};
// --- nástroj Listy: hromadné prosvětlení
function leafAct(ids: number[], keep: number, label: string) {
  tl.act({ type: 'leaf', shoots: ids, keep, label });
  lastLogKey = ''; persist(); refresh();
}
$('leafHalf').onclick = () => {
  const ids = tl.state.shoots.filter((x) => leavesOn(x) > 1).map((x) => x.id);
  if (!ids.length) { flash(_t("Strom teď nemá listy, které by šlo probrat.")); return; }
  leafAct(ids, 0.5, _tf("Částečná defoliace: ob list ({0} výhonů)", ids.length));
};
$('leafInner').onclick = () => {
  // světlo u listů se spočítá teď; odlistí se výhony, na které ho dopadá nejméně
  const s = tl.state;
  computeLeafLight(s, computeFrames(s));
  const ids = s.shoots.filter((x) => leavesOn(x) > 0 && (x.leafLight ?? 1) < 0.2).map((x) => x.id);
  if (!ids.length) { flash(_t("Koruna je dost vzdušná – dovnitř se světlo dostane i tak.")); return; }
  leafAct(ids, 0, _tf("Prosvětlen vnitřek koruny ({0} výhonů)", ids.length));
};
$('candleAll').onclick = () => {
  const cuts = candleCuts(tl.state.shoots.filter(isCandle));
  if (!cuts.length) return;
  tl.act({ type: 'cutMany', cuts, label: _tf("Zaštípnuty svíčky podle síly ({0})", cuts.length) });
  lastLogKey = ''; persist(); refresh();
};
$('candleStrong').onclick = () => {
  const cuts = candleCuts(tl.state.shoots.filter(isCandle), true);
  if (!cuts.length) return;
  tl.act({ type: 'cutMany', cuts, label: _tf("Zaštípnuty silné svíčky ({0})", cuts.length) });
  lastLogKey = ''; persist(); refresh();
};
$('weedAll').onclick = () => {
  const n = (tl.state.weeds ?? []).length;
  if (!n) return;
  const before = Math.round(rootFill(tl.state) * 100);
  tl.act({ type: 'weed', label: _tf("Odplevelení ({0} {1})", n, n === 1 ? _t("rostlina") : n < 5 ? _t("rostliny") : _t("rostlin")) });
  flash(_tf("Odplevelení: kořeny teď zabírají {0} % nádoby místo {1} %.", Math.round(rootFill(tl.state) * 100), before));
  lastLogKey = ''; persist(); refresh();
};
/** Letošní výhony na větvích (ne vrchol kmene) delší než tři pupeny: zkrátit na dva pupeny. */
function pinchList(s: State): { shoot: number; t: number }[] {
  const sp = speciesOf(s), yr = yearOf(s.day);
  if (sp.kind !== 'leafy') return [];
  // rostoucí letorost se měří konečnou délkou, na kterou by dorostl – jinak by po zaštípnutí v červnu zůstal dlouhý
  // (od v22 zaštípnutý letorost nedorůstá, takže se měří tím, co už narostlo)
  const full = (q: Shoot) => (q.elong && s.rules < 22 ? Math.max(q.len, q.targetLen) : q.len);
  return s.shoots.filter((q) => !q.dead && q.kind === 'shoot' && q.bornYear === yr && q.order > 0 && !q.tipCut && full(q) > 3.2 * sp.internode)
    .map((q) => ({ shoot: q.id, t: Math.min(0.9, Math.max(0.1, (2.3 * sp.internode) / full(q))) }));
}
$('pinchAll').onclick = () => {
  const cuts = pinchList(tl.state);
  if (!cuts.length) return;
  tl.act({ type: 'cutMany', cuts, label: _tf("Zaštípnuty letorosty na 2 pupeny ({0})", cuts.length) });
  lastLogKey = '';
  persist();
  refresh();
};
$('cleanDead').onclick = () => {
  const cnt = deadwood(tl.state).size;
  if (!cnt) return;
  tl.act({ type: 'cleanDead', label: _tf("Odstraněny suché větve ({0})", cnt) });
  lastLogKey = '';
  persist();
  refresh();
};
$('unwireAll').onclick = () => {
  const cnt = tl.state.shoots.filter((x) => x.wire).length;
  if (!cnt) return;
  tl.act({ type: 'unwireAll', label: _tf("Sundány všechny dráty ({0})", cnt) });
  lastLogKey = '';
  persist();
  refresh();
};
// --- sbírka: stromy uložené ve stavu, v jakém byly při přidání (semínko + deník zásahů do toho dne + portrét)
const SHELF = 'bonsai-collection-v1';
interface Kept { id: string; name: string; seed: number; actions: Action[]; day: number; thumb: string; height: number; savedAt: string; rules?: number; species?: string }
function loadShelf(): Kept[] {
  try { return JSON.parse(localStorage.getItem(SHELF) || '[]') as Kept[]; } catch { return []; }
}
function saveShelf(list: Kept[]): boolean {
  try { localStorage.setItem(SHELF, JSON.stringify(list)); return true; } catch { return false; }
}
function syncShelfBtn() { const n = loadShelf().length, c = $('shelfBtnCount'); c.hidden = !n; c.textContent = String(n); $('shelfBtn').setAttribute('aria-label', n ? _tf("Moje sbírka ({0})", n) : _t("Moje sbírka")); }

$('keep').onclick = async () => {
  const s = tl.state;
  if (s.stage === 'seed') { flash(_t("Semínko ještě nevyklíčilo – do sbírky přidejte až strom.")); return; }
  await view.texturesReady(tl.species, !!s.weeds?.length); // portrét až s načtenou fotografickou kůrou a listy
  if (online?.user()) {
    // přihlášený hráč: strom se uloží do účtu (náhled jako WebP)
    const btn = $<HTMLButtonElement>('keep');
    btn.disabled = true;
    try {
      const thumb = markThumb(await shrinkThumb(view.capture()), view.theta);
      await online.saveTree({ name: _tf("{0} · {1}. rok", speciesOf(s).name, yearOf(s.day) + 1), species: tl.species, seed: tl.seed, rules: tl.rules, day: s.day, actions: tl.actions.filter((a) => a.day <= s.day), thumb, height: stats(s).height });
      flash(_t("Strom je uložený ve vašem účtu. Ve sbírce ho můžete i vystavit."));
      onlineUi.refreshStats();
    } catch (e) { flash(_tf("Do účtu se strom neuložil: {0}", czError(e))); }
    btn.disabled = false;
    return;
  }
  const list = loadShelf();
  const st = stats(s);
  list.push({
    id: `${Date.now()}`, name: _tf("{0} · {1}. rok", speciesOf(s).name, yearOf(s.day) + 1), seed: tl.seed, rules: tl.rules, species: tl.species,
    actions: tl.actions.filter((a) => a.day <= s.day), day: s.day, thumb: markThumb(view.capture(), view.theta), height: st.height, savedAt: new Date().toISOString(),
  });
  if (!saveShelf(list)) { flash(_t("Sbírku se nepodařilo uložit – úložiště prohlížeče je plné nebo nedostupné.")); return; }
  syncShelfBtn();
  flash(_t("Strom je ve sbírce. Dál můžete pokračovat v pěstování."));
};

/** Vzorová sbírka: stromy vypěstované skriptem scripts/gardener.ts stejnými zásahy, jaké má hráč. */
interface Sample { id: string; name: string; style: string; about: string; seed: number; rules: number; day: number; height: number; trunk: number; actions: Action[] }
const SAMPLES = samplesJson as unknown as Sample[];
const THUMBS = sampleThumbs as Record<string, string>;

// ---- sbírka: stromy stojí na dřevěné lavici před plotem; lavice má nohy na koncích, pod ní karty se jmény a tlačítky
interface BenchItem { tree: HTMLElement; card: HTMLElement }
let benchItems: BenchItem[] = [];
let benchPer = 0;
/** Bílá cedulka se jménem druhu, opřená na lavici vedle misky. */
function placard(text: string) {
  const p = document.createElement('span');
  p.className = 'placard'; p.textContent = text;
  return p;
}
/** Rozdělí stromy do řad podle šířky okna; každá řada má svou lavici. */
function layoutBench(items = benchItems, force = true) {
  benchItems = items;
  const host = $('bench');
  const W = Math.min(1100, host.clientWidth || $('shelf').clientWidth - 32);
  const narrow = W < 560, itemW = narrow ? 150 : 220, pad = narrow ? 18 : 40;
  const per = Math.max(1, Math.floor((W - 2 * pad) / itemW));
  if (!force && per === benchPer) return;
  benchPer = per;
  host.innerHTML = '';
  host.classList.toggle('narrow', narrow);
  const div = (c: string) => { const d = document.createElement('div'); d.className = c; return d; };
  for (let i = 0; i < items.length; i += per) {
    const row = div('bRow'), trees = div('bTrees'), cards = div('bCards'), table = div('bTable');
    for (const it of items.slice(i, i + per)) { trees.appendChild(it.tree); cards.appendChild(it.card); }
    table.append(div('tTop'), div('tDrape'));
    row.append(trees, table, cards);
    host.appendChild(row);
  }
  for (const it of items) fitStand(it.tree);
}

/** Náhled stromu: kde je spodek misky a jak je miska široká (v pixelech obrázku). Náhledy mají průhledné pozadí,
 *  takže stačí najít nejnižší neprůhledný řádek a šířku neprůhledných pixelů těsně nad ním. */
const thumbCache = new Map<string, { w: number; h: number; x0: number; x1: number; yb: number; hh: number } | null>();
function analyseThumb(img: HTMLImageElement) {
  const key = `${img.src.length}:${img.src.slice(-96)}`;
  if (thumbCache.has(key)) return thumbCache.get(key)!;
  const w = img.naturalWidth, h = img.naturalHeight;
  let out: { w: number; h: number; x0: number; x1: number; yb: number; hh: number } | null = null;
  try {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const opaque = (x: number, y: number) => d[(y * w + x) * 4 + 3] > 60;
    let yb = -1;
    for (let y = h - 1; y >= 0 && yb < 0; y--) { let n = 0; for (let x = 0; x < w; x++) if (opaque(x, y) && ++n >= 3) { yb = y; break; } }
    if (yb >= 0) {
      const band = Math.max(3, Math.round(h * 0.035));
      let x0 = w, x1 = -1;
      for (let y = Math.max(0, yb - band); y <= yb; y++) for (let x = 0; x < w; x++) if (opaque(x, y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
      // spodní obrys misky je v perspektivě elipsa: kousek od kraje leží její spodek výš než uprostřed vpředu;
      // z rozdílu se odhadne její poloviční výška hh (na 8 % šířky od kraje je spodek elipsy v 54 % hh)
      const lowest = (x: number) => { for (let y = h - 1; y >= 0; y--) if (opaque(x, y)) return y; return yb; };
      const inset = Math.round((x1 - x0) * 0.08);
      const ys = (lowest(x0 + inset) + lowest(x1 - inset)) / 2;
      const hh = Math.max(0, Math.min((x1 - x0) * 0.35, (yb - ys) / 0.457));
      out = { w, h, x0, x1, yb, hh };
    }
  } catch { /* náhled nejde přečíst – stojan zůstane výchozí */ }
  thumbCache.set(key, out);
  return out;
}
/** Dřevěný stojan pod stromem: šířka podle misky a miska usazená přesně na jeho horní desku. */
function fitStand(kept: HTMLElement) {
  const img = kept.querySelector('img');
  if (!img) return;
  let stand = kept.querySelector<HTMLElement>('.stand');
  if (!stand) {
    stand = document.createElement('div');
    stand.className = 'stand';
    stand.setAttribute('aria-hidden', 'true');
    const feet = document.createElement('div');
    feet.className = 'sFeet';
    feet.append(document.createElement('i'), document.createElement('i'));
    const top = document.createElement('div'), front = document.createElement('div');
    top.className = 'sTop'; front.className = 'sFront';
    stand.append(top, front, feet);
    img.after(stand);
  }
  const apply = () => {
    const a = analyseThumb(img), bw = img.clientWidth, bh = img.clientHeight;
    if (!a || !bw || !bh) return;
    const sc = Math.min(bw / a.w, bh / a.h), offX = (bw - a.w * sc) / 2; // object-fit: contain, zarovnáno dolů a na střed
    const potW = (a.x1 - a.x0 + 1) * sc, potC = offX + ((a.x0 + a.x1 + 1) / 2) * sc;
    const sw = Math.min(bw * 0.96, Math.max(bw * 0.3, potW * 1.22 + 14));
    const dx = Math.max(-(bw - sw) / 2, Math.min((bw - sw) / 2, potC - bw / 2));
    // horní deska stojanu je o čtvrtinu hlubší než spodek misky (v perspektivě náhledu), střed spodku misky sedí
    // doprostřed desky – miska stojí na desce, nenoří se do ní ani nepřečnívá dopředu
    const hh = a.hh * sc, base = kept.closest('.expoTree') ? 15 : kept.closest('#bench.narrow') ? 7 : 10; // výchozí výška desky podle místa
    const topH = Math.max(base * 0.6, Math.min(base * 3, hh * 2.5));
    kept.style.setProperty('--sw', `${Math.round(sw)}px`);
    kept.style.setProperty('--sx', `${Math.round(dx)}px`);
    kept.style.setProperty('--topH', `${Math.round(topH)}px`);
    // průhledný okraj pod miskou se schová; nejnižší bod misky (přední okraj spodku) leží hh pod středem desky
    kept.style.setProperty('--sink', `${-Math.round((a.h - 1 - a.yb) * sc + topH / 2 + hh)}px`);
  };
  if (img.complete && img.naturalWidth) apply(); else img.addEventListener('load', apply, { once: true });
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (!$('shelf').hidden && benchItems.length) layoutBench(benchItems, false); }).observe($('shelf'));

function renderSamples() {
  $('shelfTitle').textContent = _t("Vzorová sbírka");
  onlineUi.renderUserCards();
  $('shelfEmpty').hidden = true;
  $('shelfCount').textContent = _t("stromy vypěstované ve hře, od semínka");
  const items: BenchItem[] = [];
  for (const k of SAMPLES) {
    const el = document.createElement('div');
    el.className = 'kept';
    const img = document.createElement('img');
    img.src = THUMBS[k.id] || ''; img.alt = `${_t(k.name)} – ${_t(k.style)}`;
    const card = document.createElement('div');
    card.className = 'card';
    const title = document.createElement('b');
    title.className = 'title'; title.textContent = `${_t(k.name)} · ${_t(k.style)}`;
    const about = document.createElement('p');
    about.textContent = _t(k.about);
    const info = document.createElement('small');
    info.textContent = _tf("{0}. rok · {1} · kmen {2} mm · {3} zásahů", yearOf(k.day) + 1, cm(k.height), k.trunk, k.actions.length);
    const row = document.createElement('div');
    row.className = 'row';
    const open = document.createElement('button');
    open.textContent = _t("Prohlédnout");
    let armed = 0;
    open.onclick = () => {
      if (Date.now() - armed > 10000) { armed = Date.now(); open.textContent = _t("Nahradit rozpracovaný strom?"); return; }
      lastLogKey = '';
      start({ seed: k.seed, actions: k.actions, day: k.day, rules: k.rules });
      buildTrack(); persist();
      $('shelf').hidden = true;
      flash(_t("Strom je načtený i s deníkem – posuvníkem času si projdete, jak vznikal."));
    };
    row.append(open);
    attachSpin(el, img, { key: () => `sample:${k.id}`, rec: () => ({ seed: k.seed, actions: k.actions, day: k.day, rules: k.rules, species: 'pine' }) });
    card.append(title, about, info, row);
    el.append(img, placard(SPECIES.pine.name));
    items.push({ tree: el, card });
  }
  layoutBench(items);
}
void renderSamples; // vzorová sbírka už v liště není; kód zůstává pro případné vrácení

/** Strom ve sbírce – z prohlížeče (local) nebo z účtu (cloud). */
interface ShelfEntry { key: string; name: string; thumb: string | null; species: string; seed: number; rules: number; day: number; actions: Action[]; height: number; cloud?: CloudTree }
let shelfToken = 0;
async function renderShelf() {
  $('shelfTitle').textContent = _t("Moje sbírka");
  onlineUi.renderUserCards(); // počet stromů v prohlížeči se mohl změnit (tlačítka pro nahrání / přenos)
  const token = ++shelfToken;
  const user = online?.user() ?? null;
  let entries: ShelfEntry[];
  const scores = new Map<string, { votes: number; avg: number | null }>();
  if (user) {
    $('shelfCount').textContent = _t("načítám z účtu…");
    try {
      const list = await online!.myTrees();
      if (list.some((t) => t.exhibitedAt)) for (const e of await online!.exhibition()) scores.set(e.id, { votes: e.votes, avg: e.avg });
      entries = list.map((t) => ({ key: t.id, name: t.name, thumb: t.thumb, species: t.species, seed: t.seed, rules: t.rules, day: t.day, actions: t.actions, height: t.height, cloud: t }));
    } catch (e) {
      if (token !== shelfToken) return;
      $('shelfCount').textContent = '';
      $('shelfEmpty').hidden = false;
      $('shelfEmpty').textContent = _tf("Sbírku z účtu se nepodařilo načíst: {0}", czError(e));
      layoutBench([]);
      return;
    }
  } else entries = loadShelf().map((k) => ({ key: k.id, name: k.name, thumb: k.thumb, species: k.species ?? 'pine', seed: k.seed, rules: k.rules ?? 1, day: k.day, actions: k.actions, height: k.height }));
  if (token !== shelfToken) return;
  $('shelfEmpty').hidden = entries.length > 0;
  $('shelfEmpty').textContent = user ? _t("Ve vašem účtu zatím nejsou žádné stromy. Tlačítkem „Uložit strom“ uložíte strom ve stavu, v jakém právě je.") : _t("Sbírka je zatím prázdná. Tlačítkem „Uložit strom“ uložíte strom ve stavu, v jakém právě je.");
  const n = entries.length;
  $('shelfCount').textContent = n ? `${n} ${n === 1 ? _t("strom") : n < 5 ? _t("stromy") : _t("stromů")}${user ? _t(" v účtu") : _t(" v prohlížeči")}` : '';
  const items: BenchItem[] = [];
  for (const k of entries) {
    const el = document.createElement('div');
    el.className = 'kept';
    const img = document.createElement('img');
    if (k.thumb) img.src = k.thumb;
    img.alt = k.name;
    const card = document.createElement('div');
    card.className = 'card';
    const name = document.createElement('input');
    name.value = k.name; name.id = `kept-${k.key}`; name.setAttribute('aria-label', _t("Název stromu")); name.maxLength = 60;
    name.onchange = async () => {
      const v = name.value.trim() || k.name;
      if (k.cloud) { try { await online!.renameTree(k.key, v); } catch (e) { flash(_tf("Název se neuložil: {0}", czError(e))); } }
      else { const l = loadShelf(); const x = l.find((y) => y.id === k.key); if (x) { x.name = v; saveShelf(l); } }
    };
    const info = document.createElement('small');
    const na = k.actions.length;
    info.textContent = _tf("{0} · {1} · {2} {3} · pravidla v{4}", fmtDate(k.day), cm(k.height), na, na === 1 ? _t("zásah") : na >= 2 && na <= 4 ? _t("zásahy") : _t("zásahů"), k.rules);
    const row = document.createElement('div');
    row.className = 'row';
    const open = document.createElement('button');
    open.textContent = _t("Pokračovat");
    let armedOpen = 0;
    open.onclick = () => {
      if (Date.now() - armedOpen > 10000) { armedOpen = Date.now(); open.textContent = _t("Nahradit rozpracovaný strom?"); return; }
      lastLogKey = '';
      start({ seed: k.seed, actions: k.actions, day: k.day, rules: k.rules, species: k.species });
      buildTrack(); persist();
      $('shelf').hidden = true;
    };
    row.append(open);
    if (k.cloud) {
      // výstava: strom ze sbírky jde vystavit a zase stáhnout
      const t = k.cloud, sc = scores.get(t.id);
      if (t.exhibitedAt) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = sc && sc.votes ? _tf("Na výstavě · {0} ★ ({1})", String(sc.avg ?? 0).replace('.', DEC), sc.votes) : _t("Na výstavě");
        el.appendChild(badge);
      }
      const ex = document.createElement('button');
      ex.textContent = t.exhibitedAt ? _t("Stáhnout z výstavy") : _t("Vystavit");
      ex.title = t.exhibitedAt ? _t("Strom zmizí z výstavy; získané hvězdičky vám zůstanou") : _t("Pošle strom na výstavu, kde ho ostatní hráči ohodnotí");
      ex.onclick = async () => {
        ex.disabled = true;
        try {
          await online!.setExhibited(t.id, !t.exhibitedAt);
          flash(t.exhibitedAt ? _t("Strom je stažený z výstavy.") : _t("Strom je na výstavě. Ostatní hráči ho teď mohou hodnotit."));
          onlineUi.refreshStats(); renderShelf();
        } catch (e) { flash(czError(e)); ex.disabled = false; }
      };
      row.append(ex);
    }
    const del = document.createElement('button');
    del.textContent = _t("Odebrat");
    let armedDel = 0;
    del.onclick = async () => {
      if (Date.now() - armedDel > 10000) { armedDel = Date.now(); del.textContent = k.cloud?.exhibitedAt ? _t("Odebrat i z výstavy?") : _t("Opravdu odebrat?"); return; }
      if (k.cloud) { try { await online!.deleteTree(k.key); onlineUi.refreshStats(); } catch (e) { flash(czError(e)); return; } }
      else saveShelf(loadShelf().filter((y) => y.id !== k.key));
      syncShelfBtn(); renderShelf();
    };
    row.append(del);
    // otáčení tažením; zvolený pohled jde uložit jako portrét stromu
    const pick = document.createElement('button');
    pick.textContent = _t("Nastavit jako přední pohled"); pick.hidden = true; pick.className = 'pickView';
    const spin = attachSpin(el, img, {
      key: () => `shelf:${k.key}`, rec: () => k, pickBtn: pick,
      onPick: async (frame, theta) => {
        pick.disabled = true;
        try {
          let url = markThumb(frame.toDataURL('image/png'), theta);
          if (k.cloud) { url = markThumb(await shrinkThumb(url), theta); await online!.updateThumb(k.key, url); }
          else { const l = loadShelf(), x = l.find((y) => y.id === k.key); if (x) { x.thumb = url; saveShelf(l); } }
          k.thumb = url; img.src = url;
          spin.adopt(); fitStand(el);
          flash(_t("Přední pohled uložen – takhle bude strom vidět ve sbírce i na výstavě."));
        } catch (e) { flash(czError(e)); }
        pick.disabled = false;
      },
    });
    card.append(name, info, row, pick);
    el.append(img, placard((SPECIES[k.species as keyof typeof SPECIES] ?? SPECIES.pine).name));
    items.push({ tree: el, card });
  }
  layoutBench(items);
  upgradeThumbs(entries, items, token);
}

// ---- náhledy stromů: verze pohledu (v2 = úzký objektiv z úrovně misky, sedí se stojanem ve sbírce).
// Starší náhledy se ze záznamu stromu přefotí a uloží; značka verze je parametr v adrese obrázku (data:image/…;v=2;…).
const THUMB_V = 7; // 3: nové jehličí borovice, listy a kůra břízy; 4: portréty až s načtenými texturami; 5: kůra modřínu
const thumbCurrent = (u: string | null | undefined) => !!u && u.startsWith('data:') && u.slice(0, 40).includes(`;v=${THUMB_V};`);
/** úhel pohledu, ze kterého je portrét vyfocený (parametr ;th= v adrese obrázku), nebo null */
const thumbTheta = (u: string | null | undefined) => { const m = u?.slice(0, 90).match(/;th=(-?\d+(?:\.\d+)?)/); return m ? Number(m[1]) : null; };
/** značka verze pohledu (;v=2) a úhlu (;th=); bez úhlu zůstane ten, co v adrese už je */
const markThumb = (u: string, theta?: number | null) => {
  const th = theta ?? thumbTheta(u);
  return u.replace(/^data:([^;,]+)((?:;[a-z]+=[^;,]*)*)/, `data:$1;v=${THUMB_V}${th !== null && th !== undefined ? `;th=${th.toFixed(3)}` : ''}`);
};
const PORTRAIT_THETA = 0.3; // výchozí úhel portrétu (jako u vzorové sbírky)
/** Nový portrét stromu ze záznamu (semínko + zásahy + pravidla + druh): strom se přehraje mimo rozpracovaný
 *  a vyfotí; scéna se pak vrátí k rozpracovanému stromu. */
async function renderThumb(rec: { seed: number; actions: Action[]; day: number; rules: number; species: string }, theta = PORTRAIT_THETA): Promise<string> {
  const t = new Timeline(rec.seed, rec.actions, rec.rules, rec.species);
  t.seek(rec.day);
  // fotografická kůra, listy (a modely plevele) musí být načtené, jinak by portrét měl náhradní
  await view.texturesReady(rec.species, !!t.state.weeds?.length);
  view.setState(t.state);
  const f = view.captureFrames([theta])[0];
  view.setState(tl.state);
  return markThumb(f ? f.toDataURL('image/png') : '', theta);
}

// ---- otáčení stromu ve sbírce a na výstavě: při prvním tažení se strom vyfotí dokola (SPIN_N pohledů se stejným
// záběrem), pak se při tažení jen přepínají hotové snímky. Ve vlastní sbírce jde zvolený pohled uložit jako portrét.
type TreeRec = { seed: number; actions: Action[]; day: number; rules: number; species: string };
const SPIN_N = 24;
interface Spin { key: string; frames: HTMLCanvasElement[]; th0: number }
let spinCache: Spin | null = null;
async function spinFrames(key: string, rec: TreeRec, th0: number): Promise<Spin> {
  if (spinCache?.key === key && spinCache.th0 === th0) return spinCache;
  const t = new Timeline(rec.seed, rec.actions, rec.rules, rec.species);
  t.seek(rec.day);
  await view.texturesReady(rec.species, !!t.state.weeds?.length);
  view.setState(t.state);
  const frames = view.captureFrames(Array.from({ length: SPIN_N }, (_, k) => th0 + (k / SPIN_N) * Math.PI * 2));
  view.setState(tl.state);
  spinCache = { key, frames, th0 };
  return spinCache;
}
/** Tažením myší do stran se strom otáčí. key/rec určují strom (na výstavě se mění s přepínáním), onPick uloží
 *  zvolený pohled. Vrací reset() pro výměnu stromu. */
function attachSpin(box: HTMLElement, img: HTMLImageElement, o: { key: () => string | null; rec: () => Promise<TreeRec | null> | TreeRec | null; onPick?: (frame: HTMLCanvasElement, theta: number) => void; pickBtn?: HTMLButtonElement }) {
  img.classList.add('spinnable');
  img.draggable = false;
  img.title = _t("Táhnutím do stran strom otočíte");
  let spin: Spin | null = null, idx = 0, start = 0, x0 = 0, drag = false, busy = false, cv: HTMLCanvasElement | null = null;
  const at = () => ((idx % SPIN_N) + SPIN_N) % SPIN_N;
  const draw = () => {
    if (!spin) return;
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'spinCv'; cv.setAttribute('aria-hidden', 'true'); box.appendChild(cv); }
    const r = window.devicePixelRatio || 1, cw = img.clientWidth, ch = img.clientHeight;
    Object.assign(cv.style, { left: `${img.offsetLeft}px`, top: `${img.offsetTop}px`, width: `${cw}px`, height: `${ch}px` });
    cv.width = Math.round(cw * r); cv.height = Math.round(ch * r);
    const f = spin.frames[at()], sc = Math.min(cv.width / f.width, cv.height / f.height);
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(f, (cv.width - f.width * sc) / 2, cv.height - f.height * sc, f.width * sc, f.height * sc);
    img.style.opacity = at() === 0 ? '' : '0'; // ne visibility: skrytý obrázek by přestal přijímat tažení
    cv.style.visibility = at() === 0 ? 'hidden' : '';
    if (o.pickBtn) o.pickBtn.hidden = at() === 0;
  };
  const prepare = () => {
    const key = o.key();
    if (!key || busy) return;
    busy = true; box.classList.add('spinBusy');
    // chvilka na vykreslení ukazatele, pak se strom (synchronně) vyfotí dokola
    setTimeout(async () => {
      try {
        const rec = await o.rec();
        if (rec && o.key() === key) {
          const sp2 = await spinFrames(`${key}|${rec.day}|${rec.actions.length}|${rec.rules}`, rec, thumbTheta(img.src) ?? PORTRAIT_THETA);
          if (o.key() === key) spin = sp2;
        }
      } catch { spin = null; }
      busy = false; box.classList.remove('spinBusy');
      if (spin) draw();
    }, 40);
  };
  img.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    img.setPointerCapture(e.pointerId);
    drag = true; x0 = e.clientX; start = idx;
    if (!spin) prepare();
  });
  img.addEventListener('pointermove', (e) => {
    if (!drag || !spin) return;
    const n = start - Math.round((e.clientX - x0) / 10); // tažení doprava otáčí strom doprava
    if (n !== idx) { idx = n; draw(); }
  });
  const up = () => { drag = false; };
  img.addEventListener('pointerup', up);
  img.addEventListener('pointercancel', up);
  if (o.pickBtn && o.onPick) o.pickBtn.onclick = () => { if (spin) o.onPick!(spin.frames[at()], spin.th0 + (at() / SPIN_N) * Math.PI * 2); };
  return {
    reset() { spin = null; idx = 0; img.style.opacity = ''; if (cv) cv.style.visibility = 'hidden'; if (o.pickBtn) o.pickBtn.hidden = true; },
    /** po uložení nového portrétu: zvolený snímek je nový začátek otáčení */
    adopt() { if (spin) { const k = at(); spin = { ...spin, frames: [...spin.frames.slice(k), ...spin.frames.slice(0, k)], th0: spin.th0 + (k / SPIN_N) * Math.PI * 2 }; spinCache = spin; idx = 0; draw(); } },
  };
}
/** Postupně přefotí staré náhledy ve sbírce (po jednom, ať stránka nezamrzne) a uloží je. */
async function upgradeThumbs(entries: ShelfEntry[], items: BenchItem[], token: number) {
  const todo = entries.map((e, i) => ({ e, it: items[i] })).filter((x) => !thumbCurrent(x.e.thumb));
  let done = 0;
  for (const { e, it } of todo) {
    await new Promise((r) => setTimeout(r, 40));
    if (token !== shelfToken || $('shelf').hidden) return;
    $('shelfCount').dataset.note = _tf("překresluji náhledy {0}/{1}", ++done, todo.length);
    let url: string;
    const th = thumbTheta(e.thumb) ?? PORTRAIT_THETA;
    try { url = await renderThumb(e, th); } catch { continue; }
    if (token !== shelfToken || $('shelf').hidden) return;
    if (e.cloud) {
      url = markThumb(await shrinkThumb(url), th);
      online?.updateThumb(e.key, url).catch(() => undefined);
    } else {
      const l = loadShelf(), x = l.find((y) => y.id === e.key);
      if (x) { x.thumb = url; saveShelf(l); }
    }
    e.thumb = url;
    const img = it.tree.querySelector('img');
    if (img) { img.src = url; fitStand(it.tree); }
  }
  delete $('shelfCount').dataset.note;
}
$('shelfBtn').onclick = () => { playing = false; renderShelf(); $('shelf').hidden = false; refresh(); };

// ---- online: účet hráče, sbírka v cloudu, výstava (src/online.ts, src/onlineUi.ts)
const onlineUi = initOnline(online, {
  flash,
  loadTree: (t, note) => {
    lastLogKey = '';
    start({ seed: t.seed, actions: t.actions, day: t.day, rules: t.rules, species: t.species });
    buildTrack(); persist();
    $('shelf').hidden = true;
    flash(note);
    refresh();
  },
  speciesName: (id) => (SPECIES[id as keyof typeof SPECIES] ?? SPECIES.pine).name,
  fmtDate, cm,
  localCount: () => loadShelf().length,
  uploadLocal: async () => {
    // stromy z prohlížeče se zkopírují do účtu (v prohlížeči zůstanou)
    let n = 0;
    for (const k of loadShelf()) {
      await online!.saveTree({ name: k.name, species: k.species ?? 'pine', seed: k.seed, rules: k.rules ?? 1, day: k.day, actions: k.actions, thumb: await shrinkThumb(k.thumb), height: k.height });
      n++;
    }
    return n;
  },
  userChanged: (u) => {
    $('keep').title = u ? _t("Uloží strom do vašeho účtu") : _t("Uloží strom do sbírky v tomto prohlížeči");
    if (!$('shelf').hidden && $('shelfTitle').textContent === _t("Moje sbírka")) renderShelf();
  },
  pause: () => { playing = false; },
  openTransfer: (mode) => openTransfer(mode),
  attachSpin: (box, img, key, rec) => attachSpin(box, img, { key, rec }),
  fitStand,
  thumbCurrent,
  renderThumb,
});
$('expoBtn').hidden = !online;

// ---- jazyky: vlajky na úvodní stránce a v Nastavení (změna jazyka stránku načte znovu)
const FLAGS: Record<Lang, string> = {
  cs: '<svg viewBox="0 0 30 20" aria-hidden="true"><rect width="30" height="10" fill="#fff"/><rect y="10" width="30" height="10" fill="#d7141a"/><path d="M0 0 15 10 0 20z" fill="#11457e"/></svg>',
  en: '<svg viewBox="0 0 60 30" aria-hidden="true"><clipPath id="ukS"><path d="M0 0v30h60V0z"/></clipPath><clipPath id="ukT"><path d="M30 15h30v15zv15H0zH0V0zV0h30z"/></clipPath><g clip-path="url(#ukS)"><path d="M0 0v30h60V0z" fill="#012169"/><path d="M0 0l60 30m0-30L0 30" stroke="#fff" stroke-width="6"/><path d="M0 0l60 30m0-30L0 30" clip-path="url(#ukT)" stroke="#C8102E" stroke-width="4"/><path d="M30 0v30M0 15h60" stroke="#fff" stroke-width="10"/><path d="M30 0v30M0 15h60" stroke="#C8102E" stroke-width="6"/></g></svg>',
  de: '<svg viewBox="0 0 5 3" aria-hidden="true"><rect width="5" height="1" fill="#000"/><rect y="1" width="5" height="1" fill="#dd0000"/><rect y="2" width="5" height="1" fill="#ffce00"/></svg>',
  es: '<svg viewBox="0 0 6 4" aria-hidden="true"><rect width="6" height="4" fill="#aa151b"/><rect y="1" width="6" height="2" fill="#f1bf00"/></svg>',
  fr: '<svg viewBox="0 0 3 2" aria-hidden="true"><rect width="1" height="2" fill="#0055a4"/><rect x="1" width="1" height="2" fill="#fff"/><rect x="2" width="1" height="2" fill="#ef4135"/></svg>',
  pl: '<svg viewBox="0 0 8 5" aria-hidden="true"><rect width="8" height="2.5" fill="#fff"/><rect y="2.5" width="8" height="2.5" fill="#dc143c"/></svg>',
};
for (const box of document.querySelectorAll<HTMLElement>('.langPick')) {
  for (const l of LANGS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'langBtn'; b.lang = l.id;
    b.innerHTML = FLAGS[l.id];
    const nm = document.createElement('span'); nm.textContent = l.name; // názvy jazyků v jejich vlastním jazyce
    b.appendChild(nm);
    b.setAttribute('aria-pressed', String(l.id === LANG));
    b.onclick = () => { if (l.id === LANG) return; persist(); setLang(l.id); };
    box.appendChild(b);
  }
}
// úvodní stránka: jen na bonsaier.com (ne ve hře vložené jinam, např. na claude.ai) a jen do prvního „Hrát“ v návštěvě
{
  const land = $('landing');
  let show = false;
  try {
    const q = new URLSearchParams(location.search);
    show = q.has('landing') || (window.self === window.top && /(^|\.)bonsaier\.com$/.test(location.hostname) && sessionStorage.getItem('bonsai-played') !== '1');
  } catch { show = false; }
  if (show) {
    land.hidden = false;
    playing = false;
    const go = () => {
      try { sessionStorage.setItem('bonsai-played', '1'); } catch { /* bez úložiště */ }
      land.classList.add('out');
      online?.track('play');
      setTimeout(() => { land.hidden = true; }, 360);
    };
    $('landPlay').onclick = go;
    // hráč klikl na Hrát dřív, než se hra stačila načíst (úvodní stránka webu je vidět hned)
    if ((window as { __earlyPlay?: boolean }).__earlyPlay) go();
    // přihlášení rovnou z úvodní stránky (jen na webu s účty, a když hráč ještě přihlášený není)
    const lg = $<HTMLButtonElement>('landLogin');
    lg.hidden = !online || !!online.user();
    online?.onAuth((u) => { lg.hidden = !!u; });
    lg.onclick = () => { go(); if (!online?.user()) onlineUi.openAuth('in'); };
    // dokud je úvodní stránka otevřená, klávesy hry (mezerník = čas, 1–4 = nástroje) nefungují; Enter / mezerník = Hrát
    window.addEventListener('keydown', (e) => {
      if (land.hidden || e.key === 'Tab') return;
      if ((e.key === 'Enter' || e.key === ' ') && !(e.target instanceof HTMLButtonElement && (e.target.classList.contains('langBtn') || e.target.id === 'landLogin'))) { e.preventDefault(); go(); }
      e.stopImmediatePropagation();
    }, true);
    $('landPlay').focus();
  }
  // úvodní stránka zobrazená předem (ještě před načtením hry) přechází pod správu hry
  document.documentElement.classList.remove('preland');
}

// ---- přenos sbírky kódem: stránka bez serveru (např. hra na claude.ai) → účet na webu. Kód nese jen záznamy stromů
// (semínko, zásahy, pravidla, druh) – náhledy se při importu vyfotí znovu, takže je kód malý (gzip + base64).
interface TreeRecord { name: string; species: string; seed: number; rules: number; day: number; height: number; actions: Action[] }
const XFER_GZ = 'BONSAI-SBIRKA-1:', XFER_RAW = 'BONSAI-SBIRKA-0:';
const toB64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (b: string) => Uint8Array.from(atob(b.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const out = new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
async function encodeShelf(only?: TreeRecord[]): Promise<{ code: string; n: number }> {
  const trees: TreeRecord[] = only ?? loadShelf().map((k) => ({ name: k.name, species: k.species ?? 'pine', seed: k.seed, rules: k.rules ?? 1, day: k.day, height: k.height, actions: k.actions }));
  const json = JSON.stringify({ app: 'bonsai-simulator', v: 1, trees });
  if (typeof CompressionStream !== 'undefined') {
    try { return { code: XFER_GZ + toB64(await pipe(new TextEncoder().encode(json), new CompressionStream('gzip'))), n: trees.length }; } catch { /* bez komprese */ }
  }
  return { code: XFER_RAW + json, n: trees.length };
}
// rozpracovaný strom jako kód do schránky (stejný formát jako přenos sbírky)
$('copyTree').onclick = async () => {
  const s = tl.state, msg = $('copyTreeMsg');
  const { code } = await encodeShelf([{ name: _tf("{0} · {1}. rok", speciesOf(s).name, yearOf(s.day) + 1), species: tl.species, seed: tl.seed, rules: tl.rules, day: s.day, height: stats(s).height, actions: tl.actions.filter((a) => a.day <= s.day) }]);
  let ok = false;
  try { await navigator.clipboard.writeText(code); ok = true; } catch {
    // bez přístupu ke schránce: dočasné textové pole a starý příkaz kopírování
    const ta = document.createElement('textarea'); ta.value = code; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  msg.textContent = ok ? _tf("Zkopírováno do schránky ({0} znaků). Vložte kód tam, kam ho chcete poslat.", code.length.toLocaleString(LOCALE)) : _t("Kopírování se nepovedlo – prohlížeč nepovolil přístup ke schránce.");
};
/** Záznam stromu z kódu: kód je cizí vstup, projde jen to, co má správný tvar. */
function validRecord(x: unknown): TreeRecord | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!num(r.seed, -1e15, 1e15) || !num(r.day, 0, 200 * 365) || !Array.isArray(r.actions) || r.actions.length > 50000) return null;
  if (!r.actions.every((a) => a && typeof a === 'object' && typeof (a as Action).type === 'string' && num((a as Action).day, 0, 200 * 365))) return null;
  const species = typeof r.species === 'string' && r.species in SPECIES ? r.species : 'pine';
  const rules = num(r.rules, 1, RULES_LATEST) ? Math.round(r.rules as number) : 1;
  const name = (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : `${(SPECIES[species as keyof typeof SPECIES] ?? SPECIES.pine).name}`).slice(0, 60);
  return { name, species, seed: r.seed as number, rules, day: Math.round(r.day as number), height: num(r.height, 0, 1e5) ? (r.height as number) : 0, actions: r.actions as Action[] };
}
async function decodeShelf(code: string): Promise<TreeRecord[]> {
  const c = code.trim();
  let json: string;
  if (c.startsWith(XFER_GZ)) {
    if (typeof DecompressionStream === 'undefined') throw new Error(_t("Tento prohlížeč neumí rozbalit kód – zkuste novější prohlížeč."));
    try { json = new TextDecoder().decode(await pipe(fromB64(c.slice(XFER_GZ.length)), new DecompressionStream('gzip'))); }
    catch { throw new Error(_t("Kód je neúplný nebo poškozený – zkopírujte ho znovu celý.")); }
  } else json = c.startsWith(XFER_RAW) ? c.slice(XFER_RAW.length) : c;
  let data: { trees?: unknown };
  try { data = JSON.parse(json) as { trees?: unknown }; } catch { throw new Error(_t("To není kód sbírky – zkopírujte ho celý, od „BONSAI-SBIRKA“ až do konce.")); }
  if (!data || !Array.isArray(data.trees)) throw new Error(_t("To není kód sbírky."));
  const list = data.trees.map(validRecord).filter((t): t is TreeRecord => !!t);
  if (!list.length) throw new Error(_t("V kódu nejsou žádné stromy."));
  return list.slice(0, 200);
}
let xferMode: 'export' | 'import' | 'load' = 'export';
async function openTransfer(mode: 'export' | 'import' | 'load') {
  xferMode = mode;
  playing = false;
  const area = $<HTMLTextAreaElement>('xferCode'), msg = $('xferMsg');
  msg.textContent = ''; msg.className = 'hint';
  $('xferCopy').hidden = mode !== 'export';
  $('xferImport').hidden = mode !== 'import';
  $('xferLoad').hidden = mode !== 'load';
  area.readOnly = mode === 'export';
  $('xferDlg').hidden = false;
  if (mode === 'export') {
    $('xferTitle').textContent = _t("Přenést sbírku na web");
    area.value = _t("Připravuji…");
    const { code, n } = await encodeShelf();
    area.value = code;
    $('xferText').textContent = _tf("Kód obsahuje {0} {1} ze sbírky v tomto prohlížeči. Zkopírujte ho, otevřete bonsaier.com, přihlaste se a ve Sbírce zvolte „Importovat sbírku z kódu“. Náhledy se tam vyfotí znovu.", n, n === 1 ? _t("strom") : n < 5 ? _t("stromy") : _t("stromů"));
    area.focus(); area.select();
  } else if (mode === 'load') {
    $('xferTitle').textContent = _t("Načíst strom z kódu");
    $('xferText').textContent = _t("Vložte kód stromu (vytvořený tlačítkem „Zkopírovat strom jako kód“) a potvrďte. Strom se otevře místo rozpracovaného stromu – ten si předtím případně uložte do sbírky.");
    area.value = ''; area.placeholder = 'BONSAI-SBIRKA-1:…'; area.focus();
  } else {
    $('xferTitle').textContent = _t("Importovat sbírku do účtu");
    $('xferText').textContent = _t("Vložte kód sbírky (vytvořený tlačítkem „Přenést sbírku na web“) a potvrďte. Stromy se uloží do vašeho účtu; stromy, které už v účtu jsou, se přeskočí.");
    area.value = ''; area.placeholder = 'BONSAI-SBIRKA-1:…'; area.focus();
  }
}
$('xferClose').onclick = () => { $('xferDlg').hidden = true; };
$('xferDlg').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); $('xferDlg').hidden = true; } });
$('xferCopy').onclick = async () => {
  const area = $<HTMLTextAreaElement>('xferCode'), msg = $('xferMsg');
  area.focus(); area.select();
  let ok = false;
  try { await navigator.clipboard.writeText(area.value); ok = true; } catch { try { ok = document.execCommand('copy'); } catch { ok = false; } }
  msg.textContent = ok ? _t("Zkopírováno. Teď ho vložte na bonsaier.com (Sbírka → Importovat sbírku z kódu).") : _t("Kód je označený – zkopírujte ho klávesami Ctrl+C (na Macu ⌘C).");
};
$('xferImport').onclick = async () => {
  const btn = $<HTMLButtonElement>('xferImport'), msg = $('xferMsg');
  msg.className = 'hint';
  if (!online?.user()) { msg.textContent = _t("Nejdřív se přihlaste – stromy se ukládají do účtu."); msg.className = 'hint bad'; return; }
  btn.disabled = true;
  try {
    const list = await decodeShelf($<HTMLTextAreaElement>('xferCode').value);
    const have = await online.myTrees();
    const key = (t: { seed: number; day: number; species: string; actions: Action[] }) => `${t.seed}|${t.day}|${t.species}|${t.actions.length}`;
    const known = new Set(have.map(key));
    let done = 0, skipped = 0;
    for (const t of list) {
      if (known.has(key(t))) { skipped++; continue; }
      msg.textContent = _tf("Ukládám {0}/{1}: {2}…", done + skipped + 1, list.length, t.name);
      await new Promise((r) => setTimeout(r, 30));
      let thumb: string | null = null;
      try { thumb = markThumb(await shrinkThumb(await renderThumb(t)), PORTRAIT_THETA); } catch { thumb = null; }
      await online.saveTree({ ...t, thumb });
      known.add(key(t)); done++;
    }
    const nT = (k: number) => `${k} ${k === 1 ? _t("strom") : k >= 2 && k <= 4 ? _t("stromy") : _t("stromů")}`;
    msg.textContent = done
      ? _tf("Hotovo: do účtu {0} {1}{2}.", done === 1 ? _t("uložen") : done <= 4 ? _t("uloženy") : _t("uloženo"), nT(done), skipped ? (skipped === 1 ? _tf(" ({0} už v účtu byl)", nT(skipped)) : skipped <= 4 ? _tf(" ({0} už v účtu byly)", nT(skipped)) : _tf(" ({0} už v účtu bylo)", nT(skipped))) : '')
      : _tf("Nic nového – {0}.", skipped === 1 ? _t("tento strom už v účtu je") : skipped === 2 ? _t("oba stromy už v účtu jsou") : skipped <= 4 ? _tf("všechny {0} už v účtu jsou", nT(skipped)) : _tf("všech {0} už v účtu je", nT(skipped)));
    onlineUi.refreshStats();
    if (!$('shelf').hidden && $('shelfTitle').textContent === _t("Moje sbírka")) renderShelf();
  } catch (e) { msg.textContent = _tf("Import se nepovedl: {0}", czError(e)); msg.className = 'hint bad'; }
  btn.disabled = false;
};
$('xferLoad').onclick = async () => {
  const msg = $('xferMsg');
  msg.className = 'hint';
  try {
    const t = (await decodeShelf($<HTMLTextAreaElement>('xferCode').value))[0];
    playing = false; lastLogKey = '';
    start({ seed: t.seed, actions: t.actions, day: t.day, rules: t.rules, species: t.species as Save['species'] });
    buildTrack(); persist();
    $('xferDlg').hidden = true; $('settings').hidden = true;
    flash(_tf("Strom „{0}“ načten z kódu.", t.name));
  } catch (e) { msg.textContent = _tf("Načtení se nepovedlo: {0}", czError(e)); msg.className = 'hint bad'; }
};
$('pasteTree').onclick = () => { void openTransfer('load'); };
void xferMode;
// server musí být dosažitelný (stránka vložená např. na claude.ai ho může mít zakázaný); jinak hra běží bez online části
online?.probe().then((ok) => {
  if (ok) online?.track('visit');
  if (ok || !online) return;
  online = null;
  onlineUi.disable();
  $('expoBtn').hidden = true;
  if (!$('shelf').hidden && $('shelfTitle').textContent === _t("Moje sbírka")) renderShelf();
});
$('expoBtn').onclick = () => { playing = false; onlineUi.openExpo(); refresh(); };
if (online?.kind === 'demo' && online._seed) {
  // ukázka bez serveru: vzorové stromy jako vystavené stromy ukázkových hráčů, s několika hodnoceními
  online._seed(SAMPLES.map((k, i) => ({ username: [_t("Ukázka-Jana"), _t("Ukázka-Petr"), _t("Ukázka-Eva")][i % 3], name: _t(k.style), species: 'pine', seed: k.seed, rules: k.rules, day: k.day, actions: k.actions, thumb: THUMBS[k.id] ? markThumb(THUMBS[k.id]) : null, height: k.height })),
    [[8, 9, 7, 10], [6, 7], [9, 9, 8], [5, 7, 6, 8, 7], []]);
  flash(_t("Ukázkový režim online části: účty a výstava běží jen v paměti této stránky."));
}
// přepínač verze pravidel: strom se přepočítá od semínka podle zvolených pravidel (zásahy zůstávají)
$<HTMLSelectElement>('rules').onchange = () => {
  const rules = Number($<HTMLSelectElement>('rules').value);
  lastLogKey = '';
  if (rules === RULES_LATEST && tl.state.rules >= 13 && tl.state.rules < rules) {
    // novější pravidla od dneška: dosavadní růst a zásahy zůstanou, jak jsou; strom se nepřepočítává od semínka
    tl.act({ type: 'rules', rules, label: _tf("Přechod na pravidla v{0}", rules) });
    persist(); refresh();
    flash(_tf("Od dneška strom roste podle pravidel v{0}. Dosavadní růst se nezměnil; krok jde vrátit tlačítkem Vrátit zásah.", rules));
    return;
  }
  start({ seed: tl.seed, actions: tl.actions.filter((a) => a.type !== 'rules'), day: tl.day, rules, species: tl.species });
  buildTrack(); persist();
  flash(_tf("Strom přepočítán podle pravidel v{0}. Zásahy, které v nich nenajdou svůj cíl, se neprovedou.", rules));
};
$('shelfClose').onclick = () => { $('shelf').hidden = true; };
syncShelfBtn();

// háček pro skripty (tvorba vzorové sbírky, testy v prohlížeči): načtení hry a portrét z daného úhlu
/** Vlastní kontrola ovládání drátu: jde držené místo za kurzorem? Pro každou větev se zkusí chytit ji ve 70 %
 *  délky a táhnout o 60 px čtyřmi směry. Skok = o kolik se větev pohne, když se myš ještě nehnula;
 *  odchylka směru = úhel na obrazovce mezi směrem ke kurzoru a směrem k drženému místu po ohybu. */
function wireCheck(frac = 1) {
  const slider = $<HTMLInputElement>('wArc'), keep = slider.value;
  slider.value = String(Math.round(frac * 100));
  const s = tl.state;
  const jump: number[] = [], ang: number[] = [];
  let capped = 0, split = 0;
  const grab = (pl: BendPlan, sol: { axis: Vec3; angle: number }) => {
    const tmp = structuredClone(pl.base);
    bendShoot(tmp, pl.tid, sol.axis, sol.angle, pl.z);
    const fr = computeFrames(tmp), j = fr.index.get(pl.tid)!, q = shootPoint(tmp.shoots[j], pl.z);
    return view.toScreen([fr.base[j * 3] + q[0], fr.base[j * 3 + 1] + q[1], fr.base[j * 3 + 2] + q[2]]);
  };
  for (const sh of s.shoots.filter((q) => !q.dead && !q.elong && q.parent >= 0 && q.len > 3).slice(0, 80)) {
    const pl = planBend(s, sh.id, 0.7);
    if (!pl) continue;
    if (pl.at) split++;
    const g = view.toScreen(pl.G), p = view.toScreen(pl.P);
    if (Math.hypot(g[0] - p[0], g[1] - p[1]) < 12) continue; // míří skoro přímo na kameru
    const T0 = view.dragPoint(pl.G, g[0], g[1]);
    if (!T0) continue;
    const g0 = grab(pl, solveBend(pl, T0));
    jump.push(Math.hypot(g0[0] - g[0], g0[1] - g[1]));
    const cap = pl.held + pl.safe * (s.rules >= 6 ? 2 : 1.5);
    for (const [dx, dy] of [[60, 0], [-60, 0], [0, 60], [0, -60]]) {
      const c = [g[0] + dx, g[1] + dy];
      const T = view.dragPoint(pl.G, c[0], c[1]);
      if (!T) continue;
      const sol = solveBend(pl, T);
      if (sol.angle >= cap - 1e-6) { capped++; continue; } // dál už větev nejde, směr se neposuzuje
      const g2 = grab(pl, sol);
      const a1 = Math.atan2(c[1] - p[1], c[0] - p[0]), a2 = Math.atan2(g2[1] - p[1], g2[0] - p[0]);
      let da = Math.abs(a1 - a2); if (da > Math.PI) da = 2 * Math.PI - da;
      ang.push(da * 57.3);
    }
  }
  slider.value = keep;
  const st = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return { n: b.length, median: +(b[Math.floor(b.length / 2)] ?? 0).toFixed(1), p90: +(b[Math.floor(b.length * 0.9)] ?? 0).toFixed(1), max: +(b[b.length - 1] ?? 0).toFixed(1) }; };
  return { skokNaZacatkuPx: st(jump), odchylkaSmeruStupne: st(ang), naDorazu: capped, rozdelenych: split };
}
(window as any).bonsai = {
  wireCheck,
  weedScreen: () => view.weedScreen(),
  cones: () => tl.state.shoots.filter((q) => q.cone && !q.dead).map((q) => ({ id: q.id, age: yearOf(tl.state.day) - q.bornYear })),
  // letošní svíčky a starší výhony na obrazovce (pro zkoušky nástroje Svíčky)
  shootScreen: (t = 0.6) => tl.state.shoots.filter((q) => !q.dead && q.parent >= 0).map((q) => ({ id: q.id, candle: isCandle(q), len: q.len, target: q.targetLen, p: view.shootScreen(q.id, t) })),
  // body na obrazovce, za které jde větve chytit (pro zkoušky ovládání drátu)
  wirePoints: (t = 0.7) => tl.state.shoots.filter((q) => !q.dead && !q.elong && q.parent >= 0 && q.len > 5).map((q) => { const pl = planBend(tl.state, q.id, t); return pl ? { id: q.id, order: q.order, len: q.len, g: view.toScreen(pl.G), p: view.toScreen(pl.P) } : null; }).filter(Boolean),
  load: (save: Save) => { lastLogKey = ''; start(save); buildTrack(); },
  pickCheck: (d?: number, f?: number, sh?: boolean) => view.pickCheck(d, f, sh),
  jointGap: () => ({ ...view.jointGap, attach: view.attachGap }),
  floating: () => view.floating,
  camera: (phi: number, dist: number, ty: number, theta = 0) => { view.auto = false; view.phi = phi; view.dist = dist; view.theta = theta; view.target.set(0, ty, 0); },
  state: () => tl.state,
  potMeshes: () => view.potMeshes(),
  pivot: () => pivot,
  jointInfo: () => [...view.jointInfo.entries()].map(([id, v]) => ({ id, ...v })),
  focus: (id: number, distR = 9) => view.focusShoot(id, distR),
  focusAt: (id: number, distCm: number, dy = 0, theta?: number) => { if (theta !== undefined) view.theta = theta; view.focusAt(id, distCm, dy); },
  focusJoint: (id: number, distCm = 30) => view.focusJoint(id, distCm),
  showState: (st: State) => view.setState(st),
  capture: (theta?: number, w?: number, h?: number) => { if (theta !== undefined) view.theta = theta; return view.capture(w, h); },
};

let flashTimer = 0;
function flash(text: string) {
  const el = $('banner');
  el.textContent = text; el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => { flashTimer = 0; if (tl.state.stage !== 'dead') el.hidden = true; }, 4500);
}

let rPot = 't05';
// náhled v nabídce: nádoba / barva / mech pod myší (null = ukazuje se zvolená)
let rHover: string | null = null, rGlazeHover: string | null = null, rMossHover: string | null = null;
let rGlazeV = '', rMossV: 'none' | 'keep' | 'full' = 'none';
const rLast: Record<PotType, string> = { ground: 'ground', training: 't5', bonsai: 'b15' };
const fmtNum = (x: number) => String(Math.round(x * 10) / 10).replace('.', DEC);
const fmtL = (l: number) => `${fmtNum(l)} l`;
const potDims = (p: PotSpec) => (p.shape === 'round' ? `⌀ ${fmtNum(p.a)} × ${fmtNum(p.h)} cm` : `${fmtNum(p.a)} × ${fmtNum(p.b)} × ${fmtNum(p.h)} cm`);
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
const nShapes = (n: number) => `${n} ${n === 1 ? _t("tvar") : n < 5 ? _t("tvary") : _t("tvarů")}`;
/** Misky v nabídce s daným objemem (a zvolená starší miska, pokud do mřížky objemů nepatří). */
function shapesAt(L: number): PotSpec[] {
  const cur = potById(rPot);
  const list = POT_FAMILIES.map((f) => potOf(f.id, L)).filter((p): p is PotSpec => !!p);
  if (cur.type === 'bonsai' && !cur.menu && cur.liters === L) list.unshift(cur);
  return list;
}
/** Miska zvoleného objemu: stejný tvar, když se v tom objemu vyrábí, jinak první dostupný. */
function potForVolume(L: number): PotSpec {
  const cur = potById(rPot);
  return (cur.family ? potOf(cur.family, L) : undefined) ?? shapesAt(L)[0];
}
const pkTrain = createPicker($('rTrain'), _t("Velikost nádoby"), (v) => { if (!repotOpen) return; rHover = v; updateRepot(); }, (v) => { rPot = rLast.training = v; syncRepot(); });
const pkVol = createPicker($('rVol'), _t("Objem misky"), (v) => { if (!repotOpen) return; rHover = v === null ? null : potForVolume(Number(v)).id; updateRepot(); }, (v) => { rPot = rLast.bonsai = potForVolume(Number(v)).id; syncRepot(); });
const pkShape = createPicker($('rShape'), _t("Tvar misky"), (v) => { if (!repotOpen) return; rHover = v; updateRepot(); }, (v) => { rPot = rLast.bonsai = v; syncRepot(); });
const pkGlaze = createPicker($('rGlaze'), _t("Barva misky"), (v) => { if (!repotOpen) return; rGlazeHover = v; updateRepot(); }, (v) => { rGlazeV = v; updateRepot(); });
const pkMoss = createPicker($('rMoss'), _t("Mech"), (v) => { if (!repotOpen) return; rMossHover = v; updateRepot(); }, (v) => { rMossV = v as typeof rMossV; updateRepot(); });
for (const b of $('rKind').querySelectorAll<HTMLButtonElement>('button')) {
  const kind = b.dataset.kind as PotType;
  b.onclick = () => { rHover = null; rPot = rLast[kind]; syncRepot(); };
  // najetí na druh nádoby ukáže naposledy zvolenou nádobu toho druhu
  b.onpointerenter = () => { if (!repotOpen || potById(rPot).type === kind) return; rHover = rLast[kind]; updateRepot(); };
  b.onpointerleave = () => { if (!repotOpen || rHover === null) return; rHover = null; updateRepot(); };
}
/** Nabídky nádoby, barvy a mechu podle zvolené nádoby. */
function syncRepot() {
  const cur = potById(rPot);
  rLast[cur.type] = cur.id;
  for (const b of $('rKind').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.kind === cur.type));
  $('rTrainRow').hidden = cur.type !== 'training';
  $('rBonsaiRow').hidden = cur.type !== 'bonsai';
  if (cur.type === 'training') pkTrain.set(POTS.filter((p) => p.type === 'training' && p.menu).map((p) => ({ value: p.id, label: p.name, sub: potDims(p) })), cur.id);
  if (cur.type === 'bonsai') {
    const vols = [...new Set([...POT_VOLUMES, cur.liters])].sort((a, b) => a - b);
    pkVol.set(vols.map((L) => {
      const n = shapesAt(L).length, same = cur.family ? potOf(cur.family, L) : undefined;
      return { value: String(L), label: fmtL(L), sub: same ? _tf("{0} · tento tvar {1}", nShapes(n), potDims(same)) : _tf("{0}, tento tvar ne", nShapes(n)) };
    }), String(cur.liters));
    pkShape.set(shapesAt(cur.liters).map((p) => ({ value: p.id, label: familyOf(p.family)?.name ?? p.name, sub: potDims(p), swatch: hex(p.color) })), cur.id);
  }
  pkGlaze.set(GLAZES.map((g) => ({ value: g.id, label: g.name, swatch: hex(g.id ? g.color : cur.color) })), rGlazeV);
  pkGlaze.disabled = cur.type !== 'bonsai';
  pkMoss.set([
    { value: 'none', label: _t("Bez mechu"), sub: _t("naroste sám za 1–2 roky") },
    { value: 'keep', label: _t("Vrátit původní mech") },
    { value: 'full', label: _t("Položit mech po celé misce") },
  ], rMossV);
  pkMoss.disabled = cur.type === 'ground';
  updateRepot();
}
const rIn = (id: string) => $<HTMLInputElement>(id);
const rVals = () => ({ prune: Number(rIn('rPrune').value) / 100, yaw: Number(rIn('rYaw').value), side: Number(rIn('rSide').value), fwd: Number(rIn('rFwd').value), spread: Number(rIn('rSpread').value) / 100, offX: Number(rIn('rOffX').value) / 100, offZ: Number(rIn('rOffZ').value) / 100, mound: Number(rIn('rMound').value) / 100, glaze: rGlazeV, moss: rMossV });

function updateRepot() {
  const s = tl.state, v = { ...rVals(), glaze: rGlazeHover ?? rGlazeV, moss: (rMossHover ?? rMossV) as typeof rMossV };
  // náhled i odhad zaplnění platí pro nádobu pod myší, dokud se nevybere
  const potId = rHover ?? rPot, spec = potById(potId);
  view.previewPot(potId);
  $('rDims').textContent = spec.type === 'bonsai' ? potDims(spec) : '';
  $('rPruneV').textContent = `${Math.round(v.prune * 100)} %`;
  $('rYawV').textContent = `${v.yaw}°`;
  $('rSideV').textContent = v.side ? `${Math.abs(v.side)}° ${v.side < 0 ? _t("vlevo") : _t("vpravo")}` : '0°';
  $('rSpreadV').textContent = `${Math.round(v.spread * 100)} %`;
  $('rFwdV').textContent = v.fwd ? `${Math.abs(v.fwd)}° ${v.fwd < 0 ? _t("dozadu") : _t("dopředu")}` : '0°';
  view.previewRotation(v.yaw, v.fwd, -v.side);
  view.previewRoots(v.spread, [v.offX, v.offZ]);
  view.previewSoil({ mound: spec.type === 'ground' ? 0 : v.mound, glaze: v.glaze, moss: spec.type === 'ground' || v.moss === 'none' ? 0 : v.moss === 'full' ? 1 : mossCover(s) });
  $('rMoundV').textContent = v.mound ? `${Math.round(v.mound * 100)} %` : _t("rovný");
  rIn('rMound').disabled = spec.type === 'ground';
  const offTxt = (x: number, neg: string, pos: string) => (x ? `${Math.round(Math.abs(x) * 100)} % ${x < 0 ? neg : pos}` : _t("střed"));
  $('rOffXV').textContent = offTxt(v.offX, _t("vlevo"), _t("vpravo"));
  $('rOffZV').textContent = offTxt(v.offZ, _t("dozadu"), _t("dopředu"));
  const info = $('rInfo');
  info.innerHTML = '';
  const line = (t: string, bad = false) => { const e = document.createElement(bad ? 'b' : 'span'); e.textContent = t + ' '; if (bad) e.className = 'bad'; info.appendChild(e); };
  if (s.stage === 'seed') { line(_t("Semínko zatím nevyklíčilo – nádobu lze zvolit bez rizika.")); $<HTMLButtonElement>('rOk').disabled = false; return; }
  const season = repotSeason(s);
  const total = s.stress + repotStress(s, v.prune);
  const after = spec.type === 'ground' ? 0 : (s.roots * (1 - v.prune)) / potCapFor(potId);
  if (spec.type === 'ground') line(_t("Ve volné půdě kořeny nic neomezuje – strom sílí nejrychleji, ale roste do výšky a jehlice má dlouhé."));
  else {
    const wp = Math.round((weedLoad(s) / Math.max(1, s.potCap)) * 100);
    line(_tf("Kořeny teď zaplňují nádobu z {0} %{1}, v nové ({2} l) zaplní {3} %.", Math.round(rootFill(s) * 100), wp ? _tf(" (z toho plevel {0} % – v čerstvém substrátu nebude)", wp) : '', String(spec.liters).replace('.', DEC), Math.round(after * 100)));
    if (s.rules >= 9) {
      const ailing = potStatus(s) >= 2;
      if (after >= 1.2) line(ailing ? _t("To nestačí: kořeny se do nádoby nevejdou a strom bude strádat dál. Zakraťte je víc nebo zvolte větší nádobu.") : _t("Kořeny se do této nádoby nevejdou – zakraťte je víc nebo zvolte větší."), true);
      else if (after >= 1) line(ailing ? _t("Chřadnutí se zastaví, ale nádoba bude hned plná a strom poroste pomalu. Lepší je zkrátit kořeny víc nebo zvolit větší nádobu.") : _t("Nádoba bude hned plná a růst pomalý – zakraťte kořeny víc nebo zvolte větší."), true);
      else if (after > 0.7) line(ailing ? _t("Strom se vzpamatuje, ale nádoba bude brzy zase plná.") : _t("Nádoba bude brzy plná – počítejte s dalším přesazením za rok až dva."));
      else if (ailing) line(_t("Kořeny se do nádoby pohodlně vejdou – strom se vzpamatuje a znovu poroste."));
    } else if (after > 1.2) line(_t("Kořeny se do této nádoby nevejdou – zakraťte je víc nebo zvolte větší."), true);
    else if (after > P.rootBoundStart) line(_t("Nádoba bude hned těsná – zakraťte kořeny víc nebo zvolte větší."), true);
  }
  line(_tf("Termín: {0}.", season.name), season.k > 1.5);
  if (total >= 1) line(_t("Takový zásah strom nepřežije."), true);
  else if (total > 0.7) line(_t("Stres vysoký: příští rok skoro neporoste."), true);
  else if (total > 0.4) line(_t("Stres střední: růst příští rok znatelně zeslábne."));
  else line(_t("Stres nízký."));
  if (v.prune > 0.5 && speciesOf(s).kind === 'pine') line(_t("Borovice žije s houbami na kořenech (mykorhiza). Část kořenového balu má vždy zůstat netknutá."));
}

function closeRepot() {
  for (const pk of [pkTrain, pkVol, pkShape, pkGlaze, pkMoss]) pk.close();
  repotOpen = false;
  $('repotBtn').setAttribute('aria-pressed', 'false');
  rHover = rGlazeHover = rMossHover = null;
  $('repot').hidden = true;
  document.body.classList.remove('repotting');
  view.previewRotation(0, 0, 0);
  view.previewRoots(0, null);
  view.previewSoil(null);
  view.previewPot(null);
  refresh();
}
$('potAlert').onclick = () => { if (!repotOpen) $('repotBtn').click(); };
$('repotBtn').onclick = () => {
  if (repotOpen) { closeRepot(); return; }
  repotOpen = true; playing = false;
  $('repotBtn').setAttribute('aria-pressed', 'true');
  rPot = tl.state.potId;
  rHover = rGlazeHover = rMossHover = null;
  rIn('rPrune').value = tl.state.pot === 'ground' || tl.state.stage === 'seed' ? '0' : '30';
  rIn('rYaw').value = '0'; rIn('rSide').value = '0'; rIn('rFwd').value = '0'; rIn('rSpread').value = '0';
  rIn('rOffX').value = String(Math.round((tl.state.potOffset?.[0] ?? 0) * 100)); rIn('rOffZ').value = String(Math.round((tl.state.potOffset?.[1] ?? 0) * 100));
  rIn('rMound').value = String(Math.round((tl.state.mound ?? 0) * 100));
  rGlazeV = tl.state.glaze ?? '';
  rMossV = 'none';
  $('repot').hidden = false;
  document.body.classList.add('repotting');
  $('repot').scrollTop = 0;
  syncRepot();
  view.front();
  setHover(null);
  refresh();
  fitRight();
};
/** Pravý sloupec: když se panely nevejdou nad časovou osu, sloupec se dá rolovat kolečkem. */
function fitRight() {
  const right = $('right');
  right.classList.remove('scroll');
  if (right.scrollHeight > right.clientHeight + 1) right.classList.add('scroll');
}
{
  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; fitRight(); }); };
  window.addEventListener('resize', later);
  if (typeof ResizeObserver !== 'undefined') { const ro = new ResizeObserver(later); for (const el of $('right').children) ro.observe(el); ro.observe($('ui')); }
  later();
}
for (const id of ['rPrune', 'rYaw', 'rSide', 'rFwd', 'rSpread', 'rOffX', 'rOffZ', 'rMound']) rIn(id).oninput = updateRepot;
$('rCancel').onclick = closeRepot;
$('rOk').onclick = () => {
  const v = rVals();
  const spec = potById(rPot);
  const parts = [spec.name.toLowerCase()];
  if (v.prune) parts.push(_tf("kořeny −{0} %", Math.round(v.prune * 100)));
  if (v.yaw) parts.push(_tf("otočení {0}°", v.yaw));
  if (v.side || v.fwd) parts.push(_tf("náklon {0}°", Math.round(Math.hypot(v.side, v.fwd))));
  if (v.spread) parts.push(_t("kořeny rozprostřeny"));
  if (v.offX || v.offZ) parts.push(_t("mimo střed nádoby"));
  if (v.mound && spec.type !== 'ground') parts.push(_t("substrát navršen"));
  if (v.moss !== 'none' && spec.type !== 'ground') parts.push(v.moss === 'full' ? _t("položen mech") : _t("mech vrácen"));
  tl.act({ type: 'repot', pot: spec.type, potId: spec.id, prune: v.prune, yaw: v.yaw, tiltX: v.fwd, tiltZ: -v.side, spread: v.spread, offX: v.offX, offZ: v.offZ, mound: spec.type === 'ground' ? 0 : v.mound, glaze: v.glaze, moss: v.moss, label: _tf("Přesazeno: {0}", parts.join(', ')) });
  lastLogKey = '';
  persist();
  closeRepot();
};
$('undo').onclick = () => { tl.undo(); lastLogKey = ''; persist(); refresh(); };
$('center').onclick = () => view.recenter();
function syncThemeButtons() { for (const b of $('themeSeg').querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.themeMode === themeMode)); }
function setTheme(mode: ThemeMode) {
  if (mode === themeMode) return;
  themeMode = mode;
  const root = document.documentElement;
  root.classList.add('themefx'); window.setTimeout(() => root.classList.remove('themefx'), 500);
  setThemeAttr(mode);
  try { localStorage.setItem(THEME_KEY, mode); } catch { /* bez uložení */ }
  syncThemeButtons();
  view.applyTheme();
}
for (const b of $('themeSeg').querySelectorAll<HTMLButtonElement>('button')) b.onclick = () => { setTheme(b.dataset.themeMode as ThemeMode); b.blur(); };
// přepnutí vzhledu systému za běhu (jen v režimu „podle systému“)
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themeMode === 'auto') { document.documentElement.classList.add('themefx'); window.setTimeout(() => document.documentElement.classList.remove('themefx'), 500); view.applyTheme(); } });
syncThemeButtons();
let windOn = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const syncWind = () => { view.setWind(windOn); $('wind').setAttribute('aria-pressed', String(windOn)); };
$('wind').onclick = () => { windOn = !windOn; syncWind(); };
syncWind();
$('moreBtn').onclick = () => document.body.classList.toggle('more');
// nové semínko: výběr druhu
/** Nádoby nabízené pro výsev: kelímek (výchozí), pěstební nádoby, volná půda a několik bonsajových misek. */
const START_POTS = (): { id: string; name: string }[] => [
  ...POTS.filter((p) => p.type === 'training').map((p) => ({ id: p.id, name: p.name })),
  ...POTS.filter((p) => p.type === 'ground').map((p) => ({ id: p.id, name: p.name })),
  ...[1, 2.5, 6].map((l) => potOf('oval', l)).filter((p) => !!p).map((p) => ({ id: p!.id, name: _tf("Bonsajová miska: {0}", p!.name) })),
];
/** hráč už na dotaz „uložit rozpracovaný strom?“ odpověděl – tlačítko Zasadit se neptá podruhé */
let replaceOk = false;
function renderChooser() {
  const list = $('speciesList');
  list.innerHTML = '';
  const potSel = $<HTMLSelectElement>('startPot');
  if (!potSel.options.length) for (const p of START_POTS()) potSel.add(new Option(p.name, p.id));
  if (!potSel.value) potSel.value = START_POT;
  for (const id of SPECIES_ORDER) {
    const sp = SPECIES[id];
    const card = document.createElement('div');
    card.className = 'spCard';
    const name = document.createElement('b'); name.textContent = sp.name;
    const latin = document.createElement('i'); latin.textContent = sp.latin;
    const about = document.createElement('p'); about.textContent = sp.about;
    const care = document.createElement('p'); care.className = 'care'; care.textContent = sp.care;
    const btn = document.createElement('button');
    btn.className = 'primary'; btn.textContent = _t("Zasadit semínko"); btn.id = `plant-${id}`;
    let armed = 0;
    const fresh = replaceOk || (tl.state.stage === 'seed' && !tl.actions.length);
    btn.onclick = () => {
      if (!fresh && Date.now() - armed > 10000) { armed = Date.now(); btn.textContent = _t("Nahradit rozpracovaný strom?"); return; }
      lastLogKey = '';
      tl = new Timeline(Math.floor(Math.random() * 1e9), [], RULES_LATEST, id);
      online?.track('plant', id);
      // jiná nádoba než sadbovací kelímek: volba při výsevu nic nestojí (zásah hned první den)
      if (potSel.value && potSel.value !== START_POT) { const pot = potById(potSel.value); tl.act({ type: 'repot', pot: pot.type, potId: pot.id, prune: 0, label: _tf("Zaseto: {0}", pot.name) }); }
      $<HTMLSelectElement>('rules').value = String(tl.rules);
      view.recenter();
      buildTrack(); persist(); refresh();
      $('chooser').hidden = true;
    };
    card.append(name, latin, about, care, btn);
    list.appendChild(card);
  }
}
/** Nový strom: je-li rozpracovaný strom (už vyklíčený), nejdřív se zeptat, jestli ho uložit do sbírky. */
function openChooser() {
  playing = false;
  const show = () => { renderChooser(); $('chooser').hidden = false; refresh(); };
  replaceOk = false;
  if (tl.state.stage === 'seed') { show(); return; }
  const dlg = $('askSave');
  const done = (go: boolean) => { dlg.hidden = true; if (go) { replaceOk = true; show(); } };
  $('askSaveYes').onclick = async () => {
    const b = $<HTMLButtonElement>('askSaveYes'); b.disabled = true;
    try { await ($('keep').onclick as unknown as () => Promise<void>)(); } finally { b.disabled = false; }
    done(true);
  };
  $('askSaveNo').onclick = () => done(true);
  $('askSaveCancel').onclick = () => done(false);
  dlg.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
  dlg.hidden = false;
  $('askSaveYes').focus();
}
$('reset').onclick = openChooser;
$('shelfNew').onclick = () => { $('shelf').hidden = true; openChooser(); };
$('chooserClose').onclick = () => { $('chooser').hidden = true; };
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  if (e.key === 'Escape' && pivot) setPivot(null);
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); $('undo').click(); }
});

let last = performance.now();
let lastSave = 0;
function loop(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (playing) {
    const s = tl.state;
    const doy = doyOf(s.day);
    const dormant = s.stage !== 'seed' && (doy > P.shedEndDoy + 5 || s.gdd < P.flushGdd - 25) ? 4 : 1; // zima běží rychleji
    acc += dt * speed * dormant;
    const n = Math.floor(acc);
    if (n > 0) {
      acc -= n;
      if (tl.day + n >= tl.maxDay) playing = false;
      go(tl.day + n);
      if (now - lastSave > 3000) { lastSave = now; persist(); }
    }
  }
  if ($('shelf').hidden && $('chooser').hidden && $('expo').hidden) view.frame(); // při prohlížení sbírky, výstavy a výběru druhu scéna stojí
  requestAnimationFrame(loop);
}

const hot = (window as any).claude?.hot;
hot?.snapshot?.(() => ({ seed: tl.seed, actions: tl.actions, day: tl.day, rules: tl.rules, species: tl.species }));
start(loadSave());
buildTrack();
syncSpeed();
refresh();
requestAnimationFrame(loop);
