// Sestavení: src/main.ts -> dist/app.js, src/page.html -> dist/index.html (+ dist/artifact.html bez obálky).
// `node scripts/build.mjs --serve` spustí vývojový server s průběžným překladem.
import { build, context } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const serve = process.argv.includes('--serve');
// online funkce (Supabase): adresa projektu a veřejný klíč z online.config.json, přepíší je proměnné prostředí
// SUPABASE_URL / SUPABASE_ANON_KEY; BONSAI_OFFLINE=1 sestaví hru bez online části (verze pro claude.ai)
const cfg = existsSync('online.config.json') ? JSON.parse(readFileSync('online.config.json', 'utf8')) : {};
const offline = process.env.BONSAI_OFFLINE === '1';
const sbUrl = offline ? '' : process.env.SUPABASE_URL || cfg.url || '';
const sbKey = offline ? '' : process.env.SUPABASE_ANON_KEY || cfg.anonKey || '';
const opts = {
  entryPoints: ['src/main.ts'], bundle: true, format: 'iife', minify: !serve, sourcemap: serve, target: 'es2020', outfile: 'dist/app.js', logLevel: 'info',
  define: { __SUPABASE_URL__: JSON.stringify(sbUrl), __SUPABASE_ANON_KEY__: JSON.stringify(sbKey) },
};
console.log(sbUrl ? `online: ${sbUrl}` : 'online: vypnuto (stromy jen v prohlížeči)');
mkdirSync('dist', { recursive: true });
cpSync('assets/tex', 'dist/tex', { recursive: true, filter: (f) => !f.endsWith('.md') });
cpSync('assets/icon', 'dist', { recursive: true }); // ikona webu (favicon) do kořene
const page = readFileSync('src/page.html', 'utf8');
writeFileSync('dist/artifact.html', page);
// web: čeština v kořeni, angličtina a němčina na vlastních adresách (/en/, /de/) – vyhledávač tak vidí každý jazyk zvlášť
const SITE = 'https://bonsaier.com';
const META = {
  cs: { title: 'Bonsai Simulator – vypěstujte si bonsaj od semínka', desc: 'Bonsai Simulator – vypěstujte si bonsaj od semínka: stříhání, drátování, přesazování a roky růstu ve 3D přímo v prohlížeči. Zdarma, česky, anglicky a německy.' },
  en: { title: 'Bonsai Simulator – grow a bonsai from seed', desc: 'Bonsai Simulator – a free browser game: grow a bonsai tree from seed. Prune, wire, repot and watch decades of realistic growth in 3D. No install needed.' },
  de: { title: 'Bonsai Simulator – einen Bonsai aus Samen ziehen', desc: 'Bonsai Simulator – kostenloses Browserspiel: Ziehen Sie einen Bonsai aus einem Samen. Schneiden, drahten, umtopfen und Jahrzehnte realistischen Wachstums in 3D erleben.' },
};
const urlOf = (l) => `${SITE}/${l === 'cs' ? '' : l + '/'}`;
const esc = (t) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** statický text stránky rovnou v daném jazyce (hra ho jinak překládá až po spuštění) */
function translated(html, lang) {
  if (lang === 'cs') return html;
  const dict = JSON.parse(readFileSync(`src/i18n/${lang}.json`, 'utf8'));
  const a = html.lastIndexOf('</style>'), b = html.indexOf('<script', a);
  const body = html.slice(a, b).replace(/>([^<>]+)</g, (m, t) => { const k = t.trim().replace(/\s+/g, ' '); return k && dict[k] ? `>${t.replace(t.trim(), esc(dict[k]))}<` : m; });
  return html.slice(0, a) + body + html.slice(b);
}
function sitePage(lang) {
  const m = META[lang];
  const alt = ['cs', 'en', 'de'].map((l) => `<link rel="alternate" hreflang="${l}" href="${urlOf(l)}">`).join('\n') + `\n<link rel="alternate" hreflang="x-default" href="${urlOf('en')}">`;
  const head = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${lang === 'cs' ? '' : '<base href="/">\n'}<meta name="bonsai-lang-paths" content="1">
<meta name="description" content="${esc(m.desc)}">
<link rel="canonical" href="${urlOf(lang)}">
${alt}
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" type="image/png" sizes="96x96" href="/favicon-96.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Bonsai Simulator">
<meta property="og:url" content="${urlOf(lang)}">
<meta property="og:title" content="${esc(m.title)}">
<meta property="og:description" content="${esc(m.desc)}">
<meta property="og:image" content="${SITE}/share.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#2f4933">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'VideoGame', name: 'Bonsai Simulator', url: urlOf(lang), description: m.desc, inLanguage: lang, genre: 'Simulation', gamePlatform: 'Web browser', applicationCategory: 'Game', operatingSystem: 'Any', image: `${SITE}/share.jpg`, offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' } })}</script>
<style>body{margin:0}[hidden]{display:none!important}</style>`;
  const html = translated(page, lang).replace('<title>Bonsai Simulator</title>', `<title>${esc(m.title)}</title>`);
  return `<!doctype html>\n<html lang="${lang}">\n<head>\n${head}\n</head>\n<body>\n${html}</body>\n</html>\n`;
}
writeFileSync('dist/index.html', sitePage('cs'));
for (const l of ['en', 'de']) { mkdirSync(`dist/${l}`, { recursive: true }); writeFileSync(`dist/${l}/index.html`, sitePage(l)); }
writeFileSync('dist/robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
writeFileSync('dist/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${['cs', 'en', 'de'].map((l) => `<url><loc>${urlOf(l)}</loc>${['cs', 'en', 'de'].map((k) => `<xhtml:link rel="alternate" hreflang="${k}" href="${urlOf(k)}"/>`).join('')}</url>`).join('\n')}\n</urlset>\n`);
if (serve) {
  const ctx = await context(opts);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: 'dist', port: 5173 });
  console.log(`http://localhost:${port}`);
} else await build(opts);
