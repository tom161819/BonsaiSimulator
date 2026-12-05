// Datový model simulace. Vše jsou prostá data (žádné třídy, žádné odkazy na renderer),
// takže stav lze klonovat (snapshoty časové osy), serializovat a přehrávat deterministicky.

export type Vec3 = [number, number, number];

/** Kde strom roste – omezení kořenů je hlavní "plyn/brzda" růstu. */
export type PotType = 'ground' | 'training' | 'bonsai';

/** hypokotyl = stonek pod dělohami, epikotyl = první rok nad dělohami (volný růst), shoot = roční přírůstek */
export type ShootKind = 'hypocotyl' | 'epicotyl' | 'shoot';

export type BudKind = 'terminal' | 'lateral' | 'pinch' | 'back';

/** Pupen: obsahuje už předurčenou délku příštího výhonu (fixní růst borovice). */
export interface Bud {
  id: number;
  kind: BudKind;
  /** poloha na mateřském výhonu 0..1 (1 = vrchol) */
  t: number;
  dir: Vec3;
  /** předurčená délka výhonu v cm */
  len: number;
  order: number;
  isMain: boolean;
  /** druhý růst po zaštípnutí: den, kdy pupen vyraší ještě v téže sezóně */
  flushDay?: number;
  /** v24: pupen založený po řezu mimo dobu růstu – den řezu; na stromě se objeví až v předjaří a postupně nalévá */
  bornDay?: number;
}

/** Drát na výhonu: ohyb = otočení výhonu i s podstromem kolem jeho paty. */
/** Plevel v nádobě. u, v = poloha v půdorysu nádoby (−1..1 vůči polovině šířky a hloubky). */
export interface Weed { id: number; kind: 'dandelion' | 'grass' | 'celandine' | 'nettle'; u: number; v: number; born: number; size: number; variant: number; rot: number }

export interface Wire {
  day: number;
  axis: Vec3;
  angle: number; // rad
  z: number; // 0 = ostrý ohyb v nasazení, jinak podíl délky, přes který jde oblouk
  set: number; // 0..1 jak moc už dřevo nový tvar drží
  area0: number; // průřez při nasazení (pro zarůstání drátu)
  /** v8: oblouk, který dřevo drželo už před tímto drátováním – po sundání drátu se větev vrací k němu, ne k rovné */
  from?: { axis: Vec3; angle: number; z: number } | null;
}

/** Roční přírůstek (růstová jednotka) – základní stavební prvek stromu. */
export interface Shoot {
  id: number;
  parent: number; // id rodiče, -1 = kořenový
  attachT: number; // místo na rodiči 0..1
  dir: Vec3; // směr ve světových souřadnicích (Y nahoru)
  order: number; // 0 = kmen, 1 = větev, 2 = větvička…
  isMain: boolean; // pokračování osy rodiče (terminál)
  kind: ShootKind;
  bornYear: number;
  bornDay: number;
  targetLen: number; // cílová délka po dorůstu (cm)
  len: number; // aktuální délka (cm)
  elong: boolean; // právě se prodlužuje (svíčka)
  delay: number; // zpoždění rašení v denních stupních
  gdd0: number; // teplotní suma při vzniku (jen epikotyl)
  needleCount: number; // počet svazečků (u děloh/primárních jehlic počet jehlic)
  needleLen: number; // cílová délka jehlic (cm)
  needleLive: number; // 0..1 podíl živých jehlic
  shedding: boolean; // zastíněný výhon – jehlice letos opadají
  area: number; // průřez dřeva v cm²
  dead: boolean;
  deadYear: number;
  tipCut: boolean; // vrchol odstraněn (zaštípnutí / řez)
  split?: boolean; // vnější část výhonu rozděleného při drátování (nemá holou patu ani nový kloub)
  cutId?: number; // nextId v okamžiku řezu – výhony s vyšším id vyrostly až po něm
  stimulus: number; // podnět k tvorbě zpětných pupenů po řezu
  /** v23: kolik stupňů prověšení (+) nebo napřimování (−) výhonu letos ještě zbývá a kolik připadá na den */
  sagLeft?: number; sagStep?: number;
  /** natočení kolem vlastní osy, které drží drát (rad, se znaménkem), a jak moc už ho drží dřevo (0..1).
   *  Po sundání drátu se nezafixovaný podíl vrátí; dřevo namáhá jen nezafixovaný podíl. */
  twist?: number; twistSet?: number;
  light: number; // 0..1 oslunění
  leafLight?: number; // v10: světlo u listů výhonu (jemná mřížka, započítává i listy ve stejném shluku)
  shadedYear?: number; // v10: rok, kdy výhon kvůli stínu shodil listy (nebo je vůbec nevyrašil)
  fol: number; // olistění celého podstromu (cache pro tloušťkový růst)
  wire: Wire | null;
  /** oblouk: výhon se od paty plynule stáčí kolem osy o úhel angle na prvních z své délky */
  arc: { axis: Vec3; angle: number; z: number } | null;
  scar: boolean; // drát zarostl do kůry – jizva (od v29 se tloustnutím větve zahojí)
  scarArea?: number; // v29: průřez větve ve chvíli, kdy z ní byl zarostlý drát sundán
  scarDeep?: number; // v29: jak hluboko drát zarostl (0,4 = sotva, 1 = hluboko)
  male: boolean; // samčí šištice na bázi letorostu (jen v roce vzniku)
  cone: boolean; // samičí šiška u vrcholu (zraje do 3. roku)
  /** olistěné druhy: počet živých úžlabních pupenů / krátkých výhonů na tomto úseku */
  dormant?: number;
  heir?: boolean; // větev, která převzala roli vrcholu (pravidla v3): postupně se napřimuje i stávající dřevo
  buds: Bud[];
}

/** Povrchový kořen (nebari): směr, relativní délka a síla. */
export interface SurfaceRoot { az: number; len: number; thick: number; id: number }

export type Stage = 'seed' | 'growing' | 'dead';

export interface State {
  seed: number;
  /** druh stromu (viz species.ts); hry bez údaje jsou borovice */
  species?: string;
  /** počet pupenů čekajících na druhý růst téže sezóny */
  pendingFlush?: number;
  /** v14: uvolnění vrcholové dominance po zkrácení vrcholu (0..1); spotřebuje se při zakládání pupenů */
  release?: number;
  /** v23: kolik dní ještě běží postupné prověšování a napřimování naplánované pro tento rok */
  sagDays?: number;
  /** v18: zásoby – nedávná produkce olistění, ze které strom po silném řezu obráží; rok od roku se vyčerpávají */
  stored?: number;
  /** v19: na jak velkou korunu (produkci olistění) jsou kořeny stavěné, a zásoby 0..1 */
  rootCap?: number; vigor?: number;
  /** verze pravidel růstu: 1 = původní, 2 = po úpravě misek, větvení a náhrady vrcholu, 3 = navíc soběstačnost větví,
   *  4 = pahýl listnáče obráží více pupeny po celé délce, ne jedním u řezu,
   *  5 = mladé listnáče a modřín rostou výrazně rychleji (mladistvá vitalita) */
  rules: number;
  day: number; // absolutní den od 1. ledna roku 0
  gdd: number; // teplotní suma od začátku roku (°C·den nad +5 °C)
  nextId: number;
  pot: PotType;
  stage: Stage;
  shoots: Shoot[];
  flushedYear: number;
  budSetYear: number;
  budSetGdd: number;
  /** poslední spočtená produkce a růstový rozpočet (pro UI) */
  production: number;
  budget: number;
  /** kořeny v jednotkách olistění, které uživí; potCap = kolik se jich vejde do nádoby */
  roots: number;
  potCap: number;
  potId: string; // nádoba z katalogu POTS
  nebari: SurfaceRoot[];
  /** posun stromu od středu nádoby, v podílu poloviny jejího rozměru (−1…1); jen vzhled */
  potOffset?: [number, number];
  weeds?: Weed[]; // v12: plevel v nádobě
  weedNext?: number; // vlastní číslování plevele (nesmí měnit čísla výhonů, na nichž závisí růst)
  bound?: number; // v9: roky strávené v přerostlé nádobě od posledního přesazení (vyčerpaný substrát)
  mossAge?: number; // dny, po které mech na substrátu nerušeně roste (jen vzhled)
  mound?: number; // 0..1 navršení substrátu ke kmeni (jen vzhled)
  glaze?: string; // barva misky z GLAZES (jen vzhled)
  /** stres z přesazení 0..1+ (>= 1 strom nepřežije) */
  stress: number;
  repotDay: number;
}

export type Action =
  | { day: number; type: 'cut'; shoot: number; t: number; label?: string }
  | { day: number; type: 'bud'; shoot: number; bud: number; label?: string }
  | { day: number; type: 'repot'; pot: PotType; potId?: string; prune?: number; yaw?: number; tiltX?: number; tiltZ?: number; spread?: number; offX?: number; offZ?: number; mound?: number; glaze?: string; moss?: 'none' | 'keep' | 'full'; label?: string }
  | { day: number; type: 'wire'; shoot: number; axis: Vec3; angle: number; z?: number; at?: number; to?: number; label?: string }
  | { day: number; type: 'unwire'; shoot: number; label?: string }
  | { day: number; type: 'unwireAll'; only?: 'biting'; label?: string }
  | { day: number; type: 'cleanDead'; label?: string }
  | { day: number; type: 'moss'; label?: string }
  | { day: number; type: 'weed'; id?: number; label?: string }
  | { day: number; type: 'leaf'; shoots: number[]; keep: number; label?: string }
  | { day: number; type: 'cutMany'; cuts: { shoot: number; t: number }[]; label?: string }
  | { day: number; type: 'rules'; rules: number; label?: string }
  | { day: number; type: 'twist'; shoot: number; at?: number; angle: number; label?: string };

export type ActionInput =
  | { type: 'cut'; shoot: number; t: number; label?: string }
  | { type: 'bud'; shoot: number; bud: number; label?: string }
  | { type: 'repot'; pot: PotType; potId?: string; prune?: number; yaw?: number; tiltX?: number; tiltZ?: number; spread?: number; offX?: number; offZ?: number; mound?: number; glaze?: string; moss?: 'none' | 'keep' | 'full'; label?: string }
  | { type: 'wire'; shoot: number; axis: Vec3; angle: number; z?: number; at?: number; to?: number; label?: string }
  | { type: 'unwire'; shoot: number; label?: string }
  | { type: 'unwireAll'; only?: 'biting'; label?: string }
  | { type: 'cleanDead'; label?: string }
  | { type: 'moss'; label?: string }
  | { type: 'weed'; id?: number; label?: string }
  | { type: 'leaf'; shoots: number[]; keep: number; label?: string }
  | { type: 'cutMany'; cuts: { shoot: number; t: number }[]; label?: string }
  | { type: 'rules'; rules: number; label?: string }
  | { type: 'twist'; shoot: number; at?: number; angle: number; label?: string };
