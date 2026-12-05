// Růstové jádro: jeden krok = jeden den. Čistá funkce nad stavem, bez vazby na vykreslování.

import type { Bud, BudKind, Shoot, State, Vec3 } from './types';
import { P, POT, POT_GROWTH_V1, RULES_LATEST, START_DOY, START_POT, WEEDS, WEED_MAX, WEED_RATE, WeedKind, potById } from './params';
import { temperature } from './climate';
import { Species, speciesOf } from './species';
import { computeLeafLight, computeLight } from './light';
import {
  UP, YEAR, add, clamp, computeFrames, potCapFor, potExhaust, rootBoundFactor, weedLoad, mossCover, radiusOf, doyOf, indexMap, norm, ownFoliage, rnd, scale, smooth, tilt, yearOf,
} from './util';

const potGrowth = (s: State) => (s.rules >= 2 ? POT[s.pot].growth : POT_GROWTH_V1[s.pot]);
// v9: přerostlá nádoba zkracuje nejdelší možný výhon (strměji než celkový růst), zmenšuje listy a brzdí tloustnutí
const shootCap9 = (s: State) => (s.rules >= 9 ? Math.max(P.leaderFloor9, Math.pow(rootBoundFactor(s) * potExhaust(s), P.leaderPow9)) : 1);
const leafShrink9 = (s: State) => (s.rules >= 9 ? 1 - P.leafShrink9 * (1 - rootBoundFactor(s)) : 1);
const thick9 = (s: State) => (s.rules >= 9 ? P.thickFloor9 + (1 - P.thickFloor9) * rootBoundFactor(s) * potExhaust(s) : 1);

export function createState(seed: number, rules = RULES_LATEST, species = 'pine'): State {
  return {
    seed, rules, species, day: START_DOY, gdd: 0, nextId: 1, pot: 'training', stage: 'seed', shoots: [],
    flushedYear: 0, budSetYear: -1, budSetGdd: 0, production: 0, budget: 0,
    roots: 0, potCap: potCapFor(START_POT), potId: START_POT, nebari: [], stress: 0, repotDay: START_DOY,
  };
}

function newShoot(s: State, o: Partial<Shoot>): Shoot {
  const sh: Shoot = {
    id: s.nextId++, parent: -1, attachT: 1, dir: [0, 1, 0], order: 0, isMain: true, kind: 'shoot',
    bornYear: yearOf(s.day), bornDay: s.day, targetLen: 1, len: 0, elong: true, delay: 0, gdd0: s.gdd,
    needleCount: 0, needleLen: 0, needleLive: 1, shedding: false, area: 0, dead: false, deadYear: -1,
    tipCut: false, stimulus: 0, light: 1, fol: 0, wire: null, arc: null, scar: false, male: false, cone: false, buds: [], ...o,
  };
  s.shoots.push(sh);
  return sh;
}

const r0Area = (len: number) => {
  const r = P.shootRadius0 + P.shootRadiusPerLen * len;
  return Math.PI * r * r;
};

// ---------------------------------------------------------------- semenáček

function germinate(s: State) {
  s.stage = 'growing';
  // povrchové kořeny: 5–7 směrů, nestejně dlouhé a silné (pěstitel je může při přesazení rozprostřít)
  const cnt = 5 + Math.floor(rnd(s.seed, 501, 1) * 3);
  for (let k = 0; k < cnt; k++) s.nebari.push({
    az: (k / cnt) * 6.2832 + (rnd(s.seed, 502, k) - 0.5) * 0.9,
    len: 2.4 + 2.8 * rnd(s.seed, 503, k), thick: 0.34 + 0.22 * rnd(s.seed, 504, k), id: k,
  });
  const sp = speciesOf(s);
  if (sp.kind === 'leafy') {
    // dělohy: u většiny listnáčů dvě (nadzemní klíčení); dub klíčí podzemně a dělohy zůstávají v žaludu
    newShoot(s, {
      kind: 'hypocotyl', dir: norm([(rnd(s.seed, 1, 1) - 0.5) * 0.12, 1, (rnd(s.seed, 1, 2) - 0.5) * 0.12]),
      targetLen: sp.hypocotylLen * (0.85 + 0.3 * rnd(s.seed, 1, 3)), needleCount: sp.cotyledons, needleLen: sp.cotyledonLen,
      area: Math.PI * 0.05 * 0.05,
    });
    return;
  }
  const lean = (rnd(s.seed, 1, 1) - 0.5) * 0.12;
  newShoot(s, {
    kind: 'hypocotyl', dir: norm([lean, 1, (rnd(s.seed, 1, 2) - 0.5) * 0.12]),
    targetLen: P.hypocotylLen + rnd(s.seed, 1, 3) * 0.8,
    needleCount: 5 + Math.floor(rnd(s.seed, 1, 4) * 3), // dělohy: 4–7, nejčastěji 5–6
    needleLen: 2.2, area: Math.PI * 0.05 * 0.05,
  });
}

function startEpicotyl(s: State, hyp: Shoot) {
  const sp = speciesOf(s);
  if (sp.kind === 'leafy') {
    const len = sp.epicotylLen * (0.8 + 0.4 * rnd(s.seed, 2, 1)) * (0.6 + 0.4 * potGrowth(s));
    const per = sp.phyllotaxis === 'opposite' ? 2 : 1;
    newShoot(s, {
      kind: 'epicotyl', parent: hyp.id, dir: norm(add(hyp.dir, [0, 0.4, 0])), targetLen: len,
      needleCount: Math.max(2, Math.round(len / sp.internode) + 1) * per, needleLen: sp.leafLen * 0.6, area: Math.PI * 0.04 * 0.04,
    });
    return;
  }
  newShoot(s, {
    kind: 'epicotyl', parent: hyp.id, dir: norm(add(hyp.dir, [0, 0.4, 0])),
    targetLen: (P.epicotylLen + rnd(s.seed, 2, 1)) * (0.6 + 0.4 * potGrowth(s)),
    needleCount: 24 + Math.floor(rnd(s.seed, 2, 2) * 10), needleLen: 2.0, area: Math.PI * 0.04 * 0.04,
  });
}

// ---------------------------------------------------------------- směry růstu

function terminalDir(s: State, sh: Shoot, salt: number): Vec3 {
  const up = sh.order === 0 ? 0.35 : 0.05; // kmen se vrací ke svislici, špičky větví se zvedají jen mírně
  const w = sh.order === 0 ? 0.07 : 0.11;
  return norm([
    sh.dir[0] + (rnd(s.seed, sh.id, salt) - 0.5) * 2 * w,
    sh.dir[1] + up + (rnd(s.seed, sh.id, salt + 1) - 0.5) * w,
    sh.dir[2] + (rnd(s.seed, sh.id, salt + 2) - 0.5) * 2 * w,
  ]);
}

const SIDE_PHI = [0, Math.PI, Math.PI / 3, (2 * Math.PI) / 3, Math.PI / 2];

/** Boční pupeny: na svislé ose pravidelný přeslen, na větvi hlavně do stran a mírně nahoru. */
function lateralDir(s: State, sh: Shoot, i: number, n: number, theta: number, salt: number): Vec3 {
  const j = (rnd(s.seed, sh.id, salt + i * 3) - 0.5);
  const vertical = Math.abs(sh.dir[1]) > 0.86;
  let phi: number;
  if (vertical) phi = rnd(s.seed, sh.id, salt + 99) * 6.283 + (i * 6.283) / n + j * 0.5;
  else {
    const flip = rnd(s.seed, sh.id, salt + 98) < 0.5 ? 0 : 1;
    phi = SIDE_PHI[(i + (n === 1 ? flip : 0)) % SIDE_PHI.length] + j * 0.6;
  }
  return tilt(sh.dir, theta + j * 0.25, phi);
}

// ---------------------------------------------------------------- pupeny

interface Sink { i: number; kind: 'apex' | 'pinch' | 'back'; w: number; v: number; min?: number; h?: number; ram?: number; imb?: number; } // h = výšková váha (v7)

/** Zakládání pupenů (červenec): rozdělí růstový rozpočet stromu mezi růstové vrcholy
 *  a uloží do pupenů předurčenou délku příštích výhonů. */
function runBudSet(s: State) {
  const year = yearOf(s.day);
  s.budSetYear = year;
  s.budSetGdd = s.gdd;
  const fr = computeFrames(s);
  computeLight(s, fr);
  const n = s.shoots.length;
  const idx = fr.index;
  const kids: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const p = s.shoots[i].parent;
    if (p >= 0 && !s.shoots[i].dead) kids[idx.get(p)!].push(i);
  }

  // produkce = osluněné olistění; rozpočet = kolik cm nových výhonů strom příští rok utáhne
  let prod = 0;
  const own = new Float64Array(n), PS = new Float64Array(n); // vlastní produkce výhonu a produkce celého jeho větvení
  for (let i = 0; i < n; i++) { own[i] = ownFoliage(s, s.shoots[i]) * (0.25 + 0.75 * s.shoots[i].light); prod += own[i]; }
  // v7 (olistěné druhy): vrcholová dominance – čím výš vrchol je, tím silněji táhne; totéž platí pro podíl,
  // který si větev nechává z vlastní produkce. Spodní patra dál rostou, ale strom investuje hlavně nahoru.
  const apical = s.rules >= 7 && speciesOf(s).kind === 'leafy';
  const hk = new Float64Array(n).fill(1);
  if (apical) {
    let H = 1;
    for (let i = 0; i < n; i++) if (!s.shoots[i].dead) H = Math.max(H, fr.tip[i * 3 + 1]);
    for (let i = 0; i < n; i++) hk[i] = P.apicalLow + (P.apicalHigh - P.apicalLow) * Math.pow(clamp(fr.tip[i * 3 + 1] / H, 0, 1), P.apicalExp);
  }
  // v14: po zkrácení vrcholu se síla pater vyrovná (spodní větve táhnou skoro jako horní)
  let rel = apical && s.rules >= 14 ? clamp(s.release ?? 0, 0, 1) : 0;
  if (rel > 0) for (let i = 0; i < n; i++) hk[i] += (P.apicalHigh - hk[i]) * P.releaseEven * rel;
  if (s.rules >= 14) s.release = 0;
  for (let i = n - 1; i >= 0; i--) {
    PS[i] += own[i] * hk[i];
    const sh = s.shoots[i];
    if (sh.parent >= 0 && !sh.dead) PS[idx.get(sh.parent)!] += PS[i];
  }
  const auto = s.rules >= 3 ? P.branchAutonomy : 0;
  s.production = prod;
  const sp = speciesOf(s), leafy = sp.kind === 'leafy';
  // v5: semenáček a mladý stromek mají na jednotku olistění výrazně větší přírůst; s velikostí koruny výhoda mizí
  const juv = leafy && s.rules >= 5 ? 1 + sp.juvenile / (1 + prod / P.juvenileScale) : 1;
  // v18 (olistěné druhy): strom po silném řezu neobráží jen podle toho, co mu zbylo, ale i ze zásob
  let prodG = prod;
  let imb = 0; // v21: jak moc kořeny převyšují korunu (0..1, váženo zásobami)
  if (leafy && s.rules >= 19) {
    // v19: koruna dorůstá do velikosti, na kterou má strom kořeny
    // ve volné půdě kořeny volně dorůstají za korunou; v nádobě je jejich velikost daná kořeny v nádobě
    const inPot = s.pot !== 'ground';
    const cap = inPot ? P.crownPerRoot19 * s.roots : s.rootCap ?? Math.max(prod, s.stored ?? 0), v = s.vigor ?? 1;
    const gap = Math.max(0, cap - prod);
    prodG = prod + P.balance19 * v * gap;
    // přebytek kořenů probouzí spící pupeny po celém stromě (stejně jako uvolněná vrcholová dominance)
    if (cap > 0) rel = Math.max(rel, clamp((v * gap) / cap, 0, 1));
    if (cap > 0 && s.rules >= 21) imb = clamp((v * gap) / cap, 0, 1);
    s.vigor = cap > 0 ? clamp(v - P.vigorCost19 * (gap / cap) + P.vigorGain19 * (prod / cap), 0, 1) : 1;
    s.rootCap = inPot ? cap : prod > cap ? cap + P.rootUp19 * (prod - cap) : cap - P.rootDown19 * (cap - prod);
  } else if (leafy && s.rules >= 18) {
    const mem = s.stored ?? 0;
    prodG = Math.max(prod, P.reserveUse18 * mem);
    s.stored = Math.max(prod, mem * P.reserveDecay18);
  }
  const G = prodG * (leafy ? sp.growthPerFoliage : P.growthPerFoliage) * juv * potGrowth(s)
    * rootBoundFactor(s) * potExhaust(s) * (1 - P.stressGrowthLoss * Math.min(1, s.stress));
  s.budget = G;

  // hustá koruna: zastíněné vrcholy přestávají zakládat pupeny (ve v5 dřív, kvůli plynulosti hry)
  const crowded = n > (s.rules >= 5 ? 3500 : P.maxShoots);
  const lam = leafy ? sp.lambdaLateral : P.lambdaLateral;
  const sinks: Sink[][] = Array.from({ length: n }, () => []);
  // v17: kolikrát byla větev na cestě od kmene zkrácena (generace větvení); kmen se nepočítá
  const ram = new Uint8Array(n);
  if (leafy && s.rules >= 17) for (let i = 0; i < n; i++) {
    const sh = s.shoots[i], pi = sh.parent >= 0 ? idx.get(sh.parent) : undefined;
    ram[i] = Math.min(20, (pi !== undefined ? ram[pi] : 0) + (sh.tipCut && sh.order > 0 ? 1 : 0));
  }
  for (let i = 0; i < n; i++) {
    const sh = s.shoots[i];
    if (sh.dead || sh.kind === 'hypocotyl') { sh.stimulus = 0; continue; }
    if (leafy) { leafySinks(s, sp, sh, i, kids, sinks, year, crowded, rel, imb); if (imb > 0) for (const k of sinks[i]) k.imb = imb; if (apical) for (const k of sinks[i]) k.h = hk[i]; if (ram[i]) for (const k of sinks[i]) k.ram = ram[i]; sh.stimulus = 0; continue; }
    const hasNeedles = sh.needleCount > 0 && sh.needleLive > 0.3;
    const tipFree = !kids[i].some((c) => s.shoots[c].attachT > 0.98) && !sh.buds.some((b) => b.t > 0.98);
    if (sh.light < P.lightDeath) sh.shedding = true;
    else if (hasNeedles && tipFree && !(crowded && sh.light < 0.5)) {
      const apex = !sh.tipCut && sh.bornYear === year;
      sinks[i].push({ i, kind: apex ? 'apex' : 'pinch', w: sh.light * (apex ? 1 : P.weightPinch), v: 0 });
    }
    // zpětné rašení: jen na dřevě, které ještě nese jehlice, a jen po řezu v okolí
    if (sh.stimulus > 0 && hasNeedles && !tipFree && year - sh.bornYear <= 2 && sh.light > 0.3) {
      const p = Math.min(0.85, 0.45 * sh.stimulus) * sh.light;
      if (rnd(s.seed, sh.id, year * 31 + 5) < p) {
        const cnt = rnd(s.seed, sh.id, year * 31 + 6) < 0.35 ? 2 : 1;
        for (let k = 0; k < cnt; k++) sinks[i].push({ i, kind: 'back', w: sh.light * P.weightBack, v: 0 });
      }
    }
    sh.stimulus = 0;
  }

  // v7: vrchol kmene táhne aspoň jako daný díl všech vrcholů stromu – nový vůdčí výhon na zkráceném kmeni
  // má jediný pupen proti stovkám na větvích a bez toho by se nikdy neprosadil
  if (apical) {
    // výšková váha přesouvá růst mezi patry větví (v průměru 1); vrchol kmene ji nedostává – ten už zvýhodňuje
    // dělení hlavní/boční osa a v nádobě by jinak utekl do výšky
    const lead = (i: number) => s.shoots[i].order === 0 && s.shoots[i].isMain;
    let tot = 0, totH = 0;
    for (let i = 0; i < n; i++) for (const k of sinks[i]) { tot += k.w; totH += k.w * hk[i]; }
    const m = tot > 0 ? totH / tot : 1;
    for (let i = 0; i < n; i++) for (const k of sinks[i]) {
      if (!lead(i)) k.w *= hk[i] / m;
      else if (k.kind !== 'back') k.w = Math.max(k.w, P.leaderShare * tot);
    }
  }

  // Borchert–Honda: Q se sčítá od vrcholů ke kořeni, rozpočet se dělí od kořene k vrcholům.
  // Vrcholy, na které vyjde méně než na životaschopný pupen, se vyřadí a rozpočet se rozdělí znovu mezi
  // zbylé – slabé pupeny zakrní ve prospěch silnějších, místo aby se energie stromu rozplynula.
  const Q = new Float64Array(n), V = new Float64Array(n);
  const rounds = s.rules >= 2 ? 4 : 1; // přerozdělení rozpočtu zakrnělých pupenů je až v pravidlech v2
  for (let round = 0; round < rounds; round++) {
    Q.fill(0); V.fill(0);
    for (let i = n - 1; i >= 0; i--) {
      for (const k of sinks[i]) Q[i] += k.w;
      const sh = s.shoots[i];
      if (sh.parent >= 0 && !sh.dead) Q[idx.get(sh.parent)!] += Q[i];
    }
    for (let i = 0; i < n; i++) {
      const sh = s.shoots[i];
      if (sh.dead) continue;
      if (sh.parent < 0) V[i] = G;
      const wKid = (c: number) => (s.shoots[c].isMain ? 1 - lam : lam) * Math.pow(Q[c], P.sinkExp);
      const wSink = (k: Sink) => (k.kind === 'apex' ? 1 - lam : lam) * Math.pow(k.w, P.sinkExp);
      let sum = 0;
      for (const c of kids[i]) sum += wKid(c);
      for (const k of sinks[i]) sum += wSink(k);
      if (sum <= 0) continue;
      // Soběstačnost větví (pravidla v3): část rozpočtu zůstává tam, kde ji jehličí vyrobilo, a jen zbytek se
      // dělí podle síly vrcholů. Dobře olistěná spodní větev se tak uživí, i když jí vrchol konkuruje.
      let pSum = 0;
      if (auto > 0) {
        for (const c of kids[i]) if (Q[c] > 0) pSum += PS[c];
        if (sinks[i].length) pSum += own[i] * hk[i];
      }
      const a = pSum > 0 ? auto : 0;
      for (const c of kids[i]) V[c] = V[i] * ((1 - a) * wKid(c) / sum + (a && Q[c] > 0 ? (a * PS[c]) / pSum : 0));
      for (const k of sinks[i]) k.v = V[i] * ((1 - a) * wSink(k) / sum + (a ? (a * own[i] * hk[i]) / pSum / sinks[i].length : 0));
    }
    let dropped = 0;
    if (round < rounds - 1) for (let i = 0; i < n; i++) {
      // v7: slabý vrchol ve spodních patrech pupen nezaloží dřív než stejně slabý vrchol nahoře
      // v16: větvička, kterou pěstitel zkrátil, a výhony na ní tuhle přirážku nemají – řez je má rozvětvit
      const sh16 = s.rules >= 16 ? s.shoots[i] : null;
      const pruned = !!sh16 && (sh16.tipCut || (sh16.parent >= 0 && !!s.shoots[idx.get(sh16.parent)!]?.tipCut));
      const lim = apical && !pruned ? P.minShoot * Math.pow(P.apicalHigh / hk[i], 2) : P.minShoot;
      const keep = sinks[i].filter((k) => k.v >= lim || k.min);
      dropped += sinks[i].length - keep.length;
      sinks[i] = keep;
    }
    if (!dropped) break;
  }

  for (let i = 0; i < n; i++) for (const k of sinks[i]) (leafy ? expandLeafy(s, sp, s.shoots[i], k, year) : expandSink(s, s.shoots[i], k, year));
}

function addBud(s: State, sh: Shoot, kind: BudKind, t: number, dir: Vec3, len: number, order: number, isMain: boolean) {
  if (len < P.minShoot) return;
  const b: Bud = { id: s.nextId++, kind, t, dir, len, order, isMain };
  sh.buds.push(b);
}

function expandSink(s: State, sh: Shoot, k: Sink, year: number) {
  const o = sh.order;
  const cap = (o === 0 ? P.maxLeader : P.maxLateral) * shootCap9(s);
  const salt = year * 131;
  if (k.kind === 'apex') {
    // terminální pupen + přeslen bočních; počet bočních roste s vitalitou vrcholu
    const maxN = o === 0 ? 6 : o === 1 ? 4 : 3;
    const perN = o === 0 ? 3.0 : s.rules >= 2 ? 2.0 : 3.5; // i krátký výhon větve se větví – bez toho by v misce nevznikalo jemné větvení
    const rho = o === 0 ? P.whorlRatioTrunk : P.whorlRatioBranch;
    let nl = 0;
    while (nl < maxN && k.v / (1 + rho * (nl + 1)) >= perN * (nl + 1)) nl++;
    const r = rnd(s.seed, sh.id, salt + 1);
    if (r < 0.22 && nl > 0) nl--;
    else if (r > 0.86 && nl < maxN && k.v > 4) nl++;
    const lt = Math.min(cap, k.v / (1 + rho * nl));
    if (lt < P.minShoot) return;
    addBud(s, sh, 'terminal', 1, terminalDir(s, sh, salt + 10), lt, o, true);
    const theta = o === 0 ? 1.0 : 0.75; // ~57° od kmene, ~43° od větve
    for (let i = 0; i < nl; i++) {
      const l = rho * lt * (0.8 + 0.4 * rnd(s.seed, sh.id, salt + 20 + i));
      addBud(s, sh, 'lateral', 1, lateralDir(s, sh, i, nl, theta, salt + 40), Math.min(P.maxLateral, l), o + 1, false);
    }
  } else if (k.kind === 'pinch') {
    // po zaštípnutí/řezu: několik rovnocenných pupenů ze svazečků jehlic u řezu, bez dominantního terminálu
    const nb = k.v < (s.rules >= 2 ? 0.9 : 1.5) ? 1 : Math.min(4, 2 + Math.floor(k.v / 7));
    const l = Math.min(cap, k.v / nb);
    for (let i = 0; i < nb; i++) {
      const dir = nb === 1 ? terminalDir(s, sh, salt + 10) : lateralDir(s, sh, i, nb, 0.42, salt + 40);
      addBud(s, sh, 'pinch', 1, dir, l * (0.85 + 0.3 * rnd(s.seed, sh.id, salt + 20 + i)), i === 0 ? o : o + 1, i === 0);
    }
  } else {
    const t = 0.3 + 0.6 * rnd(s.seed, sh.id, salt + 60 + sh.buds.length);
    const dir = lateralDir(s, sh, sh.buds.length, 2, 0.8, salt + 70);
    addBud(s, sh, 'back', t, dir, Math.min(P.maxBackShoot, k.v), o + 1, false);
  }
}

// ---------------------------------------------------------------- olistěné druhy (listnáče a modřín)

const nodesOf = (sp: Species, sh: Shoot) => Math.max(1, Math.round(sh.len / sp.internode)) * (sp.phyllotaxis === 'opposite' ? 2 : 1);

/** Kde na výhonu smí vzniknout pupen. Letorost nese pupeny v úžlabí listů; starší dřevo jen tam, kde
 *  zůstaly živé spící pupeny nebo krátké výhony (podle druhu obráží ochotně, nebo skoro vůbec). */
function leafySinks(s: State, sp: Species, sh: Shoot, i: number, kids: number[][], sinks: Sink[][], year: number, crowded: boolean, rel = 0, imb = 0) {
  const cur = sh.bornYear === year;
  if (cur) sh.dormant = nodesOf(sp, sh);
  if (sh.light < sp.lightDeath) { sh.dormant = 0; return; } // zastíněný úsek zakrní
  if (s.rules >= 10 && sh.shadedYear === year) return; // v10: letos kvůli stínu shodil listy – pupeny nezaloží, spící mu zůstanou
  const canBud = (sh.dormant ?? 0) > 0;
  const tipFree = !kids[i].some((c) => s.shoots[c].attachT > 0.98) && !sh.buds.some((b) => b.t > 0.98);
  // v4: pahýl, který už obrazil, další pupeny u řezu nezakládá – pokračují jeho nové výhony
  // (v7: jen výhony vyrostlé až po řezu – větve, které na kmeni byly už dřív, novému vrcholu nebrání)
  const stubDone = s.rules >= 4 && !cur && sh.tipCut && (s.rules >= 7 ? kids[i].some((c) => s.shoots[c].id > (sh.cutId ?? -1)) : kids[i].length > 0);
  // čím hustší koruna, tím víc světla vrchol potřebuje, aby založil pupen (velké stromy se samy prosvětlují)
  const need = s.rules >= 5 ? 0.5 + 0.42 * Math.min(1, (s.shoots.length - 3500) / 5000) : 0.5;
  if (tipFree && canBud && !stubDone && !(crowded && sh.light < need)) {
    const apex = cur && !sh.tipCut;
    // pahýl ochotně obrážejícího druhu vyraší, i když na něj podle síly vrcholů skoro nic nezbude
    // v16: totéž platí pro větvičku zkrácenou na krátké výhony (modřín: svazečky), pokud má dost světla
    const stub = !cur && sh.tipCut && sp.epicormic >= 0.5 ? 1.5 * sp.epicormic
      : s.rules >= 16 && !cur && sh.tipCut && (sh.needleCount > 0 || s.rules >= 26) && sh.light > 0.3 ? P.spurStubLen16 : undefined; // v26: i holý pahýl
    sinks[i].push({ i, kind: apex ? 'apex' : 'pinch', w: sh.light * (apex ? 1 : P.weightPinch * (cur ? 1 : sp.epicormic)), v: 0, min: stub });
  }
  if (sh.stimulus > 0 && canBud && !tipFree && sh.light > 0.2) {
    const p = Math.min(0.9, sp.backbud * 0.6 * sh.stimulus) * sh.light * (cur || year - sh.bornYear <= 2 ? 1 : sp.epicormic);
    if (rnd(s.seed, sh.id, year * 31 + 5) < p) {
      const cnt = rnd(s.seed, sh.id, year * 31 + 6) < 0.4 ? 2 : 1;
      for (let k = 0; k < Math.min(cnt, sh.dormant ?? 0); k++) sinks[i].push({ i, kind: 'back', w: sh.light * P.weightBack * 1.5, v: 0 });
    }
  } else if (imb > P.imbFrom21 && !tipFree && sh.light > 0.2 && !crowded && (canBud || (!cur && sh.needleCount > 0) || imb > 0.5)) {
    // v21: po silném řezu (kořeny výrazně převyšují korunu) obrazí i staré dřevo – ze spících pupenů
    // a z krátkých výhonů s jehlicemi; čím větší nepoměr, tím jistěji a tím víc pupenů
    // holé staré dřevo bez pupenů obrazí jen při velkém nepoměru a podle ochoty druhu (adventivní pupeny)
    const live = canBud || (!cur && sh.needleCount > 0);
    const p = Math.min(0.95, sp.backbud * P.imbBack21 * imb * 2.2) * sh.light * (live ? 1 : Math.max(0.6, sp.epicormic + 0.2));
    if (rnd(s.seed, sh.id, year * 31 + 9) < p) {
      const cnt = imb > 0.6 && rnd(s.seed, sh.id, year * 31 + 10) < 0.6 ? 2 : 1;
      for (let k = 0; k < cnt; k++) sinks[i].push({ i, kind: 'back', w: sh.light * P.weightBack * 1.5 * (1 + 2 * imb), v: 0 });
    }
  } else if (rel > 0 && canBud && !tipFree && sh.light > 0.2 && !crowded) {
    // v14: uvolněná dominance probudí spící pupeny (u modřínu krátké výhony) i tam, kde se neřezalo
    const p = sp.backbud * P.releaseBack * rel * sh.light * (cur || year - sh.bornYear <= 2 ? 1 : Math.max(0.5, sp.epicormic));
    if (rnd(s.seed, sh.id, year * 31 + 9) < p) sinks[i].push({ i, kind: 'back', w: sh.light * P.weightBack * 1.5, v: 0 });
  }
}

/** Směr úžlabního pupenu podle postavení listů: dvouřadé (habr, buk), šroubovité (dub, bříza, modřín), vstřícné (javor). */
function axilDir(s: State, sp: Species, sh: Shoot, rank: number, salt: number): Vec3 {
  const j = rnd(s.seed, sh.id, salt + rank * 3) - 0.5;
  const vertical = Math.abs(sh.dir[1]) > 0.86;
  let phi: number;
  if (sp.phyllotaxis === 'opposite') phi = (rank % 2) * Math.PI + (Math.floor(rank / 2) % 2) * (Math.PI / 2) + sh.id;
  else if (sp.phyllotaxis === 'distichous' && !vertical) phi = (rank % 2) * Math.PI + j * 0.35; // ploché vějíře větví
  else phi = rank * 2.39996 + sh.id * 1.7;
  return tilt(sh.dir, sp.branchAngle + j * 0.3, phi + j * 0.3);
}

function leafyTerminal(s: State, sp: Species, sh: Shoot, salt: number): Vec3 {
  const up = sh.order === 0 ? sp.apicalUp : 0.04;
  const w = sh.order === 0 ? 0.1 : 0.14; // listnáče rostou klikatěji než borovice
  return norm([
    sh.dir[0] + (rnd(s.seed, sh.id, salt) - 0.5) * 2 * w,
    sh.dir[1] + up + (rnd(s.seed, sh.id, salt + 1) - 0.5) * w,
    sh.dir[2] + (rnd(s.seed, sh.id, salt + 2) - 0.5) * 2 * w,
  ]);
}

function expandLeafy(s: State, sp: Species, sh: Shoot, k: Sink, year: number) {
  if (k.min) k.v = Math.max(k.v, k.min);
  const o = sh.order;
  // v17: na rozvětvené (opakovaně zkracované) větvi jsou nové výhony kratší – počet pupenů se nemění
  // v20: starý modřín tvoří na větvích čím dál kratší výhony (kmen ne)
  const old20 = s.rules >= 20 && sp.id === 'larch' && o > 0 ? clamp(1 - (year - P.oldFrom20) * P.oldPerYear20, P.oldMin20, 1) : 1;
  const fine = (k.ram ? Math.max(P.ramMin17, Math.pow(P.ramShrink17, k.ram)) : 1) * old20;
  const ab = (kind: BudKind, t: number, dir: Vec3, len: number, order: number, isMain: boolean) => addBud(s, sh, kind, t, dir, Math.max(len * fine, fine < 1 ? Math.min(len, P.minShoot) : 0), order, isMain);
  // v21: při velkém přebytku kořenů se síla rozdělí do víc kratších výhonů, ne do jednoho obřího
  const im = k.imb ?? 0;
  const cap = (o === 0 ? sp.maxLeader : sp.maxLateral) * shootCap9(s) * (1 - P.imbCap21 * im);
  const salt = year * 131;
  const N = Math.max(1, sh.dormant ?? 1);
  const per = sp.phyllotaxis === 'opposite' ? 2 : 1;
  const nodes = Math.max(1, Math.ceil(N / per));
  // poloha pupenu podle pořadí od vrcholu: silné pupeny jsou nahoře (u dubu natěsnané u konce výhonu)
  const place = (rank: number) => clamp(1 - ((Math.floor(rank / per) + 0.5) / nodes) * (1 - 0.8 * sp.tipCluster), 0.12, 0.98);
  if (k.kind === 'apex') {
    const rho = sp.lateralRatio, dec = sp.lateralDecay;
    // v7: ve spodních patrech zakládá výhon méně bočních pupenů než nahoře
    const low = k.h === undefined ? 1 : clamp(k.h, 0.4, 1);
    const maxN = Math.min(N, Math.max(1, Math.round((o === 0 ? sp.maxLaterals : Math.max(2, sp.maxLaterals - 2)) * low)));
    let nl = 0, sum = 0;
    while (nl < maxN) {
      const s2 = sum + Math.pow(dec, nl);
      if ((rho * (k.v / (1 + rho * s2))) * Math.pow(dec, nl) < sp.minLateral) break;
      sum = s2; nl++;
    }
    const lt = Math.min(cap, k.v / (1 + rho * sum));
    if (lt < P.minShoot) return;
    ab('terminal', 1, leafyTerminal(s, sp, sh, salt + 10), lt, o, true);
    for (let j = 0; j < nl; j++) {
      const l = rho * lt * Math.pow(dec, j) * (0.85 + 0.3 * rnd(s.seed, sh.id, salt + 20 + j));
      ab('lateral', place(j), axilDir(s, sp, sh, j, salt + 40), Math.min(sp.maxLateral, l), o + 1, false);
    }
    sh.dormant = Math.max(0, N - nl);
  } else if (k.kind === 'pinch') {
    if (s.rules >= 4 && k.min) {
      // pahýl (v4): ze spících pupenů vyrazí několik výhonů po celé délce pahýlu, nejsilnější nejblíž řezu;
      // vyrůstají z boku, řezná plocha zůstává holá
      const spur16 = s.rules >= 16 && sp.epicormic < 0.5; // vyraší krátké výhony nejblíž řezu, nejvýš dva
      const nbs = spur16 ? Math.min(2, Math.max(N, sh.needleCount)) : 2 + Math.round(3 * sp.epicormic);
      const total = spur16 ? Math.max(k.v, nbs * P.spurStubLen16) : Math.max(k.v, nbs * 1.3 * sp.epicormic);
      let wsum = 0;
      for (let j = 0; j < nbs; j++) wsum += Math.pow(0.7, j);
      for (let j = 0; j < nbs; j++) {
        const t = clamp(0.94 - (j / nbs) * 0.62 - 0.06 * rnd(s.seed, sh.id, salt + 80 + j), 0.2, 0.94);
        const dir = tilt(sh.dir, j === 0 ? 0.5 : sp.branchAngle * 0.85, j * 2.39996 + sh.id);
        ab('pinch', t, dir, Math.min(cap, (total * Math.pow(0.7, j)) / wsum), j === 0 ? o : o + 1, j === 0);
      }
      sh.dormant = Math.max(0, N - nbs);
      return;
    }
    // po řezu vyraší nejvyšší zbylé pupeny; první převezme osu
    // v14: zaštípnutý výhon se větví i při menší síle (zaštipováním se větev zahušťuje, ne jen prodlužuje)
    const nb = Math.min(N, k.v < 0.9 ? 1 : s.rules >= 14 ? Math.min(3, 1 + Math.floor(k.v / P.pinchPer14)) : Math.min(k.h !== undefined && k.h < 0.8 ? 2 : 3, 1 + Math.floor(k.v / 4)));
    const l = Math.min(cap, k.v / nb);
    for (let j = 0; j < nb; j++) {
      const dir = j === 0 && nb === 1 ? leafyTerminal(s, sp, sh, salt + 10) : axilDir(s, sp, sh, j, salt + 40);
      ab('pinch', j === 0 ? 1 : place(j), dir, l * (0.85 + 0.3 * rnd(s.seed, sh.id, salt + 20 + j)), j === 0 ? o : o + 1, j === 0);
    }
    sh.dormant = Math.max(0, N - nb);
  } else {
    const t = 0.25 + 0.6 * rnd(s.seed, sh.id, salt + 60 + sh.buds.length);
    ab('back', t, axilDir(s, sp, sh, sh.buds.length + 1, salt + 70), Math.min(P.maxBackShoot * 1.5 * (1 + 2 * im), k.v), o + 1, false);
    sh.dormant = Math.max(0, N - 1);
  }
}

// listy na slabých a krátkých výhonech jsou menší jen mírně; hlavní zmenšení přináší malá nádoba
// v10: list je tím menší, čím kratší je výhon (víc drobných výhonů = menší listy), a ještě menší při druhém rašení
// (pořadí násobení je u starších pravidel stejné jako dřív, aby vycházely bit po bitu stejné stromy)
const leafSize = (sp: Species, s: State, len: number, late = false) => sp.leafLen
  * (s.rules >= 10 ? (P.leafSizeMin10 + (1 - P.leafSizeMin10) * (1 - Math.exp(-len / P.leafSizeLen10))) * (late ? P.reflushLeaf10 : 1) : 0.72 + 0.28 * (1 - Math.exp(-len / 6)))
  * POT[s.pot].needle * leafShrink9(s);

/** Z pupenu olistěného druhu vyroste výhon s listy v každém úžlabí. */
function leafyShoot(s: State, sp: Species, sh: Shoot, b: Bud, late: boolean) {
  const per = sp.phyllotaxis === 'opposite' ? 2 : 1;
  const r = sp.twig0 + sp.twigPerLen * b.len;
  newShoot(s, {
    parent: sh.id, attachT: b.t, dir: b.order === 0 && b.isMain ? norm(add(b.dir, [0, 1.5, 0])) : b.dir, order: b.order, isMain: b.isMain,
    // v10: výhon kratší než jedno internodium nese jediný uzel (jeden list, u vstřícných druhů jeden pár)
    targetLen: b.len, needleCount: (s.rules >= 10 && b.len < sp.internode ? 1 : Math.max(2, Math.round(b.len / sp.internode) + 1)) * per, needleLen: leafSize(sp, s, b.len, late), area: Math.PI * r * r,
    // druhý růst po zaštípnutí začíná až teď, ne na jaře
    delay: late ? Math.max(0, s.gdd - sp.flushGdd) : (b.isMain ? 0 : 10) + rnd(s.seed, b.id, 3) * 30,
  });
}

function flushLeafy(s: State, sp: Species) {
  const year = yearOf(s.day);
  s.flushedYear = year;
  for (const sh of s.shoots.slice()) {
    if (sh.dead) continue;
    // loňské listí (i suché, které drželo přes zimu) je pryč; krátké výhony na starším dřevě raší znovu
    if (sh.kind !== 'hypocotyl' || year - sh.bornYear >= 1) {
      const age = year - sh.bornYear;
      const spurs = age >= 1 && age <= sp.spurYears && sh.light >= sp.lightDeath ? Math.round((sh.dormant ?? 0) * sp.spurLeaves) : 0;
      sh.needleCount = spurs;
      sh.needleLen = leafSize(sp, s, 2) * 0.85;
      sh.needleLive = spurs ? 1 : 0;
    }
    for (const b of sh.buds) leafyShoot(s, sp, sh, b, false);
    sh.buds = [];
  }
  if (s.rules >= 10 && s.shoots.some((sh) => sh.shadedYear === year - 1 && sh.needleCount > 0)) {
    // v10: větvička, která loni kvůli stínu shodila listy, vyraší jen tehdy, když na ni letos světlo dosáhne
    // (odhad s plně vyvinutými listy – po zimním řezu nebo prosvětlení koruny se vnitřek znovu zazelená)
    computeLeafLight(s, computeFrames(s), true);
    for (const sh of s.shoots) {
      if (sh.dead || sh.shadedYear !== year - 1 || sh.bornYear === year) continue;
      if ((sh.leafLight ?? 1) < sp.lightDeath) { sh.needleCount = 0; sh.needleLive = 0; sh.shadedYear = year; }
    }
  }
}

/** v11: výhon, který vyrostl až po letním zakládání pupenů (druhé rašení po zaštípnutí nebo odlistění), ho minul –
 *  neměl by tak spící pupeny ani vrcholový pupen a v zimě by uschl. Založí si je na podzim: spící pupeny v úžlabí
 *  listů a vrcholový pupen na kratší přírůstek, než jaký sám udělal. */
function lateBudSet(s: State, sp: Species, year: number) {
  for (const sh of s.shoots) {
    if (sh.dead || sh.kind !== 'shoot' || sh.bornYear !== year || sh.dormant !== undefined) continue;
    sh.dormant = nodesOf(sp, sh);
    if (!sh.tipCut && !sh.buds.some((b) => b.t > 0.98)) {
      const len = clamp(sh.targetLen * 0.8, P.minShoot * 2, sh.order === 0 ? sp.maxLeader : sp.maxLateral);
      addBud(s, sh, 'terminal', 1, leafyTerminal(s, sp, sh, year * 131 + 10), len, sh.order, true);
    }
  }
}

/** v12: plevel. Od jara do konce léta občas nalétne semínko (víc, čím větší je plocha substrátu a čím víc
 *  dorostlého plevele už v nádobě je; mech klíčení brzdí), rostlina pak roste s teplem až do plné velikosti. */
function weeds(s: State, dG: number, year: number, doy: number) {
  const list = (s.weeds ??= []);
  for (const w of list) if (w.size < 1) w.size = Math.min(1, w.size + dG / WEEDS[w.kind].gdd);
  if (doy < 95 || doy > 250 || list.length >= WEED_MAX) return;
  if (s.rules >= 28 && year <= yearOf(s.repotDay)) return; // v28: čerstvý substrát je první sezónu čistý, nálet až další rok
  const spec = potById(s.potId);
  const ha = spec.a / 2, hb = spec.b / 2;
  const area = (spec.shape === 'rect' ? spec.a * spec.b : Math.PI * ha * hb) / 100; // dm²
  const cap = Math.min(WEED_MAX, Math.max(2, Math.round(1.6 * Math.sqrt(area))));
  if (list.length >= cap) return;
  const mature = list.filter((w) => w.size > 0.6).length;
  const perYear = WEED_RATE * Math.sqrt(area) * (1 + 0.3 * mature) * (1 - 0.6 * mossCover(s));
  if (rnd(s.seed, s.day, 7771) >= perYear / 156) return;
  // místo: uvnitř nádoby, ne těsně u kmene ani na jiném plevelu
  const off = s.potOffset ?? [0, 0];
  // od kmene aspoň o polovinu šířky dorostlé rostliny (listy nesmí růst skrz kmen ani přes kořenové náběhy)
  const tx = off[0] * ha * 0.8, tz = off[1] * hb * 0.8, keep = radiusOf(s.shoots[0]) * 2.6 + 6;
  for (let k = 0; k < 10; k++) {
    const u = rnd(s.seed, s.day * 13 + k, 7772) * 2 - 1, v = rnd(s.seed, s.day * 13 + k, 7773) * 2 - 1;
    const inside = spec.shape === 'rect' ? Math.max(Math.abs(u), Math.abs(v)) < 0.84 : u * u + v * v < 0.84 * 0.84;
    if (!inside) continue;
    const x = u * ha, z = v * hb;
    if (Math.hypot(x - tx, z - tz) < keep) continue;
    if (list.some((o) => Math.hypot(o.u * ha - x, o.v * hb - z) < 3.5)) continue;
    let r = rnd(s.seed, s.day, 7774), kind: WeedKind = 'dandelion';
    for (const kk of Object.keys(WEEDS) as WeedKind[]) { if (r < WEEDS[kk].w) { kind = kk; break; } r -= WEEDS[kk].w; }
    s.weedNext = (s.weedNext ?? 0) + 1;
    list.push({ id: s.weedNext, kind, u, v, born: s.day, size: 0.04, variant: Math.floor(rnd(s.seed, s.day, 7775) * 8), rot: rnd(s.seed, s.day, 7776) * 6.2832 });
    return;
  }
  void year;
}

/** Stárnutí krátkých výhonů: po několika letech na dřevě zbude jen pár spících pupenů (nebo žádný). */
function ageSpurs(s: State, sp: Species) {
  const year = yearOf(s.day);
  for (const sh of s.shoots) {
    if (sh.dead || !sh.dormant) continue;
    if (year - sh.bornYear >= sp.spurYears) sh.dormant = sp.epicormic >= 0.5 ? Math.min(sh.dormant, 2) : sp.epicormic >= 0.2 && year - sh.bornYear < sp.spurYears + 4 ? Math.min(sh.dormant, 1) : 0;
  }
}

/** Jarní rašení: z každého pupenu vyroste výhon o délce předurčené loni v létě. */
function flush(s: State) {
  const lsp = speciesOf(s);
  if (lsp.kind === 'leafy') { flushLeafy(s, lsp); return; }
  const year = yearOf(s.day);
  s.flushedYear = year;
  const pot = POT[s.pot];
  for (const sh of s.shoots.slice()) {
    if (sh.dead || !sh.buds.length) continue;
    for (const b of sh.buds) {
      const l = b.len;
      const nl = (P.needleLenMin + P.needleLenGain * (1 - Math.exp(-l / P.needleLenScale))) * pot.needle * leafShrink9(s);
      newShoot(s, {
        // měkká svíčka kmene se gravitropicky napřímí během dnů, i když je strom nakloněný
        parent: sh.id, attachT: b.t, dir: b.order === 0 && b.isMain ? norm(add(b.dir, [0, 1.5, 0])) : b.dir, order: b.order, isMain: b.isMain,
        targetLen: l, needleCount: Math.round(8 + 5 * l), needleLen: nl, area: r0Area(l),
        delay: (b.isMain ? 0 : 15) + rnd(s.seed, b.id, 3) * 25 + b.order * 5,
        male: year >= P.coneMinAge && b.order >= 1 && l < 7 && rnd(s.seed, b.id, 8) < P.maleChance,
        cone: year >= P.coneMinAge && l >= 7 && rnd(s.seed, b.id, 9) < P.femaleChance,
      });
    }
    sh.buds = [];
  }
}

// ---------------------------------------------------------------- odumírání

/** Výhon žije, dokud on nebo jeho podstrom nese živé jehlice či pupeny.
 *  Borovice z holého dřeva neobráží – větev bez jehlic odumře. */
export function updateDeath(s: State) {
  const n = s.shoots.length;
  const idx = indexMap(s);
  const alive = new Uint8Array(n);
  const year = yearOf(s.day);
  const leafy = speciesOf(s).kind === 'leafy'; // listnáč žije i bez listí, dokud má živé pupeny
  // v11: suché listí, které drží přes zimu (habr, buk, dub), výhon naživu nedrží – jinak by uschl až na jaře
  const dry = s.rules >= 11 && leafy && (doyOf(s.day) >= speciesOf(s).fallDoy || s.gdd < speciesOf(s).flushGdd);
  for (let i = n - 1; i >= 0; i--) {
    const sh = s.shoots[i];
    if (sh.dead) continue;
    if (alive[i] || sh.buds.length || (!dry && sh.needleCount > 0 && sh.needleLive > 0.02) || (leafy && (sh.dormant ?? 0) > 0)) {
      alive[i] = 1;
      if (sh.parent >= 0) alive[idx.get(sh.parent)!] = 1;
    } else {
      sh.dead = true; sh.deadYear = year; sh.elong = false; sh.needleLive = 0;
    }
  }
  if (s.stage === 'growing' && n > 0 && !alive[0]) s.stage = 'dead';
}

/** v9: chřadnutí v přerostlé nádobě. Každý podzim odumře část nejslabších koncových větviček (nejdřív ty
 *  ve stínu a nejtenčí); čím déle strom v nádobě strádá, tím víc. Na konci odumře celý. */
function potDieback(s: State) {
  const b = s.bound ?? 0;
  if (s.rules < 9 || s.pot === 'ground' || s.stage !== 'growing' || b <= P.boundGrace9) return;
  const year = yearOf(s.day);
  const kill = (sh: Shoot) => { sh.dead = true; sh.deadYear = year; sh.elong = false; sh.needleLive = 0; sh.buds = []; sh.dormant = 0; sh.wire = null; };
  if (b >= P.boundGrace9 + P.boundSpan9 + 1) { for (const sh of s.shoots) if (!sh.dead) kill(sh); return; }
  const p = Math.min(P.diebackMax9, P.diebackPerYear9 * (b - P.boundGrace9));
  const hasLiveKid = new Set<number>();
  for (const sh of s.shoots) if (!sh.dead) hasLiveKid.add(sh.parent);
  const tips = s.shoots.filter((sh) => !sh.dead && sh.parent >= 0 && !hasLiveKid.has(sh.id));
  tips.sort((a, c) => a.light - c.light || a.area - c.area || a.id - c.id);
  const n = Math.floor(tips.length * p + rnd(s.seed, year, 909));
  for (let i = 0; i < n; i++) kill(tips[i]);
}

/** Tenké suché větvičky po dvou letech opadnou; silnější suché dřevo zůstává (budoucí jin). */
function dropDeadTwigs(s: State) {
  const year = yearOf(s.day);
  const hasKid = new Set<number>();
  const keep: Shoot[] = [];
  for (let i = s.shoots.length - 1; i >= 0; i--) {
    const sh = s.shoots[i];
    const drop = sh.dead && sh.parent >= 0 && !hasKid.has(sh.id) && year - sh.deadYear >= 2 && sh.area < 0.5;
    if (drop) continue;
    hasKid.add(sh.parent);
    keep.push(sh);
  }
  s.shoots = keep.reverse();
}

/** Prověšování: boční větve se každý rok o něco skloní pod vahou jehličí. Tenká větev s velkou zátěží
 *  klesá nejvíc, zesílená už drží; nadrátovaná větev drží tvar daný drátem. Jeden průchod od kořene:
 *  každý výhon nese složené otočení svých předků. */
function sag(s: State, mode: 0 | 1 | 2 = 0) {
  // mode 0 = celý roční pohyb najednou (do v22); 1 = jen naplánovat (v23); 2 = denní krok naplánovaného pohybu
  const sagF = speciesOf(s).kind === 'leafy' ? speciesOf(s).sag : 1;
  const n = s.shoots.length;
  const idx = indexMap(s);
  const year = yearOf(s.day);
  // matice 3×3 po řádcích; null = beze změny
  const M: (number[] | null)[] = new Array(n).fill(null);
  // v27: která osa (řetěz navazujících úseků jedné větve) se letos už hýbe – další úseky téže osy se nehýbou znovu
  const moved = new Uint8Array(n);
  const mul = (m: number[] | null, v: Vec3): Vec3 => (m ? [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]] : v);
  for (let i = 0; i < n; i++) {
    const sh = s.shoots[i];
    const pm = sh.parent >= 0 ? M[idx.get(sh.parent)!] : null;
    let m = pm;
    const d = mul(pm, sh.dir);
    const lateralAxis = sh.order >= 1;
    const horiz = Math.sqrt(Math.max(0, 1 - d[1] * d[1]));
    // úhel > 0 sklání špičku dolů (prověšení), < 0 ji zvedá (napřimování náhradního vrcholu)
    let deg = 0;
    if (mode === 2) {
      // denní díl naplánovaného pohybu; drát nebo dosažená mez ho zastaví
      const left = sh.sagLeft ?? 0;
      if (left !== 0) {
        if (sh.dead || sh.wire || (left > 0 ? d[1] <= P.sagFloor : d[1] >= P.heirUpDone)) sh.sagLeft = 0;
        else { deg = Math.sign(left) * Math.min(Math.abs(left), Math.abs(sh.sagStep ?? left)); sh.sagLeft = Math.abs(left - deg) < 1e-6 ? 0 : left - deg; }
      }
    } else if (!sh.dead && lateralAxis && year > sh.bornYear && !sh.wire && d[1] > P.sagFloor && sh.area > 0) {
      deg = Math.min(P.sagMaxPerYear * sagF, (P.sagK * sagF * sh.fol * horiz) / sh.area);
    } else if (s.rules >= 3 && sh.heir && !sh.dead && !sh.wire && d[1] < P.heirUpDone) {
      // větev, která převzala vrchol, se tlakovým dřevem rok od roku zvedá ke svislici
      deg = -clamp(P.heirUpK / (1 + 6 * Math.sqrt(sh.area / Math.PI)), P.heirUpMin, P.heirUpMax);
    }
    if (s.rules >= 27 && mode !== 2) {
      // Větev rozdělená drátováním na úseky se dřív prověsila (nebo napřímila) v každém úseku zvlášť a úhly se
      // sčítaly – čím víc drátovaná, tím víc se za rok naklonila. Teď se osa pohne jen jednou, u prvního úseku.
      const pi = sh.parent >= 0 ? idx.get(sh.parent) : undefined;
      const cont = pi !== undefined && sh.isMain && sh.attachT > 0.98 && s.shoots[pi].order === sh.order;
      if (cont && moved[pi!]) deg = 0;
      // dřevo, které drží tvar daný drátem (zafixovaný oblouk nebo natočení), se samo nenapřimuje a prověšuje málo
      deg *= P.sagAll27;
      if (deg !== 0 && (sh.arc || sh.twist)) deg = deg < 0 ? 0 : (deg * P.sagShaped27) / P.sagAll27;
      moved[i] = (cont && moved[pi!]) || Math.abs(deg) > 0.02 ? 1 : 0;
    }
    if (mode === 1) { sh.sagLeft = Math.abs(deg) > 0.02 ? deg : 0; sh.sagStep = deg / P.sagDays23; deg = 0; }
    if (Math.abs(deg) > (mode === 2 ? 1e-6 : 0.02) && horiz > 0.05) {
      const a = (deg * Math.PI) / 180;
      const ax = norm([d[2], 0, -d[0]]); // osa vodorovná, kolmá na větev
      const c = Math.cos(a), si = Math.sin(a), t = 1 - c;
      const r = [
        t * ax[0] * ax[0] + c, t * ax[0] * ax[1] - si * ax[2], t * ax[0] * ax[2] + si * ax[1],
        t * ax[0] * ax[1] + si * ax[2], t * ax[1] * ax[1] + c, t * ax[1] * ax[2] - si * ax[0],
        t * ax[0] * ax[2] - si * ax[1], t * ax[1] * ax[2] + si * ax[0], t * ax[2] * ax[2] + c,
      ];
      const p = pm ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
      m = [0, 1, 2].flatMap((row) => [0, 1, 2].map((colI) => r[row * 3] * p[colI] + r[row * 3 + 1] * p[3 + colI] + r[row * 3 + 2] * p[6 + colI]));
    }
    M[i] = m;
    if (!m) continue;
    sh.dir = norm(mul(m, sh.dir));
    for (const b of sh.buds) b.dir = norm(mul(m, b.dir));
    if (sh.wire) sh.wire.axis = norm(mul(m, sh.wire.axis));
    if (sh.arc) sh.arc.axis = norm(mul(m, sh.arc.axis));
    if (sh.wire?.from) sh.wire.from.axis = norm(mul(m, sh.wire.from.axis));
  }
}

function updateFoliage(s: State) {
  const n = s.shoots.length;
  const idx = indexMap(s);
  for (const sh of s.shoots) sh.fol = ownFoliage(s, sh) * (0.25 + 0.75 * sh.light);
  for (let i = n - 1; i > 0; i--) {
    const sh = s.shoots[i];
    if (sh.parent >= 0) s.shoots[idx.get(sh.parent)!].fol += sh.fol;
  }
}

// ---------------------------------------------------------------- denní krok

export function step(s: State) {
  s.day++;
  s.mossAge = s.pot === 'ground' ? 0 : (s.mossAge ?? 0) + 1;
  const year = yearOf(s.day), doy = doyOf(s.day);
  if (doy === 0) s.gdd = 0;
  const dG = Math.max(0, temperature(s.seed, year, doy) - P.baseTemp);
  s.gdd += dG;

  if (s.stage === 'seed') {
    if (s.gdd >= P.germGdd) germinate(s);
    return;
  }
  if (s.stage === 'dead') return;

  const sp = speciesOf(s), leafy = sp.kind === 'leafy';
  const flushGdd = leafy ? sp.flushGdd : P.flushGdd, elongSpan = leafy ? sp.elongSpanGdd : P.elongSpanGdd;
  if (year > 0 && s.flushedYear < year && s.gdd >= flushGdd) flush(s);
  if (s.pendingFlush) {
    // druhý růst: pupeny vzniklé po letním zaštípnutí raší po několika týdnech
    let left = 0;
    for (const sh of s.shoots.slice()) {
      if (sh.dead || !sh.buds.some((b) => b.flushDay !== undefined)) continue;
      const due = sh.buds.filter((b) => b.flushDay !== undefined && b.flushDay <= s.day);
      for (const b of due) leafyShoot(s, sp, sh, b, true);
      sh.buds = sh.buds.filter((b) => !due.includes(b));
      left += sh.buds.filter((b) => b.flushDay !== undefined).length;
    }
    s.pendingFlush = left;
  }

  if (s.rules >= 10 && leafy && s.day % P.shadeCheckDays10 === 0 && s.gdd > sp.flushGdd + sp.leafSpanGdd && doy < sp.colorDoy - 25) {
    // v10: listy, na které už nezbývá světlo, strom neudrží – zežloutnou a opadají
    computeLeafLight(s, computeFrames(s));
    for (const sh of s.shoots) {
      if (sh.dead || sh.elong || sh.kind !== 'shoot' || sh.needleCount <= 0 || sh.needleLive <= 0) continue;
      if ((sh.leafLight ?? 1) < sp.lightDeath) sh.shadedYear = year;
    }
  }
  const cambium = s.gdd > P.cambiumStartGdd && s.gdd < P.cambiumEndGdd;
  if (cambium && (s.day % 7 === 0 || s.shoots[0].fol === 0)) updateFoliage(s);
  const shedding = doy >= P.shedStartDoy && doy < P.shedEndDoy;
  const shedRate = 1 / (P.shedEndDoy - P.shedStartDoy - 5);
  const kArea = thick9(s) * (P.areaPerFoliage * (speciesOf(s).kind === 'leafy' ? speciesOf(s).thicken * (s.rules >= 5 ? 0.6 : 1) : 1) * dG) / (P.cambiumEndGdd - P.cambiumStartGdd);

  if (cambium) {
    // kořeny rostou s olistěním, dokud je v nádobě místo; stres z přesazení postupně odeznívá
    const season = dG / (P.cambiumEndGdd - P.cambiumStartGdd);
    if (s.pot !== 'ground' && s.rules >= 9) {
      // v9: kořeny přirůstají s olistěním a zčásti odumírají; počítadlo měří, jak dlouho je nádoba přerostlá
      // Jakmile strom začne chřadnout, je substrát vyčerpaný a plný odumřelých kořenů: místo se samo neuvolní
      // a počítadlo běží dál, dokud strom někdo nepřesadí.
      const spent = (s.bound ?? 0) > P.boundGrace9;
      // v12: plevel zabírá kořenům místo – počítá se do zaplnění i do přerůstání nádoby
      const wl = s.rules >= 12 ? weedLoad(s) : 0;
      s.roots = Math.max(0, s.roots + P.rootGrowth * s.shoots[0].fol * season * Math.max(0, 1 - (s.roots + wl) / (s.potCap * P.rootMaxFill9)) - (spent ? 0 : P.rootTurnover9 * season * s.roots));
      s.bound = (s.bound ?? 0) + season * (spent ? 1 : clamp(((s.roots + wl) / s.potCap - P.boundFrom9) / (P.boundFull9 - P.boundFrom9), 0, 1));
    } else if (s.pot !== 'ground') s.roots += P.rootGrowth * s.shoots[0].fol * season * Math.max(0, 1 - s.roots / (s.potCap * P.rootMaxFill));
    s.stress *= 1 - P.stressDecay * season;
  }
  const ring30k = cambium ? (thick9(s) * dG) / (P.cambiumEndGdd - P.cambiumStartGdd) : 0;
  const setRate = cambium ? dG / (P.cambiumEndGdd - P.cambiumStartGdd) : 0;

  for (let i = 0, n = s.shoots.length; i < n; i++) {
    const sh = s.shoots[i];
    if (sh.dead) continue;
    if (sh.wire && cambium) {
      // tvar fixují nové letokruhy: silnější dřevo potřebuje víc sezón; drát mezitím zarůstá
      const r = Math.sqrt(sh.area / Math.PI);
      sh.wire.set = Math.min(1, sh.wire.set + setRate / (P.wireMinSeasons + P.wireSeasonsPerCm * r));
      if (sh.twist) sh.twistSet = Math.min(1, (sh.twistSet ?? 0) + setRate / (P.wireMinSeasons + P.wireSeasonsPerCm * r)); // natočení se fixuje stejně rychle
      if (sh.area > sh.wire.area0 * (leafy ? sp.wireBite : P.wireBite)) sh.scar = true;
    }
    if (s.rules >= 29 && sh.scar) {
      if (sh.wire) {
        // čím déle drát zarůstá, tím hlubší rýha; hojit se začne až po sundání
        const over = sh.area / (sh.wire.area0 * (leafy ? sp.wireBite : P.wireBite)) - 1;
        sh.scarDeep = Math.max(sh.scarDeep ?? 0, 0.4 + 0.6 * clamp(over / P.scarDeepOver29, 0, 1));
        sh.scarArea = undefined;
      } else if (sh.scarArea === undefined) sh.scarArea = sh.area;
      else if (sh.area >= sh.scarArea * P.scarHeal29) { sh.scar = false; sh.scarArea = undefined; sh.scarDeep = undefined; } // přerostlá kůrou
    }
    if (sh.elong) {
      let e: number;
      if (sh.kind === 'hypocotyl') {
        const a = s.day - sh.bornDay;
        e = smooth(a / P.hypocotylDays);
        if (a === P.epicotylDelayDays) startEpicotyl(s, sh);
        if (a < P.epicotylDelayDays) { sh.len = sh.targetLen * e; continue; }
      } else if (sh.kind === 'epicotyl') e = smooth((s.gdd - sh.gdd0) / P.epicotylGddSpan);
      else e = smooth((s.gdd - flushGdd - sh.delay) / elongSpan);
      sh.len = sh.targetLen * e;
      if (e >= 1 || sh.bornYear < year) { sh.len = sh.targetLen; sh.elong = false; }
    }
    if (cambium) sh.area += kArea * sh.fol;
    if (cambium && s.rules >= 30 && sh.fol > 0) {
      // v30: živé dřevo s olistěním přiroste každý rok aspoň o tenký letokruh, i když je koruna držená malá;
      // silnější dřevo o víc než tenké větvičky, v přerostlé nádobě méně
      const r = Math.sqrt(sh.area / Math.PI);
      sh.area += 6.2832 * r * P.ring30 * (r / (r + P.ringHalf30)) ** 2 * ring30k;
    }
    if (leafy && sh.shadedYear === year && s.rules >= 10 && sh.needleLive > 0 && doy < sp.colorDoy) sh.needleLive = Math.max(0, sh.needleLive - 1 / P.shadeDropDays10);
    if (leafy) {
      // opad listí: celé olistění, u buku, habru a dubu část suchých listů zůstává do jara
      if (doy >= sp.colorDoy + 12 && doy < sp.fallDoy && sh.needleLive > sp.marcescent && sh.kind !== 'hypocotyl') sh.needleLive = Math.max(sp.marcescent, sh.needleLive - 1 / (sp.fallDoy - sp.colorDoy - 12));
      else if (sh.kind === 'hypocotyl' && doy >= sp.colorDoy && sh.needleLive > 0) sh.needleLive = Math.max(0, sh.needleLive - 0.05);
    } else if (shedding && sh.needleLive > 0) {
      const old = year - sh.bornYear >= (sh.kind === 'hypocotyl' ? 1 : P.needleRetention - 1);
      if (old || sh.shedding) sh.needleLive = Math.max(0, sh.needleLive - shedRate);
    }
  }

  const setNow = year === 0 ? doy >= P.seedlingBudSetDoy : s.gdd >= (leafy ? sp.budSetGdd : P.budSetGdd);
  if (s.budSetYear < year && setNow) { runBudSet(s); updateDeath(s); }
  if (s.rules >= 12 && s.pot !== 'ground') weeds(s, dG, year, doy);
  if (s.rules >= 11 && leafy) {
    // v11: výhonky z druhého rašení si pupeny založí na podzim; co po opadu listí nemá list ani pupen, odumře
    // hned – ne až při nejbližším zásahu hráče, kdy to vypadalo, že větvičku zabil řez o kus vedle
    if (doy === sp.colorDoy) lateBudSet(s, sp, year);
    if (doy === sp.fallDoy + 1) updateDeath(s);
  }
  if (doy === P.shedEndDoy) {
    for (const sh of s.shoots) sh.shedding = false;
    if (leafy) ageSpurs(s, sp);
    potDieback(s);
    updateDeath(s);
    // v23: tíha větví a napřimování vrcholu nepůsobí jedním skokem, ale postupně během dalších měsíců
    if (s.rules >= 23) { sag(s, 1); s.sagDays = P.sagDays23; } else sag(s);
    dropDeadTwigs(s);
  }
  if (s.rules >= 23 && (s.sagDays ?? 0) > 0) { sag(s, 2); s.sagDays = (s.sagDays ?? 1) - 1; }
}

export { YEAR, UP, scale, clamp };
