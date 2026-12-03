// „Zahradník modřínů“: vypěstuje modřín ve stylu volně vzpřímeném (mojogi) se svěšenými plochými patry stejnými
// zásahy, jaké má hráč (řez, zaštipování, drát, přesazení, pletí), a uloží hru + kód pro „Importovat sbírku z kódu“.
//   node scripts/run.mjs scripts/larch.ts [výstup.json]     (DIAG=1 vypíše stav po letech, SEED=n jiné semínko)
//
// Zásady převzaté z bonsajové praxe. Zdroje (skutečně přečtené stránky):
//   bonsai-shop.com/en/species/larch (modřín: drát po opadu jehlic, může zůstat do dalšího podzimu, sundat, když se
//     zařezává, a hned nasadit znovu, pokud větev nedrží; i silné větve jsou ohebné),
//   bonsai4me.com/speciesguides/larix-larch-bonsai/ (drát v předjaří, hlídat zarůstání, staré větve drátovat opakovaně),
//   bonsai4me.com/wiring-bonsai/ (pořadí kmen → hlavní větve → větvičky; ohyby v místech větvení; postranní větvičky
//     na vnější straně ohybu; pohyb do stran i nahoru/dolů, žádný rovný úsek; jehličnany drátovat i v pozdním létě),
//   bonsai4me.com/styling-juniper-bonsai-branches-part-one-thinning-out/ a …-part-two-wiring-and-placement/ (patro:
//     odspodu nahoru, nejdřív hlavní větev, pak sekundární a terciární; malé plošky rozložit do vějíře; pryč, co
//     roste dolů a nahoru; prosvětlit, aby vnitřek neodumíral),
//   bonsai4me.com/bonsai-apex-crown-building/ (vrchol je široká klenba z několika lehkých větví, ne špička ani
//     kolo loukotí; nesmí být od koruny oddělen pruhem), crataegus.com – How to clean up juniper foliage (čistý
//     spodek patra), bonsaitonight.com – Refining Korean hornbeam (mezery mezi patry, zaoblený vrchol).
//  KMEN    – výrazný pohyb do „S“ v rovině pohledu: od země šikmo (sázeno nakloněné), asi ve čtvrtině výšky ohyb
//            na druhou stranu a pod vrcholem zpět nad patu. Ohýbá se drátem, dokud je kmen tenký, a ohyb se
//            v dalších zimách doplňuje. Zesílit ho nechá volná půda a „obětní“ větve (část větví každého přeslenu
//            a vše pod korunou i nad ní), které rostou volně a při vyzvednutí se odstraní. Budoucí patra se
//            od prvního roku drží jako krátké pahýly s pupeny: zůstanou tenká, živá u kmene a ve světle (obětní
//            větve se proto u kmene čistí od větviček). Nakonec se kmen zkrátí na boční větev – nový vrchol.
//  VĚTVE   – spodní třetina kmene holá; první větev do strany, druhá na opačnou stranu, třetí dozadu, a tak dál
//            do spirály; ve spodních dvou třetinách žádná větev na diváka; z jednoho přeslenu nejvýš dvě a nikdy
//            dvě proti sobě („závora“); nad sebou ne ve stejném směru; čím níž, tím delší, silnější a víc svěšená.
//  PATRA   – větev se drátuje hned u kmene strmě dolů (dole asi 45° pod vodorovnou, nahoře kolem 25°) a případně
//            se u kmene stočí do strany; vnější část je plošší, takže patro visí pod místem nasazení. Při pohledu
//            shora: hlavní linie, z ní střídavě vlevo a vpravo postranní větvičky rozložené do vějíře, obrys
//            zaoblený a ke špičce užší. Patro je tenké, spodek čistý (co míří dolů a nejde srovnat, pryč).
//            Pater je málo (3–4 a vrchol), s jasnou mezerou mezi sebou, nejnižší je nejdelší.
//  DRÁTOVÁNÍ – každý úsek větve i větvičky dostane v místě větvení mírné zalomení střídavě do stran a nahoru/dolů.
//            Drátuje se v předjaří a znovu v pozdním létě (vyzrálé letorosty); drát jde dolů, jakmile dřevo drží
//            nebo začne zarůstat, a co nedrží, se hned drátuje znovu. Ohýbá se jen tolik, kolik dřevo snese.
//            Poslední rok se už nedrátuje – hotový strom je bez drátu.
//  VĚTVENÍ – letorosty během růstu zaštípnout na 2–3 pupeny (druhé rašení ze špičky vylomit, aby se větvička
//            rozdělila na dvě až tři, ne jen prodloužila); v předjaří loňské dlouhé větvičky zkrátit na 2 pupeny.
//            Nikdy neřezat do dřeva bez pupenů/svazečků – takový pahýl u modřínu uschne.
//  KOŘENY  – přesazovat jen v předjaří před rašením, kořeny krátit nejvýš o třetinu a ne každý rok.
//  VRCHOL  – široká klenba z několika krátkých lehkých větví kolem konce kmene (kmen se nad nejvyšší z nich
//            zkracuje, aby netrčel holý kolík); drží se prosvětlený, aby nestínil spodní patra.
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Timeline } from '../src/sim/timeline';
// Skript je vyladěný na pravidla v20; novější pravidla mění růst po řezu a zaštipování, takže by se musel ladit znovu.
const RULES = 20;
import { YEAR, bendLimit, breakRisk, computeFrames, radiusOf, rootFill, rotate, stats } from '../src/sim/util';
import { speciesOf } from '../src/sim/species';
import type { ActionInput, Shoot, Vec3 } from '../src/sim/types';

const nrm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const dAz = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const env = (k: string, d: number) => (process.env[k] !== undefined ? Number(process.env[k]) : d);

const CFG = {
  seed: env('SEED', 21), years: env('YEARS', 24),
  height: 45, // cílová výška v cm
  clear: env('CLEAR', 0.38), // spodní část kmene bez větví
  groundUntil: env('GROUND', 7), // do kdy roste ve volné půdě
  potYear: env('POTY', 11), // přesazení do bonsajové misky
  stripBase: env('SBASE', 14), stripPerH: env('SPERH', 0.19), // do jaké vzdálenosti od kmene se čistí obětní větve (cm + podíl výšky stromu)
  step: env('STEP', 8), // roční přírůstek kmene v cm = rozestup pater (modřín větví jen u konce přírůstku)
  pot: process.env.POT ?? 'b-oval-4',
  reachLow: env('RLOW', 0.46), reachTop: env('RTOP', 0.07), reachExp: env('REXP', 1), // délka pater jako podíl výšky (dole / nahoře)
  stubLen: env('STUB', 2), steepPart: env('STEEP', 0.3), // délka pahýlu budoucího patra v půdě (cm); jak velká část délky patra od kmene padá strmě
  domeFrom: env('DOME', 0.84),
  droopLow: env('DLOW', -0.7), droopTop: env('DTOP', -0.42), // sklon větve hned u kmene (složka y směru: dole asi 40° pod vodorovnou)
  padDroop: env('PDROOP', 0.38), // vnější část větve a plocha patra jsou plošší (podíl sklonu u kmene)
  tilt: env('TILT', 22), leanLow: env('LLOW', -0.5), leanMid: env('LMID', 0.8), turnAt: env('TURN', 10), backAt: env('BACK', 29), // pohyb kmene: úhly od svislice (rad, + doprava) a výšky ohybů
  backGain: env('BGAIN', 3), bendZ: env('BENDZ', 0.4), // jak rázně se vrchol vrací nad patu; přes jakou část úseku se ohyb rozloží
  domeCurve: env('DCURVE', 0.05),
  moreManaged: env('MOREM', 1), // o kolik smí být v přeslenu budoucích pater víc než obětních větví
  wireMinLen: env('WMIN', 0.9), kinkSide: env('KSIDE', 0.28), kinkUp: env('KUP', 0.1), fanAxis: env('FANA', 0.95), fanTwig: env('FANT', 0.75), // drátování větviček: nejkratší drátovaná, zalomení do stran a nahoru/dolů, úhel vějíře (rad)
  setEnough: env('SETOK', 0.85), // drát dolů, když dřevo drží aspoň tolik ohybu (nebo když začne zarůstat)
  trunkBendR: env('TBR', 2.2), elbowZ: env('ELBOWZ', 0.75), // do jaké tloušťky se kmen ještě doohýbá (v20: i silnější dřevo); první ohyb jako dlouhý oblouk, ne loket
  noWireYears: env('NOWIRE', 1), // kolik posledních let se už nedrátuje
  maxSteer: env('STEER', 1.1), // o kolik (rad) se dá větev drátem stočit do strany od směru, kterým vyrostla
  freeBefore: env('FREEB', 1),
  chopAt: env('CHOPAT', 0.85), // v jaké výšce (podíl cílové) se kmen zkracuje na boční větev
  maxApex: env('MAXAPEX', 6), maxPads: env('MAXPADS', 4), padGap: env('PADGAP', 4), // nejvýš tolik pater pod vrcholem a nejmenší svislý rozestup
  keepAxis: 2.7, keepTwig: env('KTWIG', 1.9), // nejkratší zaštípnutí pokračování větve a postranních letorostů (3 a 2 pupeny)
  longTwig: env('LONGTWIG', 7), // delší loňskou koncovou větvičku v zimě zkrátit na dva pupeny
  axisPart: env('APART', 0.3), axisMax: env('AMAX', 6), twigPart: env('TPART', 0.22), twigMax: env('TMAX', 4.5), // jinak podíl délky patra: kratší letorosty se nechají, samy se u konce rozvětví
};
/** délka patra podle výšky nasazení: dole nejdelší, k vrcholu se rychle zkracuje (zaoblený obrys koruny) */
const reachAt = (rel: number) => CFG.height * (CFG.reachTop + (CFG.reachLow - CFG.reachTop) * Math.pow(1 - rel, CFG.reachExp));
type Fr = ReturnType<typeof computeFrames>;
interface Pad { b: Shoot; base: Vec3; rel: number; reach: number; out: Vec3; side: Vec3; target: Vec3; flat: number; n: Vec3; }

class Larch {
  tl = new Timeline(CFG.seed, [], RULES, 'larch');
  keep = new Set<number>(); // vybrané hlavní větve (po vyzvednutí z půdy)
  lifted = false;
  azWant = new Map<number, number>(); // kam má patro mířit (azimut po natočení stromu); větev se tam stáčí drátem u kmene
  yaw = 0; // natočení stromu při volbě čelní strany (rad) – rovina pohybu kmene se otáčí s ním
  managed = new Set<number>(); // v půdě: větve vedené jako budoucí patra (ostatní jsou obětní a jen živí kmen)
  seen = new Set<number>();
  stubs: number[] = []; // větve, které se po vyrašení zkrátí na krátký pahýl se dvěma svazečky
  chopY = CFG.height * 0.86; // výška, kde byl kmen zkrácen na boční větev (nad ní je vrchol)
  pinched: number[] = []; // letos zaštípnuté letorosty (kvůli vylomení druhého rašení)
  get s() { return this.tl.state; }
  go(y: number, doy: number) { this.tl.seek(y * YEAR + doy); }
  /** první den roku, kdy teplotní suma dosáhne dané hodnoty (pěstitel se řídí vývojem stromu, ne kalendářem) */
  goGdd(y: number, gdd: number, from = 100) { this.go(y, from); while (this.s.gdd < gdd && this.s.day < (y + 1) * YEAR - 100) this.tl.seek(this.s.day + 1); }
  act(a: ActionInput) { this.tl.act(a); }
  get year() { return Math.floor(this.s.day / YEAR); }
  kidsMap(): Map<number, Shoot[]> { const m = new Map<number, Shoot[]>(); for (const x of this.s.shoots) if (!x.dead) { let l = m.get(x.parent); if (!l) m.set(x.parent, (l = [])); l.push(x); } return m; }
  trunk(km = this.kidsMap()): Shoot[] {
    const out: Shoot[] = [];
    let cur: Shoot | undefined = this.s.shoots[0];
    while (cur && !cur.dead) { out.push(cur); const k: Shoot[] = km.get(cur.id) ?? []; cur = k.find((x) => x.isMain && x.attachT > 0.98) ?? k.filter((x) => x.isMain).sort((a, b) => b.attachT - a.attachT)[0]; }
    return out;
  }
  /** pro každý živý výhon id hlavní větve, ke které patří (kmen: -1) */
  owner(): Map<number, number> {
    const tr = new Set(this.trunk().map((x) => x.id)), m = new Map<number, number>();
    for (const x of this.s.shoots) { if (x.dead) continue; m.set(x.id, tr.has(x.id) ? -1 : tr.has(x.parent) ? x.id : m.get(x.parent) ?? -2); }
    return m;
  }
  fr() { return computeFrames(this.s); }
  pos(fr: Fr, sh: Shoot, tip = true): Vec3 { const i = fr.index.get(sh.id)! * 3, a = tip ? fr.tip : fr.base; return [a[i], a[i + 1], a[i + 2]]; }
  endDir(sh: Shoot): Vec3 { return sh.arc ? nrm(rotate(sh.dir, sh.arc.axis, sh.arc.angle)) : sh.dir; }

  wireTo(sh: Shoot, target: Vec3, z: number, label: string) {
    if (sh.dead || sh.elong || sh.wire || sh.parent < 0) return false;
    const t = nrm(target);
    let angle = Math.min(Math.acos(Math.max(-1, Math.min(1, dot(sh.dir, t)))), bendLimit(this.s, sh, z) * 0.9);
    const axis = cross(sh.dir, t);
    if (angle < 0.1 || Math.hypot(...axis) < 1e-4) return false;
    // ohýbat jen tolik, kolik dřevo bezpečně snese (počítá se změna proti tvaru, který větev už drží)
    for (let i = 0; i < 6 && breakRisk(this.s, sh, angle, z, nrm(axis)) > 0; i++) angle *= 0.75;
    if (breakRisk(this.s, sh, angle, z, nrm(axis)) > 0 || angle < 0.06) return false;
    this.act({ type: 'wire', shoot: sh.id, axis: nrm(axis), angle, z, label });
    return true;
  }
  unwire(all = false) {
    for (const sh of this.s.shoots.filter((x) => x.wire && !x.dead)) {
      if (all || sh.wire!.set >= CFG.setEnough || sh.area > sh.wire!.area0 * 1.3 || sh.scar) this.act({ type: 'unwire', shoot: sh.id, label: 'Sundán drát' });
    }
  }

  /** hlavní větve: přímo z kmene, mimo jeho pokračování */
  primaries(): Shoot[] {
    const tr = new Set(this.trunk().map((x) => x.id));
    return this.s.shoots.filter((x) => !x.dead && !tr.has(x.id) && tr.has(x.parent));
  }
  relOf(y: number) { return clamp01((y / CFG.height - CFG.clear) / (1 - CFG.clear)); }
  pad(b: Shoot, fr: Fr): Pad {
    const base = this.pos(fr, b, false), rel = this.relOf(base[1]);
    let d = b.dir;
    if (Math.hypot(d[0], d[2]) < 0.25) d = this.endDir(b);
    const aw = this.azWant.get(b.id);
    if (aw !== undefined) d = [Math.cos(aw), 0, Math.sin(aw)];
    const hz = Math.hypot(d[0], d[2]) || 1;
    const out: Vec3 = [d[0] / hz, 0, d[2] / hz];
    const dy = lerp(CFG.droopLow, CFG.droopTop, rel), hzT = Math.sqrt(1 - dy * dy);
    const target: Vec3 = [out[0] * hzT, dy, out[2] * hzT], flat = dy * CFG.padDroop;
    const side = nrm(cross([0, 1, 0], out));
    return { b, base, rel, reach: reachAt(rel), out, side, target, flat, n: nrm(cross(nrm([out[0], flat, out[2]]), side)) };
  }
  /** řez je bezpečný, když pod ním zůstane pupen, svazeček nebo živá větvička (jinak pahýl uschne) */
  safeCut(sh: Shoot, t: number, km: Map<number, Shoot[]>): boolean {
    if ((km.get(sh.id) ?? []).some((k) => k.attachT <= t) || sh.buds.some((b) => b.t <= t)) return true;
    if (sh.dormant === undefined) return true;
    if (this.year > sh.bornYear && Math.round(sh.needleCount * t) >= 1) return true;
    return Math.round(sh.dormant * t) >= 1;
  }

  /** Kmen: výrazný pohyb do „S“ v rovině pohledu. Od země se naklání doleva, asi ve třetině výšky se stáčí doprava
   *  a pod vrcholem zpět nad patu. Ohýbá se, dokud je dřevo tenké, a v dalších zimách se ohyb doplňuje (část se
   *  po sundání drátu vždy vrátí). První dlouhý přírůstek se ohýbá ve dvou místech (drát nasazený v části délky). */
  bendTrunk() {
    const H = CFG.height;
    for (let pass = 0; pass < 2; pass++) {
      const fr = this.fr(), tr = this.trunk();
      for (const sg of tr) {
        if (sg.parent < 0 || sg.kind !== 'shoot' || sg.wire || sg.elong || radiusOf(sg) > CFG.trunkBendR) continue;
        const b0 = this.pos(fr, sg, false), b1 = this.pos(fr, sg);
        const ux: Vec3 = rotate([1, 0, 0], [0, 1, 0], this.yaw), uz: Vec3 = rotate([0, 0, 1], [0, 1, 0], this.yaw), x0 = dot(b0, ux);
        const dirOf = (ang: number, zz: number): Vec3 => nrm([ux[0] * Math.sin(ang) + uz[0] * zz, Math.cos(ang), ux[2] * Math.sin(ang) + uz[2] * zz]);
        if (b0[1] < 4 || b0[1] > H || (this.lifted && b0[1] > this.chopY - 0.5)) continue;
        // dlouhý úsek přes výšku prvního ohybu: spodní část doleva, horní (rozdělená drátem) doprava
        if (pass === 0 && b0[1] < CFG.turnAt - 3 && b1[1] > CFG.turnAt + 4) {
          this.wireTo(sg, dirOf(CFG.leanLow, 0.06), 0, 'Kmen ohnut drátem doleva');
          const at = (CFG.turnAt - b0[1]) / (b1[1] - b0[1]);
          const from = this.s.shoots.find((x) => x.id === sg.id)!.dir, to = dirOf(CFG.leanMid, -0.08);
          const angle = Math.min(Math.acos(Math.max(-1, Math.min(1, dot(from, to)))), bendLimit(this.s, sg, CFG.elbowZ) * 0.9);
          this.act({ type: 'wire', shoot: sg.id, at, axis: nrm(cross(from, to)), angle, z: CFG.elbowZ, label: 'Kmen ohnut drátem doprava' });
          break; // úseky se změnily, projít znovu
        }
        if (pass === 0) continue;
        const mid = (b0[1] + b1[1]) / 2;
        let ang: number;
        if (mid < CFG.turnAt) ang = CFG.leanLow;
        else if (mid < CFG.backAt) ang = CFG.leanMid;
        else ang = Math.max(-0.7, Math.min(0.7, Math.atan2(-x0 * CFG.backGain, Math.max(4, H - 3 - b0[1])))); // zpět nad patu kmene
        const target = dirOf(ang, mid < CFG.turnAt ? 0.06 : mid < CFG.backAt ? -0.08 : 0.05);
        if (Math.acos(Math.min(1, dot(this.endDir(sg), target))) > 0.12) this.wireTo(sg, target, CFG.bendZ, 'Kmen ohnut drátem');
      }
    }
  }

  /** Zkrácení kmene na boční větev, která převezme vrchol (sbíhavý přechod místo pahýlu). */
  chop() {
    const fr = this.fr(), km = this.kidsMap(), tr = this.trunk(km), H = CFG.height;
    let best: { c: Shoot; p: Shoot; sc: number } | null = null;
    for (const p of tr) for (const c of km.get(p.id) ?? []) {
      if (c.isMain && c.attachT > 0.98) continue;
      const b0 = this.pos(fr, c, false), y = b0[1];
      if (y < H * (CFG.chopAt - 0.11) || y > H * (CFG.chopAt + 0.08)) continue;
      // nový vrchol má mířit zpět nad patu kmene a nesmí být moc silný ani mrtvý pahýl
      const e = this.endDir(c), hz = Math.hypot(b0[0], b0[2]) || 1;
      const toward = -(e[0] * b0[0] + e[2] * b0[2]) / hz;
      const sc = toward * 2 + e[1] - Math.abs(y - H * CFG.chopAt) / 4 - (Math.abs(e[2]) > 0.7 ? 0.5 : 0) + (this.managed.has(c.id) ? 6 : 0);
      if (!best || sc > best.sc) best = { c, p, sc };
    }
    if (!best) { this.topTrunk(); return; }
    this.chopY = this.pos(fr, best.c, false)[1];
    this.act({ type: 'cut', shoot: best.p.id, t: Math.min(0.999, best.c.attachT + 0.004), label: 'Kmen zkrácen na boční větev – nový vrchol' });
    if (!this.managed.has(best.c.id)) this.stubs.push(best.c.id);
  }

  /** Výška: vrchol nad cílovou výškou zkrátit (na větvičku pod řezem). */
  topTrunk() {
    const fr = this.fr(), km = this.kidsMap(), tr = this.trunk(km);
    for (let i = 1; i < tr.length; i++) {
      const y0 = this.pos(fr, tr[i], false)[1], top = this.pos(fr, tr[i])[1];
      if (y0 >= CFG.height - 0.3) { this.act({ type: 'cut', shoot: tr[i].id, t: 0, label: 'Vrchol zkrácen na cílovou výšku' }); return; }
      if (top > CFG.height + 0.5 && !tr[i].elong) {
        let t = Math.max(0.15, (CFG.height - y0) / Math.max(0.1, top - y0));
        while (t < 0.92 && !this.safeCut(tr[i], t, km)) t += 0.08;
        if (t < 0.92) { this.act({ type: 'cut', shoot: tr[i].id, t, label: 'Vrchol zkrácen na cílovou výšku' }); return; }
      }
    }
  }

  /** Výška: nic nesmí přerůst cílovou výšku – co ji přesahuje, zkrátit pod ni (obrys vrcholu se drží nízko). */
  capHeight() {
    const fr = this.fr(), km = this.kidsMap(), tr = this.trunk(km);
    // obrys vrcholu je klenutý: nejvýš nad koncem kmene, do stran klesá
    const top = this.pos(fr, tr[tr.length - 1]);
    const lim = (p: Vec3) => CFG.height - CFG.domeCurve * Math.min(10, Math.hypot(p[0] - top[0], p[2] - top[2])) ** 2;
    const cuts: { shoot: number; t: number }[] = [], gone = new Set<number>();
    for (const sh of this.s.shoots) {
      if (sh.dead || sh.parent < 0) continue;
      if (gone.has(sh.parent)) { gone.add(sh.id); continue; }
      const p0 = this.pos(fr, sh, false), p1 = this.pos(fr, sh), y0 = p0[1], y1 = p1[1], H = lim(p1);
      if (y0 > lim(p0) + 0.2) { cuts.push({ shoot: sh.id, t: 0 }); gone.add(sh.id); continue; }
      if (y1 <= H + 0.6 || sh.elong) continue;
      let t = Math.max(0.12, (H - y0) / Math.max(0.1, y1 - y0));
      while (t < 0.92 && !this.safeCut(sh, t, km)) t += 0.08;
      if (t >= 0.92) continue;
      cuts.push({ shoot: sh.id, t });
      for (const k of km.get(sh.id) ?? []) if (k.attachT > t) gone.add(k.id);
    }
    if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Vrchol zkrácen na cílovou výšku (${cuts.length})` });
  }

  /** Vrchol se nestaví z holé špičky kmene, ale z několika krátkých větví navrstvených do klenby: jakmile je jich dost,
   *  kmen se nad nejvyšší z nich každou zimu zkrátí, aby z vrcholu netrčel holý kolík. */
  trimLeader() {
    const fr = this.fr(), km = this.kidsMap(), tr = this.trunk(km);
    const apex = this.primaries().filter((b) => this.keep.has(b.id)).map((b) => this.pos(fr, b, false)[1]).filter((y) => y >= this.chopY - 1);
    const tipY = this.pos(fr, tr[tr.length - 1])[1];
    if (apex.length < CFG.maxApex - 1 && tipY < CFG.height - 1.5) return;
    if (!apex.length) return;
    const yTop = Math.max(...apex) + 0.7;
    for (let i = tr.length - 1; i > 0; i--) {
      const sg = tr[i], y0 = this.pos(fr, sg, false)[1], y1 = this.pos(fr, sg)[1];
      if (sg.elong || y1 <= yTop + 0.4) return;
      if (y0 >= yTop - 0.1) { this.act({ type: 'cut', shoot: sg.id, t: 0, label: 'Holá špička kmene nad vrcholem odstraněna' }); continue; }
      let t = (yTop - y0) / Math.max(0.1, y1 - y0);
      while (t < 0.95 && !this.safeCut(sg, t, km)) t += 0.07;
      if (t < 0.95) this.act({ type: 'cut', shoot: sg.id, t, label: 'Kmen zkrácen těsně nad nejvyšší větev vrcholu' });
      return;
    }
  }

  /** Vrchol: nový vůdčí výhon srovnat nad patu kmene. */
  wireApex() {
    const fr = this.fr(), tr = this.trunk();
    for (const sg of tr) {
      const b0 = this.pos(fr, sg, false);
      if (b0[1] < this.chopY - 0.5 || sg.wire || sg.elong || radiusOf(sg) > 0.6 || sg.parent < 0) continue;
      const k = Math.min(0.45, Math.hypot(b0[0], b0[2]) * 0.05), hz = Math.hypot(b0[0], b0[2]) || 1;
      const target = nrm([(-b0[0] / hz) * k, 1, (-b0[2] / hz) * k]);
      if (Math.acos(Math.min(1, dot(this.endDir(sg), target))) > 0.3) this.wireTo(sg, target, 0.8, 'Vrchol srovnán drátem');
    }
  }

  /** V půdě: z nových větví budoucí koruny vybrat zhruba polovinu (do různých stran) jako budoucí patra – ta se od
   *  začátku zaštipují, zůstanou tenká a větví se u kmene. Ostatní jsou obětní: rostou volně a zesilují kmen. */
  chooseManaged() {
    const fr = this.fr(), H = CFG.height;
    const prim = this.primaries().map((b) => ({ b, y: this.pos(fr, b, false)[1], az: Math.atan2(b.dir[2], b.dir[0]) }))
      .filter((p) => p.y >= H * CFG.clear - 1 && p.y <= H + 1).sort((a, c) => a.y - c.y);
    for (const p of prim) {
      if (this.seen.has(p.b.id)) continue;
      this.seen.add(p.b.id);
      const nearM = prim.filter((q) => this.managed.has(q.b.id) && Math.abs(q.y - p.y) < 3.5);
      const nearF = prim.filter((q) => q !== p && this.seen.has(q.b.id) && !this.managed.has(q.b.id) && Math.abs(q.y - p.y) < 3.5);
      if (nearM.length <= nearF.length + (p.y < H * 0.56 ? CFG.moreManaged : 0) && nearM.length < 3 && nearM.every((q) => dAz(q.az, p.az) > 1.0)) this.managed.add(p.b.id);
    }
  }

  /** V půdě: obětní větve a vrchol nesmějí stínit budoucí patra (modřín zastíněné větve shazuje) – jejich olistění
   *  se drží dál od kmene: větvičky obětních větví blízko kmene a větve těsně nad korunou pryč. */
  stripSacrifice() {
    const fr = this.fr(), H = CFG.height, own = this.owner(), by = new Map(this.s.shoots.map((x) => [x.id, x] as const));
    const R = CFG.stripBase + CFG.stripPerH * stats(this.s).height;
    const cuts: { shoot: number; t: number }[] = [], gone = new Set<number>();
    for (const sh of this.s.shoots) {
      if (sh.dead) continue;
      if (gone.has(sh.parent)) { gone.add(sh.id); continue; }
      const o = own.get(sh.id);
      if (o === undefined || o < 0 || this.managed.has(o)) continue;
      const pb = by.get(o)!, y0 = this.pos(fr, pb, false)[1];
      if (y0 < H * CFG.clear - 6) continue; // spodní obětní přeslen je pod korunou a nestíní
      const b0 = this.pos(fr, sh, false), pb0 = this.pos(fr, pb, false);
      if (sh.id === o) { if (y0 > H + 1 && y0 < H + R) { cuts.push({ shoot: sh.id, t: 0 }); gone.add(sh.id); } continue; }
      const axis = sh.isMain && sh.attachT > 0.9 && sh.order === pb.order;
      if (!axis && Math.hypot(b0[0] - pb0[0], b0[2] - pb0[2]) < R) { cuts.push({ shoot: sh.id, t: 0 }); gone.add(sh.id); }
    }
    if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Obětní větve vyčištěny u kmene (${cuts.length})` });
  }

  /** Vyzvednutí z půdy: volba čelní strany a hlavních větví. Vrací natočení stromu ve stupních. */
  liftSelect(): number {
    const fr = this.fr(), H = CFG.height, own = this.owner();
    const cnt = new Map<number, number>();
    for (const o of own.values()) cnt.set(o, (cnt.get(o) ?? 0) + 1);
    const prim = this.primaries().map((b) => ({ b, y: this.pos(fr, b, false)[1], az: Math.atan2(b.dir[2], b.dir[0]), r: radiusOf(b), n: cnt.get(b.id) ?? 1 })).sort((a, c) => a.y - c.y);
    const zone = prim.filter((p) => this.managed.has(p.b.id) && p.y >= H * CFG.clear - 1 && p.y < this.chopY - 1.5);
    type C = (typeof zone)[number] & { a: number; sec: string; want: number };
    let best = null as { yaw: number; kept: C[]; sc: number } | null;
    // Pohyb kmene je v rovině x–y: čelní strana smí být jen mírně pootočená (nebo zrcadlově), aby zůstal vidět.
    // Patra se obsazují odspodu podle vzoru: do strany, na opačnou stranu, šikmo dozadu, šikmo dozadu naproti.
    // Větev nemusí mířit přesně – drátem u kmene se dá stočit do strany (nejvýš o maxSteer), čím méně, tím lépe.
    const SIDES: [string, number, number][] = [['R', -0.25, 1], ['L', Math.PI + 0.25, -1], ['RB', -0.85, 1], ['LB', Math.PI + 0.85, -1]]; // směr patra: do strany nebo šikmo dozadu
    for (const deg of [0, 10, -10, 20, -20, 30, -30, 180, 170, 190, 160, 200, 150, 210]) {
      const yaw = (deg * Math.PI) / 180;
      const base = -(Math.abs(deg) > 90 ? 2 : 0) - Math.abs(Math.abs(deg) > 90 ? Math.abs(deg) - 180 : deg) / 10;
      const kept: C[] = [];
      const dfs = (i: number, steer: number) => {
        if (kept.length) {
          const sc = base + kept.length * 10 - steer * 3 - (kept[0].y - H * CFG.clear) * 1.2 + (kept[0].sec === 'R' ? 2 : 0) + (kept[1] && kept[1].sec.length === 1 ? 2.5 : 0) + Math.min(3, kept[0].n / 10); // nejnižší dlouhá větev raději vpravo
          if (!best || sc > best.sc) best = { yaw, kept: kept.slice(), sc };
        }
        if (i >= zone.length || kept.length >= CFG.maxPads) return;
        const p0 = zone[i], last = kept[kept.length - 1], a = p0.az - yaw;
        if (!last || p0.y - last.y >= CFG.padGap) for (const [sec, want, sd] of SIDES) {
          if (!last && sec.length > 1) continue; // první větev do strany, ne dozadu
          if (last && Math.sign(Math.cos(last.want)) === sd) continue; // střídat strany
          const d = dAz(a, want);
          if (d > CFG.maxSteer) continue;
          kept.push({ ...p0, a, want, sec });
          dfs(i + 1, steer + d);
          kept.pop();
        }
        dfs(i + 1, steer);
      };
      dfs(0, 0);
    }
    for (const p of best?.kept ?? []) this.azWant.set(p.b.id, p.want);
    const keepIds = new Set((best?.kept ?? []).slice(0, 9).map((p) => p.b.id));
    for (const p of prim) {
      if (p.y >= this.chopY - 1.5 && this.managed.has(p.b.id)) continue; // vrcholové větvičky se třídí při zimním řezu
      if (keepIds.has(p.b.id)) this.keep.add(p.b.id);
      else this.act({ type: 'cut', shoot: p.b.id, t: 0, label: this.managed.has(p.b.id) ? 'Odstraněna nevybraná větev' : 'Odstraněna obětní větev' });
    }
    if (process.env.DIAG) console.log('   kandidáti (výška:azimut°):', zone.map((p) => `${p.y.toFixed(0)}:${(p.az * 57.3).toFixed(0)}`).join(' '), '| všechny větve koruny:', prim.filter((p) => p.y > 14 && p.y < 46).map((p) => `${p.y.toFixed(0)}:${(p.az * 57.3).toFixed(0)}${this.managed.has(p.b.id) ? 'm' : ''}`).join(' '));
    if (process.env.DIAG) console.log('   čelní strana: natočení', ((best?.yaw ?? 0) * 180 / Math.PI).toFixed(0), '°, větve:', (best?.kept ?? []).map((p) => `${p.y.toFixed(0)}${p.sec}`).join(' '));
    return ((best?.yaw ?? 0) * 180) / Math.PI;
  }

  /** V misce: nové výhony z kmene – ve vrcholu nechat do stran rozložené, jinde jen jako náhradu za chybějící patro. */
  sortTrunkShoots() {
    const fr = this.fr(), H = CFG.height;
    const info = (b: Shoot) => ({ b, y: this.pos(fr, b, false)[1], a: Math.atan2(b.dir[2], b.dir[0]) });
    const prim = this.primaries().map(info);
    for (const id of [...this.keep]) if (!prim.some((p) => p.b.id === id)) this.keep.delete(id);
    const kept = prim.filter((p) => this.keep.has(p.b.id));
    for (const p of prim.filter((q) => !this.keep.has(q.b.id)).sort((a, c) => radiusOf(c.b) - radiusOf(a.b))) {
      let ok: boolean;
      if (p.y >= this.chopY - 1) ok = kept.filter((q) => Math.abs(q.y - p.y) < 1.6).every((q) => dAz(q.a, p.a) > 1.0) && kept.filter((q) => Math.abs(q.y - p.y) < 1.6).length < 2 && kept.filter((q) => q.y >= this.chopY - 1).length < CFG.maxApex;
      else ok = p.y >= H * CFG.clear && p.y < this.chopY - CFG.padGap && Math.sin(p.a) < 0.72 && kept.filter((q) => q.y < this.chopY - 1).length < CFG.maxPads && kept.every((q) => Math.abs(q.y - p.y) > CFG.padGap + 1.5);
      if (ok) { this.keep.add(p.b.id); kept.push(p); }
      else this.act({ type: 'cut', shoot: p.b.id, t: 0, label: 'Odstraněn výhon z kmene' });
    }
  }

  /** Drátování pater. Pořadí jako u pěstitele: hlavní větev, pak její pokračování, pak postranní větvičky a jejich
   *  větvení. Hlavní větev se láme hned u kmene dolů, dál je plošší. Každý další úsek (ohyb je vždy v místě větvení)
   *  dostane mírné zalomení střídavě do stran a nahoru/dolů, aby nic nebylo rovné. Postranní větvičky se rozloží
   *  do vějíře v ploše patra, střídavě vlevo a vpravo od své osy, a nikdy zpět ke kmeni. */
  wirePads(prims: Shoot[]) {
    const ids = new Set(prims.map((b) => b.id));
    const fr = this.fr(), own = this.owner();
    const pads = new Map<number, Pad>();
    for (const b of prims) pads.set(b.id, this.pad(b, fr));
    const course = new Map<number, Vec3>(), idx = new Map<number, number>(), axis = new Set<number>(), nLat = new Map<number, number>();
    const inPlane = (v: Vec3, n: Vec3): Vec3 => { const o = dot(v, n); return [v[0] - n[0] * o, v[1] - n[1] * o, v[2] - n[2] * o]; };
    let nw = 0;
    for (const sh of this.s.shoots.slice()) {
      const o = own.get(sh.id);
      if (o === undefined || !ids.has(o) || sh.dead) continue;
      const g = pads.get(o)!, flatDir = nrm([g.out[0], g.flat, g.out[2]]);
      let want: Vec3, z = 0, maxR = 0.5, minLen = CFG.wireMinLen, tol = 0.24;
      if (sh.id === o) {
        axis.add(sh.id); idx.set(sh.id, 0); course.set(sh.id, g.target);
        want = g.target; maxR = 1.6; minLen = 0; tol = 0.17;
        if (sh.arc) z = 0.7; // už držený oblouk: dál jen obloukem
      } else {
        const pc = course.get(sh.parent) ?? flatDir, pi = idx.get(sh.parent) ?? 0;
        const cont = sh.isMain && sh.attachT > 0.9;
        const onAxis = cont && axis.has(sh.parent);
        if (onAxis) axis.add(sh.id);
        if (cont) {
          const k = pi + 1, zs = k % 2 ? 1 : -1, zv = (k >> 1) % 2 ? 1 : -1;
          idx.set(sh.id, k);
          let c = pc;
          if (onAxis) {
            const p0 = this.pos(fr, sh, false);
            c = Math.hypot(p0[0] - g.base[0], p0[2] - g.base[2]) < CFG.steepPart * g.reach ? g.target : flatDir;
            maxR = 1.0;
          }
          course.set(sh.id, c);
          const perp = nrm(cross(g.n, c));
          want = nrm([c[0] + perp[0] * CFG.kinkSide * zs + g.n[0] * CFG.kinkUp * zv, c[1] + perp[1] * CFG.kinkSide * zs + g.n[1] * CFG.kinkUp * zv, c[2] + perp[2] * CFG.kinkSide * zs + g.n[2] * CFG.kinkUp * zv]);
        } else {
          // postranní větvička: do vějíře v ploše patra na tu stranu, kam roste; když roste podél osy, střídat strany
          const base = axis.has(sh.parent) ? flatDir : pc, perp = nrm(cross(g.n, base));
          const e = nrm(inPlane(this.endDir(sh), g.n)), sd = dot(e, perp);
          const cnt = nLat.get(sh.parent) ?? 0; nLat.set(sh.parent, cnt + 1);
          const sgn = Math.abs(sd) > 0.3 ? Math.sign(sd) : cnt % 2 ? 1 : -1;
          const fan = axis.has(sh.parent) ? CFG.fanAxis : CFG.fanTwig;
          let c = nrm([base[0] * Math.cos(fan) + perp[0] * Math.sin(fan) * sgn, base[1] * Math.cos(fan) + perp[1] * Math.sin(fan) * sgn, base[2] * Math.cos(fan) + perp[2] * Math.sin(fan) * sgn]);
          if (dot(c, g.out) < 0.05) c = nrm([c[0] + g.out[0] * 0.6, c[1], c[2] + g.out[2] * 0.6]); // nevracet ke kmeni
          course.set(sh.id, c); idx.set(sh.id, cnt);
          const zv = cnt % 2 ? 1 : -1;
          want = nrm([c[0] + g.n[0] * CFG.kinkUp * zv, c[1] + g.n[1] * CFG.kinkUp * zv, c[2] + g.n[2] * CFG.kinkUp * zv]);
        }
        if (g.rel > CFG.domeFrom && !onAxis) continue; // ve vrcholu se větvičky nerovnají do plochy – má být zaoblený
      }
      if (sh.elong || sh.wire || sh.len < minLen || radiusOf(sh) > maxR) continue;
      if (Math.acos(Math.max(-1, Math.min(1, dot(this.endDir(sh), want)))) < tol) continue;
      if (this.wireTo(sh, want, z, sh.id === o ? 'Větev nadrátována od kmene dolů' : axis.has(sh.id) ? 'Pokračování větve: drát a mírné zalomení' : 'Větvička nadrátována do vějíře patra')) nw++;
    }
    return nw;
  }

  /** Zimní řez pater: zaoblený obrys, zkrácení loňských dlouhých větviček na dva pupeny. */
  winterCut(prims: Shoot[], twigs: boolean) {
    const fr = this.fr(), km = this.kidsMap(), sp = speciesOf(this.s), yr = this.year;
    for (const b of prims) {
      if (b.dead) continue;
      if (!this.lifted && this.year >= CFG.groundUntil - CFG.freeBefore) continue; // poslední rok(y) před vyzvednutím už budoucí patra rostou – strom si je do nádoby ponese rozvětvená
      if (!this.lifted) {
        // v půdě: budoucí patro se každou zimu vrací na krátký pahýl s pupeny (zůstane tenké, živé a ve světle)
        const c0: { shoot: number; t: number }[] = (km.get(b.id) ?? []).map((k) => ({ shoot: k.id, t: 0 }));
        // i pahýl se pokaždé o kousek zkrátí: řez nad svazečkem na něm probudí nový pupen, bez toho by časem oslepl
        let t = Math.min(0.93, CFG.stubLen / b.len);
        while (t < 0.95 && !this.safeCut(b, t, new Map())) t += 0.1;
        if (t < 0.95 && !b.elong) c0.push({ shoot: b.id, t });
        if (c0.length) this.act({ type: 'cutMany', cuts: c0, label: 'Budoucí patro zkráceno na pahýl s pupeny' });
        continue;
      }
      const g = this.pad(b, fr), R = g.reach;
      const inside = (p: Vec3) => { const d = sub(p, g.base), u = dot(d, g.out), v = dot(d, g.side); return ((u - 0.46 * R) / (0.54 * R)) ** 2 + (v / (0.44 * R)) ** 2 <= 1; };
      const cuts: { shoot: number; t: number }[] = [];
      const gone = new Set<number>();
      const walk = (sh: Shoot) => {
        if (sh.elong) return;
        const p0 = this.pos(fr, sh, false), p1 = this.pos(fr, sh);
        const kids = km.get(sh.id) ?? [];
        if (sh !== b && !inside(p0)) { cuts.push({ shoot: sh.id, t: 0 }); return; }
        let tCut = 1;
        if (!inside(p1)) {
          let lo = 0, hi = 1;
          for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (inside(mix(p0, p1, m))) lo = m; else hi = m; }
          let t = Math.max(0.1, lo);
          while (t < 0.95 && !this.safeCut(sh, t, km)) t += 0.07;
          if (t < 0.95) { cuts.push({ shoot: sh.id, t }); tCut = t; }
        } else if (twigs && !kids.length && sh.bornYear < yr && !sh.tipCut && sh.len > CFG.longTwig) {
          // loňská dlouhá koncová větvička: na dva pupeny (rozdělí se na dvě)
          const t = (2.3 * sp.internode) / sh.len;
          if (this.safeCut(sh, t, km)) cuts.push({ shoot: sh.id, t });
        } else if (sh !== b && Math.abs(this.endDir(sh)[1]) > 0.85 && radiusOf(sh) > 0.4) { cuts.push({ shoot: sh.id, t: 0 }); return; } // silný výhon kolmo z patra nejde srovnat
        // čistý spodek patra: krátká větvička mířící dolů pod patro (drát ji už nesrovná) pryč
        else if (sh !== b && !kids.length && sh.len < CFG.wireMinLen && sh.bornYear < yr && g.rel <= CFG.domeFrom && dot(this.endDir(sh), g.n) < -0.6) { cuts.push({ shoot: sh.id, t: 0 }); return; }
        for (const k of kids) if (k.attachT <= tCut && !gone.has(k.id)) walk(k);
      };
      walk(b);
      if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Zimní řez patra (${cuts.length})` });
    }
  }

  /** Po vyrašení: silné větve z půdy zkrátit na krátký pahýl se dvěma svazečky. V růstu z nich hned vyraší dva
   *  tenké výhony – nová větev tak vyrůstá u kmene tenká a dá se tvarovat (silný rovný klacek by patro nikdy nedal). */
  cutStubs() {
    const km = this.kidsMap(), by = new Map(this.s.shoots.map((x) => [x.id, x] as const)), tr = new Set(this.trunk(km).map((x) => x.id));
    for (const id of this.stubs) {
      const b = by.get(id);
      if (!b || b.dead) continue;
      const want = tr.has(id) ? 3 : 1.8; // nový vrchol o něco delší
      let t = b.needleCount >= 2 ? Math.max(want / b.len, 1.6 / b.needleCount) : 1;
      if (t >= 1) { const low = (km.get(id) ?? []).map((k) => k.attachT).sort((a, c) => a - c)[0]; if (low === undefined) continue; t = Math.min(0.98, low + 0.01); }
      if (t < 0.95 && this.safeCut(b, t, km)) this.act({ type: 'cut', shoot: id, t, label: tr.has(id) ? 'Nový vrchol zkrácen na pahýl se svazečky' : 'Větev zkrácena na pahýl se dvěma svazečky' });
    }
    this.stubs = [];
  }

  /** Zaštipování letorostů během růstu (měří se délkou, na kterou by letorost dorostl). */
  pinch(leaderKeep: number) {
    const sp = speciesOf(this.s), yr = this.year, fr = this.fr(), own = this.owner(), by = new Map(this.s.shoots.map((x) => [x.id, x] as const));
    const full = (q: Shoot) => (q.elong ? Math.max(q.len, q.targetLen) : q.len);
    const cuts: { shoot: number; t: number }[] = [];
    for (const q of this.s.shoots) {
      if (q.dead || q.kind !== 'shoot' || q.bornYear !== yr || q.tipCut) continue;
      const o = own.get(q.id);
      let keep: number;
      if (o === -1) { if (leaderKeep <= 0 || q.order !== 0) continue; keep = leaderKeep; }
      else {
        if (o === undefined || o < 0) continue;
        const pb = by.get(o)!, y = this.pos(fr, pb, false)[1];
        if (!this.lifted && !this.managed.has(o)) continue; // obětní větve rostou volně
        const reach = reachAt(this.relOf(y));
        if (q.isMain && q.order === pb.order) keep = Math.max(CFG.keepAxis, Math.min(CFG.axisMax, CFG.axisPart * reach));
        else keep = Math.max(CFG.keepTwig, Math.min(CFG.twigMax, CFG.twigPart * reach));
      }
      keep = Math.max(keep, 1.9 * sp.internode);
      if (full(q) > keep * 1.35) { cuts.push({ shoot: q.id, t: Math.min(0.9, Math.max(0.05, keep / full(q))) }); this.pinched.push(q.id); }
    }
    if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Zaštípnuty letorosty (${cuts.length})` });
  }
  /** Druhé rašení ze zaštípnutých letorostů vylomit: větvička se pak v pupenech rozdělí, místo aby se jen prodloužila. */
  rubSecond() {
    const yr = this.year, km = this.kidsMap(), by = new Map(this.s.shoots.map((x) => [x.id, x] as const));
    const cuts: { shoot: number; t: number }[] = [];
    for (const id of this.pinched) {
      const x = by.get(id);
      if (!x || x.dead) continue;
      for (const c of km.get(id) ?? []) if (c.bornYear === yr && c.id > (x.cutId ?? Infinity)) cuts.push({ shoot: c.id, t: 0 });
    }
    this.pinched = [];
    if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Vylomeno druhé rašení (${cuts.length})` });
  }

  diag(y: number) {
    if (!process.env.DIAG) return;
    const q = stats(this.s), pr = this.primaries(), fr = this.fr(), own = this.owner();
    const hasKid = new Set(this.s.shoots.filter((x) => !x.dead).map((x) => x.parent));
    const tips = this.s.shoots.filter((x) => !x.dead && !hasKid.has(x.id)).length;
    const tr = this.trunk();
    const wires = this.s.shoots.filter((x) => x.wire && !x.dead);
    console.log(`  ${String(y + 1).padStart(2)}. rok: drátů ${wires.length} (nedrží ${wires.filter((x) => x.wire!.set < CFG.setEnough).length}), ${q.height.toFixed(0).padStart(3)} cm, kmen ${(q.baseDiameter * 10).toFixed(0).padStart(2)} mm, výhonů ${String(q.shoots).padStart(4)}, konců ${String(tips).padStart(4)}, větví ${pr.length}, jehlic ${q.needles}, kořeny ${(rootFill(this.s) * 100).toFixed(0)} %, ${this.s.pot}, prod ${this.s.production.toFixed(0)} cap ${(this.s.rootCap ?? 0).toFixed(0)} síla ${(this.s.vigor ?? 1).toFixed(2)} roots ${this.s.roots.toFixed(0)} stres ${this.s.stress.toFixed(2)}`);
    if (process.env.DIAG === '2' || y === CFG.years - 1) {
      console.log('     kmen ø mm po úsecích:', tr.map((t) => `${this.pos(fr, t, false)[1].toFixed(0)}:${(radiusOf(t) * 20).toFixed(0)}`).join(' '), '| x a náklon konce:', tr.map((t) => `${this.pos(fr, t, false)[0].toFixed(1)}/${(Math.atan2(this.endDir(t)[0], this.endDir(t)[1]) * 57.3).toFixed(0)}°${t.wire ? 'w' : ''}`).join(' '));
      for (const b of pr.sort((a, c) => this.pos(fr, a, false)[1] - this.pos(fr, c, false)[1])) {
        const sub2 = this.s.shoots.filter((x) => !x.dead && own.get(x.id) === b.id);
        const tp = sub2.filter((x) => !hasKid.has(x.id));
        const ndl = sub2.reduce((a, x) => a + Math.round(x.needleCount * x.needleLive), 0);
        const lt = tp.map((x) => x.light).sort((a, c) => a - c);
        const p0 = this.pos(fr, b, false);
        let ext = 0; for (const x of sub2) { const p = this.pos(fr, x); ext = Math.max(ext, Math.hypot(p[0] - p0[0], p[2] - p0[2])); }
        console.log(`     ${this.keep.has(b.id) ? '*' : ' '} větev ${String(b.id).padStart(6)} y ${p0[1].toFixed(0).padStart(3)} az ${(Math.atan2(b.dir[2], b.dir[0]) * 57.3).toFixed(0).padStart(4)}° ø ${(radiusOf(b) * 20).toFixed(1).padStart(4)} mm, dosah ${ext.toFixed(0).padStart(2)} cm, výhonů ${String(sub2.length).padStart(4)}, konců ${String(tp.length).padStart(4)}, jehlic ${String(ndl).padStart(4)}, světlo min ${(lt[0] ?? 0).toFixed(2)} med ${(lt[lt.length >> 1] ?? 0).toFixed(2)}, sklon ${(Math.asin(b.dir[1]) * 57.3).toFixed(0)}°/${(Math.asin(this.endDir(b)[1]) * 57.3).toFixed(0)}°${b.wire ? ' drát ' + b.wire.set.toFixed(2) : ''} dl ${b.len.toFixed(1)}`);
      }
    }
  }

  run() {
    for (let y = 0; y < CFG.years; y++) {
      const pot = y >= CFG.groundUntil, last = y >= CFG.years - CFG.noWireYears;
      // --- předjaří (pupeny ještě nenalévají): přesazení, řez a drát v bezlistém stavu
      this.go(y, 48);
      if (this.s.stage === 'dead') { console.log('strom uhynul v roce', y); break; }
      if (y === 1) this.act({ type: 'repot', pot: 'ground', potId: 'ground', prune: 0, tiltZ: CFG.tilt, label: 'Vysazeno do volné půdy, šikmo' });
      if (y === CFG.groundUntil) {
        this.chop();
        const yaw = this.liftSelect();
        this.yaw = (yaw * Math.PI) / 180;
        this.lifted = true;
        this.act({ type: 'repot', pot: 'training', potId: 't10', prune: 0.3, yaw, label: 'Vyzvednuto z půdy do kontejneru, zvolena čelní strana' });
      } else if (y === CFG.potYear) this.act({ type: 'repot', pot: 'bonsai', potId: CFG.pot, prune: 0.3, spread: 1, moss: 'full', label: 'Přesazeno do bonsajové misky' });
      else if (y >= CFG.potYear + 3 && (y - CFG.potYear) % 3 === 0 && rootFill(this.s) > 0.6) this.act({ type: 'repot', pot: this.s.pot, potId: this.s.potId, prune: 0.3, moss: 'keep', label: 'Přesazeno, kořeny zakráceny' });
      if (pot && this.s.weeds?.length) this.act({ type: 'weed', label: 'Vypleto' });
      if (y >= 2 && !last) this.bendTrunk();
      if (pot && this.s.shoots.some((x) => x.dead)) this.act({ type: 'cleanDead', label: 'Odstraněny suché větve' });
      if (y >= 3) this.unwire();
      if (pot) { this.capHeight(); this.sortTrunkShoots(); this.trimLeader(); if (!last) this.wireApex(); }
      if (!pot && y >= 3) this.stripSacrifice();
      if (y >= 3) { const pr = () => this.primaries().filter((b) => pot || this.managed.has(b.id)); this.winterCut(pr(), true); if (!last) this.wirePads(pr()); }
      // --- po vyrašení (jen v roce vyzvednutí): vybrané silné větve na pahýl
      if (this.stubs.length) { this.goGdd(y, 60); this.cutStubs(); }
      // --- květen: zaštípnutí letorostů na pupeny
      this.pinched = [];
      this.goGdd(y, 350);
      if (!pot && y >= 2) this.chooseManaged();
      this.unwire();
      if (y >= 2) this.pinch(pot ? CFG.keepAxis : 0);
      // --- červen (jen v půdě): vrchol kmene zkrátit na rozestup pater; druhé rašení založí další přeslen
      if (!pot) { this.go(y, 168); if (y >= 2) this.pinchLeader(); }
      // --- před zakládáním pupenů: vylomit druhé rašení ze zaštípnutých letorostů
      this.goGdd(y, 790, 170);
      if (y >= 2) this.rubSecond();
      // --- srpen: sundat zarůstající dráty, vyplet
      this.go(y, 230);
      this.unwire();
      // sundaný drát, který ještě nedrží, hned znovu nasadit a nadrátovat i letošní vyzrálé výhony (pozdní léto je
      // na drát u jehličnanů nejlepší doba); v posledním roce už nový drát ne – na výstavu má jít strom bez něj
      if (pot && !last) this.wirePads(this.primaries());
      if (pot && this.s.weeds?.length) this.act({ type: 'weed', label: 'Vypleto' });
      this.diag(y);
    }
    // --- poslední předjaří: úklid před výstavou (suché větvičky, obrys), bez nového drátu
    this.go(CFG.years, 48);
    if (this.s.stage !== 'dead') {
      if (this.s.shoots.some((x) => x.dead)) this.act({ type: 'cleanDead', label: 'Odstraněny suché větve' });
      this.unwire();
      this.capHeight();
      this.winterCut(this.primaries(), false);
    }
    this.go(CFG.years, 60); // předjaří: bez jehlic, je vidět stavba větví
    return this;
  }

  /** V půdě: vrchol kmene v červnu zkrátit, dokud se zakládají patra budoucí koruny; nad ní roste volně a kmen sílí. */
  pinchLeader() {
    const yr = this.year, fr = this.fr(), tr = this.trunk();
    const q = tr[tr.length - 1];
    if (!q || q.bornYear !== yr || q.tipCut || q.kind !== 'shoot') return;
    if (this.pos(fr, q, false)[1] > CFG.height + 2) return;
    const full = q.elong ? Math.max(q.len, q.targetLen) : q.len;
    if (full > CFG.step * 1.2) this.act({ type: 'cut', shoot: q.id, t: Math.max(0.1, CFG.step / full), label: 'Vrchol kmene zaštípnut' });
  }
}

const g = new Larch().run();
const s = g.s, q = stats(s);
const rec = { name: 'Modřín – volně vzpřímený', species: 'larch', seed: CFG.seed, rules: RULES, day: s.day, height: q.height, actions: g.tl.actions };
const out = process.argv[2] || 'larch.json';
writeFileSync(out, JSON.stringify(rec));
writeFileSync(out.replace(/\.json$/, '.code.txt'), 'BONSAI-SBIRKA-1:' + gzipSync(Buffer.from(JSON.stringify({ app: 'bonsai-simulator', v: 1, trees: [rec] }))).toString('base64'));
console.log(`modřín: ${q.height.toFixed(0)} cm, kmen ${(q.baseDiameter * 10).toFixed(0)} mm, výhonů ${q.shoots}, zásahů ${g.tl.actions.length}, stav ${s.stage} → ${out}`);
