// Přehled návštěvnosti pro správce: dlaždice s čísly, graf po dnech a rozpad podle jazyka, zařízení, zdroje a druhu.
import { czError, type Backend, type SiteStats, type StatCount, type StatDay } from './online';
import { _t, _tf, LOCALE } from './i18n';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, String(attrs[k])); return e; };
const num = (n: number) => n.toLocaleString(LOCALE);
const dayLabel = (day: string, long = false) => new Date(day + 'T12:00:00').toLocaleDateString(LOCALE, long ? { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' } : { day: 'numeric', month: 'numeric' });

/** „hezký“ horní okraj osy a krok mřížky */
function axisTop(max: number): { top: number; step: number } {
  const raw = Math.max(max, 4) / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  const step = Math.max(1, (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p);
  return { top: Math.ceil(max / step) * step || step, step };
}

function chart(daily: StatDay[]): HTMLElement {
  const box = el('div', 'stChart');
  // na úzkém displeji menší kresba (stejně velké písmo os), ať se graf nezmenší k nečitelnosti
  const narrow = window.innerWidth < 640;
  const W = narrow ? 360 : 680, H = narrow ? 210 : 230, L = 38, R = 8, T = 10, B = 24, pw = W - L - R, ph = H - T - B;
  const { top, step } = axisTop(Math.max(...daily.map((d) => Math.max(d.visits, d.visitors))));
  const n = daily.length, bw = pw / n, x = (i: number) => L + (i + 0.5) * bw, y = (v: number) => T + ph * (1 - v / top);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': _t("Návštěvy a návštěvníci po dnech") });
  for (let v = 0; v <= top + 1e-9; v += step) {
    s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }));
    const t = svg('text', { x: L - 6, y: y(v) + 3.5, 'text-anchor': 'end', class: 'tick' }); t.textContent = num(v); s.appendChild(t);
  }
  const every = Math.ceil(n / (narrow ? 5 : 8));
  daily.forEach((d, i) => {
    // sloupec = návštěvníci (zaoblený nahoře, ukotvený na ose)
    const w = Math.max(1, Math.min(bw - 2, 22)), h = ph * (d.visitors / top), r = Math.min(4, w / 2, h);
    if (h > 0) {
      const x0 = x(i) - w / 2, y0 = y(d.visitors), y1 = T + ph;
      s.appendChild(svg('path', { d: `M${x0},${y1}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + w - r}Q${x0 + w},${y0} ${x0 + w},${y0 + r}V${y1}Z`, class: 'bar' }));
    }
    if ((n - 1 - i) % every === 0) { const t = svg('text', i === n - 1 ? { x: W - R, y: H - 7, 'text-anchor': 'end', class: 'tick' } : { x: x(i), y: H - 7, 'text-anchor': 'middle', class: 'tick' }); t.textContent = dayLabel(d.day); s.appendChild(t); }
  });
  s.appendChild(svg('polyline', { points: daily.map((d, i) => `${x(i).toFixed(1)},${y(d.visits).toFixed(1)}`).join(' '), class: 'line' }));
  const cross = svg('line', { y1: T, y2: T + ph, class: 'cross', visibility: 'hidden' });
  const dot = svg('circle', { r: 4, class: 'dot', visibility: 'hidden' });
  s.append(cross, dot);
  const tip = el('div', 'stTip'); tip.hidden = true;
  const show = (i: number) => {
    const d = daily[i];
    cross.setAttribute('x1', String(x(i))); cross.setAttribute('x2', String(x(i))); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', String(x(i))); dot.setAttribute('cy', String(y(d.visits))); dot.setAttribute('visibility', 'visible');
    tip.innerHTML = '';
    tip.appendChild(el('b', '', dayLabel(d.day, true)));
    const row = (cls: string, k: string, v: number) => { const r = el('span', 'r'); if (cls) r.appendChild(el('i', cls)); r.append(el('span', '', k), el('b', '', num(v))); tip.appendChild(r); };
    row('kLine', _t("Návštěvy"), d.visits); row('kBar', _t("Návštěvníci"), d.visitors);
    row('', _t("Vstupy do hry"), d.plays); row('', _t("Zasazená semínka"), d.plants); row('', _t("Nové účty"), d.accounts);
    tip.hidden = false;
    const f = (x(i) - L) / pw;
    tip.style.left = `${(x(i) / W) * 100}%`;
    tip.style.transform = `translateX(${f > 0.6 ? 'calc(-100% - 10px)' : '10px'})`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); };
  const at = (e: PointerEvent) => { const r = s.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; show(Math.max(0, Math.min(n - 1, Math.floor((px - L) / bw)))); };
  s.addEventListener('pointermove', at); s.addEventListener('pointerdown', at); s.addEventListener('pointerleave', hide);
  const legend = el('div', 'stLegend');
  for (const [cls, name] of [['kBar', _t("Návštěvníci")], ['kLine', _t("Návštěvy")]] as const) { const it = el('span'); it.append(el('i', cls), document.createTextNode(name)); legend.appendChild(it); }
  box.append(legend, s, tip);
  return box;
}

function table(daily: StatDay[]): HTMLElement {
  const det = el('details', 'stTable');
  det.appendChild(el('summary', '', _t("Tabulka po dnech")));
  const wrap = el('div', 'stScroll'), t = el('table');
  const head = el('tr');
  for (const h of [_t("Den"), _t("Návštěvy"), _t("Návštěvníci"), _t("Vstupy do hry"), _t("Zasazená semínka"), _t("Nové účty")]) head.appendChild(el('th', '', h));
  t.appendChild(head);
  for (const d of [...daily].reverse()) {
    const r = el('tr');
    r.appendChild(el('td', '', dayLabel(d.day, true)));
    for (const v of [d.visits, d.visitors, d.plays, d.plants, d.accounts]) r.appendChild(el('td', '', num(v)));
    t.appendChild(r);
  }
  wrap.appendChild(t); det.appendChild(wrap);
  return det;
}

function breakdown(title: string, rows: StatCount[], name: (k: string) => string): HTMLElement {
  const box = el('div', 'stList');
  box.appendChild(el('h2', '', title));
  const tot = rows.reduce((a, r) => a + r.n, 0), max = Math.max(1, ...rows.map((r) => r.n));
  if (!tot) { box.appendChild(el('p', 'hint', _t("Zatím žádná data."))); return box; }
  for (const r of rows) {
    if (!r.n) continue;
    const row = el('div', 'stRow');
    row.title = `${name(r.k)}: ${num(r.n)} (${Math.round((r.n / tot) * 100)} %)`;
    const bar = el('i'); bar.style.width = `${(r.n / max) * 100}%`;
    const track = el('span', 'trk'); track.appendChild(bar);
    row.append(el('span', 'k', name(r.k)), track, el('b', '', num(r.n)));
    box.appendChild(row);
  }
  return box;
}

export function setupStats(getBackend: () => Backend | null, speciesName: (id: string) => string) {
  const dlg = el('div', 'modal'); dlg.id = 'statsDlg'; dlg.hidden = true;
  dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'statsTitle');
  const box = el('div', 'panel'); box.id = 'statsBox';
  dlg.appendChild(box);
  document.body.appendChild(dlg);
  let days = 30;
  const close = () => { dlg.hidden = true; };
  dlg.addEventListener('pointerdown', (e) => { if (e.target === dlg) close(); });
  window.addEventListener('keydown', (e) => { if (!dlg.hidden && e.key === 'Escape') { close(); e.preventDefault(); e.stopImmediatePropagation(); } }, true);

  const LANG_NAME: Record<string, string> = { cs: _t("čeština"), en: _t("angličtina"), de: _t("němčina"), es: _t("španělština"), fr: _t("francouzština"), pl: _t("polština") };
  const DEV_NAME: Record<string, string> = { desktop: _t("počítač"), mobile: _t("mobil"), tablet: _t("tablet") };

  function render(st: SiteStats | null, err = '') {
    box.innerHTML = '';
    const head = el('div', 'stHead');
    const h = el('h1', '', _t("Statistiky")); h.id = 'statsTitle';
    const seg = el('div', 'stSeg');
    for (const d of [30, 90, 365]) {
      const b = el('button', d === days ? 'on' : '', d === 365 ? _t("rok") : _tf("{0} dní", d));
      b.setAttribute('aria-pressed', String(d === days));
      b.onclick = () => { days = d; void load(); };
      seg.appendChild(b);
    }
    const x = el('button', '', _t("Zavřít")); x.onclick = close;
    head.append(h, seg, x);
    box.appendChild(head);
    if (getBackend()?.kind === 'demo') box.appendChild(el('p', 'hint', _t("Ukázka: čísla jsou vymyšlená, skutečná návštěvnost se počítá jen na webu.")));
    if (err) { box.appendChild(el('p', 'hint bad', err)); return; }
    if (!st) { box.appendChild(el('p', 'hint', _t("Načítám…"))); return; }
    const period = st.days === 365 ? _t("za rok") : _tf("za {0} dní", st.days);
    const tiles = el('div', 'stTiles');
    const tile = (k: string, v: number, sub = '') => { const t = el('div', 'stTile'); t.append(el('span', 'k', k), el('b', '', num(v))); if (sub) t.appendChild(el('span', 's', sub)); tiles.appendChild(t); };
    tile(_t("Návštěvy dnes"), st.totals.visitsToday, _tf("návštěvníků: {0}", num(st.totals.visitorsToday)));
    tile(_t("Návštěvy za 7 dní"), st.totals.visits7);
    tile(_tf("Návštěvy {0}", period), st.totals.visitsPeriod, _tf("návštěvníků: {0}", num(st.visitorDays)));
    tile(_t("Návštěvy celkem"), st.totals.visitsAll, st.totals.firstDay ? _tf("od {0}", dayLabel(st.totals.firstDay, true).replace(/^\S+\s/, '')) : '');
    tile(_tf("Zasazená semínka {0}", period), st.totals.plantsPeriod, _tf("vstupů do hry: {0}", num(st.totals.playsPeriod)));
    tile(_t("Účty"), st.game.accounts, _tf("nových {0}: {1}", period, num(st.game.accountsPeriod)));
    tile(_t("Stromy v účtech"), st.game.trees, _tf("hráčů se stromem: {0}", num(st.game.owners)));
    tile(_t("Na výstavě"), st.game.exhibited, _tf("hodnocení: {0}", num(st.game.ratings)));
    box.appendChild(tiles);
    box.appendChild(chart(st.daily));
    box.appendChild(table(st.daily));
    const lists = el('div', 'stLists');
    lists.append(
      breakdown(_t("Odkud přišli"), st.refs, (k) => k || _t("přímo / neznámo")),
      breakdown(_t("Zasazené druhy"), st.species, (k) => (k === '?' ? '?' : speciesName(k))),
      breakdown(_t("Jazyk"), st.langs, (k) => LANG_NAME[k] ?? k),
      breakdown(_t("Zařízení"), st.devices, (k) => DEV_NAME[k] ?? k),
    );
    box.appendChild(lists);
    box.appendChild(el('p', 'hint', _t("Návštěva = jedno načtení stránky. Návštěvník = jedno zařízení v jednom dni (kdo přijde ve třech dnech, počítá se třikrát). Roboti, vývoj na vlastním počítači a prohlížeče se zapnutým „Nesledovat“ se nepočítají. Neukládají se IP adresy ani cookies.")));
  }
  async function load() {
    const b = getBackend();
    if (!b) return;
    render(null);
    try { const st = await b.siteStats(days); if (!dlg.hidden) render(st); }
    catch (e) { render(null, czError(e)); }
  }
  return { open() { dlg.hidden = false; void load(); }, close };
}
