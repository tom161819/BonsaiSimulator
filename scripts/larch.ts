// „Zahradník modřínů“: vypěstuje modřín ve stylu volně vzpřímeném se svěšenými patry stejnými zásahy, jaké má
// hráč (řez, zaštipování, drát, přesazení), a uloží hru + kód pro „Importovat sbírku z kódu“.
//   node scripts/run.mjs scripts/larch.ts [výstup.json]     (DIAG=1 vypíše stav po letech)
// Zásady, kterými se řídí:
//  - kmen: v mládí ohnout drátem do mírných protisměrných ohybů, v půdě nechat zesílit, pak zkrátit na cílovou výšku
//  - větve: spodní třetina kmene holá, větve střídavě do stran a dozadu, čím níž, tím delší a víc svěšené
//  - drát: v bezlistém stavu; hlavní větev dolů, její větvičky do jedné plochy (patra), drát sundat, než zaroste
//  - zaštipování: letorosty během růstu na 2 pupeny; v zimě loňské větvičky zkrátit na 2–3 pupeny (dělení po dvou)
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Timeline } from '../src/sim/timeline';
import { RULES_LATEST } from '../src/sim/params';
import { YEAR, bendLimit, computeFrames, radiusOf, rootFill, stats } from '../src/sim/util';
import { speciesOf } from '../src/sim/species';
import type { ActionInput, Shoot, Vec3 } from '../src/sim/types';

const nrm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const CFG = {
  seed: Number(process.env.SEED ?? 21), years: 24,
  height: 46, // cílová výška v cm
  clear: 0.36, // spodní část kmene bez větví
  groundUntil: 7, // do kdy roste ve volné půdě
  potYear: 11,
  step: 8, // roční přírůstek kmene v cm = rozestup pater (modřín větví jen u konce přírůstku) // přesazení do bonsajové misky
  pot: 'b-oval-6',
  spacing: 3.2, // nejmenší rozestup větví na kmeni (cm)
  maxBranches: 11,
  reachLow: 0.5, reachTop: 0.12, // délka pater jako podíl výšky (dole / nahoře)
  droopLow: -0.55, droopTop: -0.15, // sklon pater (složka y směru)
  keepTwig: 2.6, // na kolik pupenů se v zimě zkracují loňské větvičky
};

class Larch {
  tl = new Timeline(CFG.seed, [], RULES_LATEST, 'larch');
  get s() { return this.tl.state; }
  go(y: number, doy: number) { this.tl.seek(y * YEAR + doy); }
  act(a: ActionInput) { this.tl.act(a); }
  get year() { return Math.floor(this.s.day / YEAR); }
  kids(id: number) { return this.s.shoots.filter((x) => x.parent === id && !x.dead); }
  trunk(): Shoot[] {
    const out: Shoot[] = [];
    let cur: Shoot | undefined = this.s.shoots[0];
    while (cur && !cur.dead) { out.push(cur); cur = this.kids(cur.id).find((k) => k.isMain && k.attachT > 0.98) ?? this.kids(cur.id).filter((k) => k.isMain).sort((a, b) => b.attachT - a.attachT)[0]; }
    return out;
  }
  subtree(id: number): Set<number> { const set = new Set<number>([id]); for (const x of this.s.shoots) if (set.has(x.parent)) set.add(x.id); return set; }
  fr() { return computeFrames(this.s); }
  pos(fr: ReturnType<typeof computeFrames>, sh: Shoot, tip = true): Vec3 { const i = fr.index.get(sh.id)! * 3, a = tip ? fr.tip : fr.base; return [a[i], a[i + 1], a[i + 2]]; }

  wireTo(sh: Shoot, target: Vec3, z: number, label: string) {
    if (sh.dead || sh.elong || sh.wire || sh.parent < 0) return false;
    const t = nrm(target);
    const angle = Math.min(Math.acos(Math.max(-1, Math.min(1, dot(sh.dir, t)))), bendLimit(this.s, sh, z) * 0.9);
    const axis = cross(sh.dir, t);
    if (angle < 0.1 || Math.hypot(...axis) < 1e-4) return false;
    this.act({ type: 'wire', shoot: sh.id, axis: nrm(axis), angle, z, label });
    return true;
  }
  unwire(all = false) {
    for (const sh of this.s.shoots.filter((x) => x.wire && !x.dead)) {
      if (all || sh.wire!.set >= 0.9 || sh.area > sh.wire!.area0 * 1.25 || sh.scar) this.act({ type: 'unwire', shoot: sh.id, label: 'Sundán drát' });
    }
  }

  /** hlavní větve: přímo z kmene, mimo jeho pokračování */
  primaries(): Shoot[] {
    const tr = new Set(this.trunk().map((x) => x.id));
    return this.s.shoots.filter((x) => !x.dead && !tr.has(x.id) && tr.has(x.parent));
  }

  /** Kmen: mladé úseky ohnout do protisměrných ohybů (jen dokud jsou ohebné). */
  bendTrunk() {
    const tr = this.trunk();
    for (let k = 1; k < tr.length; k++) {
      const sg = tr[k];
      if (sg.wire || sg.elong || radiusOf(sg) > 0.5) continue;
      const side = k % 2 ? 1 : -1, az = 0.5 + k * 0.9;
      const lean = 0.42;
      this.wireTo(sg, [Math.sin(lean) * Math.cos(az) * side, Math.cos(lean), Math.sin(lean) * Math.sin(az) * side * 0.5], 0.85, 'Kmen ohnut drátem');
    }
  }

  /** Výška: kmen nad cílovou výškou zkrátit na nejbližší větev pod ní; vrchol pak tvoří poslední větev. */
  topTrunk() {
    const fr = this.fr(), tr = this.trunk();
    for (let i = 1; i < tr.length; i++) {
      if (this.pos(fr, tr[i], false)[1] >= CFG.height * 0.92) { this.act({ type: 'cut', shoot: tr[i].id, t: 0, label: 'Kmen zkrácen na cílovou výšku' }); return; }
      const top = this.pos(fr, tr[i])[1];
      if (top > CFG.height) {
        const t = Math.max(0.15, (CFG.height - this.pos(fr, tr[i], false)[1]) / Math.max(0.1, top - this.pos(fr, tr[i], false)[1]));
        if (t < 0.92) { this.act({ type: 'cut', shoot: tr[i].id, t, label: 'Vrchol zkrácen na cílovou výšku' }); return; }
      }
    }
  }

  /** Výběr větví: holý spodek, rozestupy, střídání stran; přebytečné pryč. */
  select(final: boolean) {
    const fr = this.fr();
    const H = Math.min(CFG.height, Math.max(10, stats(this.s).height));
    const prim = this.primaries().map((b) => ({ b, y: this.pos(fr, b, false)[1], az: Math.atan2(b.dir[2], b.dir[0]), r: radiusOf(b) })).sort((a, c) => a.y - c.y);
    void H;
    const dAz = (a: number, b2: number) => Math.abs(Math.atan2(Math.sin(a - b2), Math.cos(a - b2)));
    if (!final) return;
    // modřín větví v přeslenech u konce ročního přírůstku: v každém nechat 2–3 větve do různých stran,
    // nad sebou ne ve stejném směru; spodek kmene holý
    const whorls: (typeof prim)[] = [];
    for (const p of prim) { const w = whorls[whorls.length - 1]; if (w && p.y - w[0].y < 4) w.push(p); else whorls.push([p]); }
    if (process.env.DIAG) console.log('   přesleny:', whorls.map((w) => `${w[0].y.toFixed(0)}cm×${w.length}`).join(' '));
    let below: typeof prim = [];
    for (const w of whorls) {
      const low = w[0].y < CFG.height * CFG.clear;
      const keep: typeof prim = [];
      for (const p of w.slice().sort((a, c) => c.r - a.r)) {
        const front = Math.abs(dAz(p.az, Math.PI / 2)) < 0.35 && p.y < CFG.height * 0.7; // větev mířící na diváka zakrývá kmen
        const ok = !low && !front && keep.length < (p.y > CFG.height * 0.8 ? 4 : 3) && keep.every((q) => dAz(q.az, p.az) > 1.0) && below.every((q) => dAz(q.az, p.az) > 0.35);
        if (ok) keep.push(p);
        else this.act({ type: 'cut', shoot: p.b.id, t: 0, label: low ? 'Odstraněna větev ze spodku kmene' : front ? 'Odstraněna větev mířící dopředu' : 'Odstraněna přebytečná větev přeslenu' });
      }
      if (keep.length) below = keep;
    }
  }

  /** Patra: hlavní větev drátem dolů, větvičky na ní do jedné plochy. */
  wirePads() {
    const fr = this.fr();
    for (const b of this.primaries()) {
      const rel = Math.min(1, this.pos(fr, b, false)[1] / CFG.height);
      const droop = CFG.droopLow + (CFG.droopTop - CFG.droopLow) * rel;
      const hz = Math.hypot(b.dir[0], b.dir[2]) || 1;
      const out: Vec3 = nrm([b.dir[0] / hz, 0, b.dir[2] / hz]);
      const target: Vec3 = nrm([out[0], droop, out[2]]);
      // hlavní osa větve: úseky navazující za sebou
      const axis: Shoot[] = [b];
      for (let cur = b; ;) { const nx = this.kids(cur.id).find((k) => k.isMain && k.attachT > 0.9); if (!nx) break; axis.push(nx); cur = nx; }
      for (const sg of axis) if (Math.abs(sg.dir[1] - target[1]) > 0.14 && radiusOf(sg) < 0.9) this.wireTo(sg, [sg === b ? out[0] : sg.dir[0], target[1] * (sg === b ? 1 : 0.7), sg === b ? out[2] : sg.dir[2]], 0.6, sg === b ? 'Větev nadrátována dolů do patra' : 'Pokračování větve srovnáno do patra');
      // plocha patra: směr větve a vodorovná kolmice; větvičky se stáhnou do ní a rozloží do vějíře
      const side = nrm(cross([0, 1, 0], out));
      const n = nrm(cross(target, side));
      const set = this.subtree(b.id);
      for (const sh of this.s.shoots) {
        if (!set.has(sh.id) || sh.id === b.id || sh.dead || sh.elong || sh.wire || axis.includes(sh) || radiusOf(sh) > 0.45 || sh.len < 1.2) continue;
        const off = dot(sh.dir, n);
        let flat: Vec3 = [sh.dir[0] - n[0] * off, sh.dir[1] - n[1] * off, sh.dir[2] - n[2] * off];
        if (Math.hypot(...flat) < 0.35) { const sgn = dot(sh.dir, side) >= 0 ? 1 : -1; flat = [target[0] * 0.5 + side[0] * sgn, target[1] * 0.5, target[2] * 0.5 + side[2] * sgn]; } // trčí kolmo z patra
        if (dot(flat, target) < -0.2) flat = [flat[0] + target[0] * 0.6, flat[1] + target[1] * 0.6, flat[2] + target[2] * 0.6]; // nevracet ke kmeni
        if (Math.abs(off) > 0.16) this.wireTo(sh, flat, 0.6, 'Větvička srovnána do plochy patra');
      }
    }
  }

  /** Zimní řez: obrys pater a zkrácení loňských větviček na pupeny (dělení po dvou). */
  winterCut() {
    const fr = this.fr(), sp = speciesOf(this.s), yr = this.year;
    const trunkTop = this.trunk().pop();
    for (const b of this.primaries()) {
      const base = this.pos(fr, b, false);
      const rel = Math.min(1, base[1] / CFG.height);
      const reach = CFG.height * (CFG.reachLow + (CFG.reachTop - CFG.reachLow) * rel);
      const set = this.subtree(b.id);
      const cuts: { shoot: number; t: number }[] = [];
      const gone = new Set<number>();
      for (const sh of this.s.shoots) {
        if (!set.has(sh.id) || sh.dead || sh.elong || gone.has(sh.parent)) { if (gone.has(sh.parent)) gone.add(sh.id); continue; }
        const p0 = this.pos(fr, sh, false), p1 = this.pos(fr, sh);
        const d0 = Math.hypot(p0[0] - base[0], p0[2] - base[2]), d1 = Math.hypot(p1[0] - base[0], p1[2] - base[2]);
        // obrys patra: co přesahuje dosah, zkrátit
        if (d1 > reach && d0 < reach && sh.len > 1) { const t = Math.max(0.12, (reach - d0) / Math.max(0.1, d1 - d0)); if (t < 0.9) { cuts.push({ shoot: sh.id, t }); for (const k of this.s.shoots) if (k.parent === sh.id && k.attachT > t) gone.add(k.id); continue; } }
        if (d0 >= reach) { cuts.push({ shoot: sh.id, t: 0 }); gone.add(sh.id); continue; }
        // loňská koncová větvička: na 2–3 pupeny
        const terminal = !this.s.shoots.some((k) => k.parent === sh.id && !k.dead);
        if (terminal && sh.bornYear < yr && !sh.tipCut && sh.needleCount > CFG.keepTwig + 1.5 && sh.len > 2.2 * sp.internode) cuts.push({ shoot: sh.id, t: Math.min(0.9, Math.max(0.15, (CFG.keepTwig + 0.4) / sh.needleCount)) });
        // výhon rostoucí kolmo vzhůru nebo dolů z patra, který nejde srovnat: pryč
        else if (sh.id !== b.id && Math.abs(sh.dir[1]) > 0.8 && radiusOf(sh) > 0.45) { cuts.push({ shoot: sh.id, t: 0 }); gone.add(sh.id); }
      }
      if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Zimní řez patra (${cuts.length})` });
    }
    void trunkTop;
  }

  /** Letní zaštipování: letorosty na větvích na 2 pupeny, vrchol kmene krátce. */
  pinch(leaderKeep: number, twigKeep = 2.3) {
    const sp = speciesOf(this.s), yr = this.year;
    // rostoucí letorost se měří délkou, na kterou by dorostl
    const full = (q: Shoot) => (q.elong ? Math.max(q.len, q.targetLen) : q.len);
    const cuts = this.s.shoots.filter((q) => !q.dead && q.kind === 'shoot' && q.bornYear === yr && !q.tipCut && (q.order > 0 ? twigKeep > 0 && full(q) > (twigKeep + 0.9) * sp.internode : full(q) > leaderKeep * 1.2))
      .map((q) => ({ shoot: q.id, t: Math.min(0.9, Math.max(0.1, (q.order > 0 ? twigKeep * sp.internode : leaderKeep) / full(q))) }));
    if (cuts.length) this.act({ type: 'cutMany', cuts, label: `Zaštípnuty letorosty (${cuts.length})` });
  }

  diag(y: number) {
    if (!process.env.DIAG) return;
    const q = stats(this.s), pr = this.primaries();
    const tips = this.s.shoots.filter((x) => !x.dead && !this.s.shoots.some((k) => k.parent === x.id && !k.dead)).length;
    console.log(`  ${String(y + 1).padStart(2)}. rok: ${q.height.toFixed(0).padStart(3)} cm, kmen ${(q.baseDiameter * 10).toFixed(0).padStart(2)} mm, výhonů ${String(q.shoots).padStart(4)}, konců ${String(tips).padStart(4)}, pater ${pr.length}, jehlic ${q.needles}, kořeny ${(rootFill(this.s) * 100).toFixed(0)} %, ${this.s.pot}, prod ${this.s.production.toFixed(0)} cap ${(this.s.rootCap ?? 0).toFixed(0)} síla ${(this.s.vigor ?? 1).toFixed(2)} potCap ${this.s.potCap.toFixed(0)} roots ${this.s.roots.toFixed(0)}`);
  }

  run() {
    for (let y = 0; y < CFG.years; y++) {
      const inGround = y >= 1 && y < CFG.groundUntil, shaping = y >= CFG.groundUntil;
      // --- předjaří (pupeny ještě nenalévají): přesazení
      this.go(y, 48);
      if (this.s.stage === 'dead') { console.log('strom uhynul v roce', y); break; }
      if (y === 1) this.act({ type: 'repot', pot: 'ground', potId: 'ground', prune: 0, tiltZ: 12, label: 'Vysazeno do volné půdy, mírně šikmo' });
      if (y === CFG.groundUntil) this.act({ type: 'repot', pot: 'training', potId: 't10', prune: 0.3, label: 'Vyzvednuto z půdy do kontejneru' });
      else if (y === CFG.potYear) this.act({ type: 'repot', pot: 'bonsai', potId: CFG.pot, prune: 0.3, spread: 1, moss: 'full', label: 'Přesazeno do bonsajové misky' });
      else if (y >= CFG.potYear + 3 && (y - CFG.potYear) % 3 === 0 && rootFill(this.s) > 0.6) this.act({ type: 'repot', pot: this.s.pot, potId: this.s.potId, prune: 0.3, label: 'Přesazeno, kořeny zakráceny' });
      // --- zima / předjaří bez jehlic: řez a drát
      if (y >= 2) this.bendTrunk();
      if (shaping && this.s.shoots.some((x) => x.dead)) this.act({ type: 'cleanDead', label: 'Odstraněny suché větve' });
      if (y >= 4) { this.unwire(); this.topTrunk(); this.select(shaping); }
      if (shaping) { this.winterCut(); this.wirePads(); }
      // --- červen: zaštipování. V půdě jen vrchol (aby patra byla po kouscích nad sebou), větve rostou volně
      // a kmen díky nim sílí; od vyzvednutí i letorosty na větvích
      this.go(y, 168);
      if (y >= 2) this.pinch(stats(this.s).height >= CFG.height ? 2 : CFG.step, shaping ? 2.3 : 0);
      // --- srpen: druhé rašení zkrátit, sundat zarůstající dráty
      this.go(y, 230);
      if (shaping) this.pinch(2);
      this.unwire();
      this.diag(y);
    }
    this.go(CFG.years - 1, 330);
    this.unwire(true);
    this.go(CFG.years, 60); // předjaří: bez jehlic, je vidět stavba větví
    return this;
  }
}

const g = new Larch().run();
const s = g.s, q = stats(s);
const rec = { name: 'Modřín – volně vzpřímený', species: 'larch', seed: CFG.seed, rules: RULES_LATEST, day: s.day, height: q.height, actions: g.tl.actions };
const out = process.argv[2] || 'larch.json';
writeFileSync(out, JSON.stringify(rec));
writeFileSync(out.replace(/\.json$/, '.code.txt'), 'BONSAI-SBIRKA-1:' + gzipSync(Buffer.from(JSON.stringify({ app: 'bonsai-simulator', v: 1, trees: [rec] }))).toString('base64'));
console.log(`modřín: ${q.height.toFixed(0)} cm, kmen ${(q.baseDiameter * 10).toFixed(0)} mm, výhonů ${q.shoots}, zásahů ${g.tl.actions.length}, stav ${s.stage} → ${out}`);
