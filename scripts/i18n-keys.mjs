// Seznam textů k překladu → src/i18n/keys.json. Spouští se po každé změně textů (npm run i18n), test (npm test)
// pak kontroluje, že je každý text přeložený ve všech slovnících a že sedí zástupné symboly {0}, {1}…
// Zdroje: volání _t("…") a _tf("…", …) v src/**/*.ts, statický text a atributy title / aria-label / placeholder
// v src/page.html a texty vzorové sbírky (src/samples.json).
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const keys = new Set();
const norm = (s) => s.trim().replace(/\s+/g, ' ');
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
for (const f of walk('src').filter((p) => p.endsWith('.ts'))) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/\b_tf?\(("(?:[^"\\\n]|\\.)*")/g)) keys.add(JSON.parse(m[1]));
}
{
  const html = readFileSync('src/page.html', 'utf8').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '');
  const letters = /[A-Za-zÁ-žÀ-ÿ]{2}/;
  for (const m of html.matchAll(/>([^<>]+)</g)) { const v = norm(m[1].replace(/&nbsp;/g, ' ')); if (letters.test(v)) keys.add(v); }
  for (const m of html.matchAll(/\b(?:title|aria-label|placeholder)="([^"]+)"/g)) { const v = norm(m[1]); if (letters.test(v)) keys.add(v); }
}
for (const s of JSON.parse(readFileSync('src/samples.json', 'utf8'))) for (const k of ['name', 'style', 'about']) if (s[k]) keys.add(s[k]);
const list = [...keys].sort((a, b) => a.localeCompare(b, 'cs'));
const text = JSON.stringify(list, null, 1) + '\n';
if (process.argv.includes('--check')) {
  // test: seznam musí odpovídat kódu (jinak chybí spustit npm run i18n a doplnit překlady)
  const cur = readFileSync('src/i18n/keys.json', 'utf8');
  if (cur !== text) { const old = new Set(JSON.parse(cur)); console.log('nové texty:', list.filter((k) => !old.has(k)).slice(0, 10)); process.exit(1); }
} else {
  writeFileSync('src/i18n/keys.json', text);
  console.log(`${list.length} textů → src/i18n/keys.json`);
}
