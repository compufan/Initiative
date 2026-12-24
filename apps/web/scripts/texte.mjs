/**
 * Hält Code und Sprachdateien zusammen (siehe docs/EXTENDING.md, „Texte und Sprachen“).
 *
 *   node scripts/texte.mjs               prüfen (läuft auch in `pnpm test`)
 *   node scripts/texte.mjs --schreiben   de.json neu erzeugen, Unbenutztes aus en.json entfernen
 *   node scripts/texte.mjs --ausnahmen   den jetzigen Bestand nicht übersetzter Texte annehmen
 *
 * Fehler: Schlüssel ohne englischen Eintrag, unbenutzte Einträge, abweichende
 * Platzhalter, veraltete de.json, deutscher Text ausserhalb von `tr()`.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const wurzel = fileURLToPath(new URL('../../..', import.meta.url));
const ts = createRequire(join(wurzel, 'package.json'))('typescript');
const ORDNER = ['apps/web/src', 'packages/shared/src'];
const SPRACHE = join(wurzel, 'apps/web/src/sprache');
/** Fernsehblatt, Arbeiter und Sitzungsprotokoll bleiben bewusst deutsch. */
const AUSSEN =
  /\.test\.|\.d\.ts$|\/tv\/|\.worker\.ts$|\/testdaten\/|modules\/sitzung\/protokoll\.ts$|tonGpu\.ts$/;
const WORT =
  /\b(der|die|das|den|dem|ein|eine|einen|ist|sind|wird|werden|wurde|hat|haben|nicht|kein|keine|und|oder|mit|ohne|von|zum|zur|auf|aus|bei|bis|nach|noch|nur|auch|du|dein|deine|dich|dir|ich|mein|wir|kann|bitte|alle|mehr|neue|heute|gestern|morgen|hier|jetzt|gerade|Uhr|diese[rsnm]?|sich|wenn|dass)\b/;
const SICHTBAR =
  /^(title|placeholder|alt|aria-label|aria-description|aria-valuetext|aria-roledescription|label|hint|hinweis|titel|untertitel|beschreibung|frage)$/;

function dateien(ordner) {
  return readdirSync(join(wurzel, ordner), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? dateien(`${ordner}/${e.name}`) : [`${ordner}/${e.name}`],
  );
}

export function platzhalter(text) {
  return (text.match(/\{\w+\}|<\/?\w+>/g) ?? []).sort().join(' ');
}

/** Klassenlisten (`btn ist-aktiv`) und Shader sind kein Text. */
const CODE = /^[a-z\d{}\s-]*[a-z}]-[a-z\d{}\s-]*$|^#version/;
const deutsch = (t) =>
  !CODE.test(t) &&
  /\p{L}{2}/u.test(t) &&
  (/[äöüßÄÖÜ„]/.test(t) ? /[\sA-ZÄÖÜ]/.test(t) : /\s/.test(t) && WORT.test(t));

/** Schlüssel und fest verdrahtete Texte einer Datei. */
export function lesen(name, inhalt) {
  const quelle = ts.createSourceFile(
    name,
    inhalt,
    ts.ScriptTarget.Latest,
    true,
    name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const schluessel = new Set();
  const fest = new Set();
  const istRuf = (n) =>
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    /^(tr|trx|vorlage|merke)$/.test(n.expression.text);
  const sammeln = (n) => {
    if (ts.isStringLiteralLike(n)) schluessel.add(n.text);
    else if (ts.isConditionalExpression(n)) (sammeln(n.whenTrue), sammeln(n.whenFalse));
    else if (ts.isParenthesizedExpression(n)) sammeln(n.expression);
  };
  const gehen = (n) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n)) return;
    if (istRuf(n)) {
      if (n.arguments[0]) sammeln(n.arguments[0]);
      n.arguments.slice(1).forEach(gehen);
      return;
    }
    // Protokollzeilen der Konsole liest nur, wer entwickelt.
    if (ts.isCallExpression(n) && n.expression.getText(quelle).startsWith('console.')) return;
    if (ts.isJsxText(n)) {
      const t = n.text.replace(/\s+/g, ' ').trim();
      if (/\p{L}{2}/u.test(t)) fest.add(t);
    } else if (ts.isStringLiteralLike(n)) {
      const attr = ts.isJsxAttribute(n.parent) && SICHTBAR.test(n.parent.name.getText(quelle));
      if (attr ? /\p{L}{2}/u.test(n.text) : deutsch(n.text)) fest.add(n.text);
    } else if (ts.isTemplateExpression(n)) {
      const t = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join('{}');
      if (deutsch(t)) fest.add(t);
    }
    ts.forEachChild(n, gehen);
  };
  gehen(quelle);
  return { schluessel, fest };
}

/** Texte, die als Daten vorliegen und erst beim Anzeigen durch `tr()` gehen. */
function ausDaten() {
  const vorlagen = JSON.parse(
    readFileSync(join(wurzel, 'packages/shared/src/bots/vorlagen.json'), 'utf8'),
  );
  return vorlagen.flatMap((v) => [v.titel, v.beschreibung]);
}

export function pruefen() {
  const json = (datei) => JSON.parse(readFileSync(join(SPRACHE, datei), 'utf8'));
  const alle = new Set(ausDaten());
  const fest = {};
  for (const name of ORDNER.flatMap(dateien)) {
    if (!/\.tsx?$/.test(name) || AUSSEN.test(name)) continue;
    const r = lesen(name, readFileSync(join(wurzel, name), 'utf8'));
    r.schluessel.forEach((s) => alle.add(s));
    if (r.fest.size) fest[relative('apps/web/src', name)] = [...r.fest].sort();
  }
  const de = Object.fromEntries([...alle].sort().map((k) => [k, k.replace(/##\w+$/, '')]));
  return {
    de,
    alteDe: json('de.json'),
    en: json('en.json'),
    fest,
    ausnahmen: json('ausnahmen.json'),
  };
}

/** Alle Beanstandungen als Zeilen; leer heisst: in Ordnung. */
export function beanstandungen({ de, alteDe, en, fest, ausnahmen }) {
  const aus = [];
  for (const k of Object.keys(de)) {
    if (!(k in en)) aus.push(`en.json fehlt: ${k}`);
    else if (platzhalter(k) !== platzhalter(en[k]))
      aus.push(`Platzhalter verschieden: ${k} → ${en[k]}`);
  }
  for (const k of Object.keys(en)) if (!(k in de)) aus.push(`en.json unbenutzt: ${k}`);
  if (JSON.stringify(alteDe) !== JSON.stringify(de))
    aus.push('de.json ist veraltet – node scripts/texte.mjs --schreiben');
  for (const [datei, texte] of Object.entries(fest))
    for (const t of texte)
      if (!ausnahmen[datei]?.includes(t)) aus.push(`Text ohne tr(): ${datei}: ${t}`);
  return aus;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const schreiben = (datei, wert) =>
    writeFileSync(join(SPRACHE, datei), `${JSON.stringify(wert, null, 2)}\n`);
  let stand = pruefen();
  if (process.argv.includes('--schreiben')) {
    schreiben('de.json', stand.de);
    const behalten = Object.keys(stand.de).filter((k) => k in stand.en);
    schreiben('en.json', Object.fromEntries(behalten.map((k) => [k, stand.en[k]])));
    stand = pruefen();
  }
  if (process.argv.includes('--ausnahmen')) {
    schreiben('ausnahmen.json', stand.fest);
    stand = pruefen();
  }
  const zeilen = beanstandungen(stand);
  zeilen.forEach((z) => console.error(z));
  console.log(`${Object.keys(stand.de).length} Texte, ${zeilen.length} Beanstandungen`);
  if (zeilen.length) process.exitCode = 1;
}
