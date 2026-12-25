import { sprache, tr } from './sprache.js';

/**
 * Texte, die der Server fertig auf Deutsch in eine Nachricht schreibt, in der
 * Sprache der Oberfläche: Systemzeilen („Anruf, 3:12“, „langsamer Modus aus“)
 * und die Rückfalltexte von Karten („☑️ Aufgabe: …“). Gespeichert bleibt der
 * deutsche Text; übersetzt wird nur, was hier steht, alles andere bleibt, wie
 * es ist – es könnte von einem Menschen kommen.
 *
 * Nur auf Systemzeilen und Karten anwenden, nie auf geschriebene Nachrichten.
 */
export function serverText(text: string): string {
  if (sprache() === 'de') return text;
  const karte =
    /^(☑️ Aufgabe|📋 Sitzung): (.*)$/su.exec(text) ??
    /^(🔁 .*) – (Heute|Diese Woche|Diesen Monat|Diesmal): (.*)$/su.exec(text);
  if (karte) {
    const [, eins = '', zwei = '', drei] = karte;
    if (drei !== undefined) return `${eins} – ${wort(zwei)}: ${drei}`;
    return eins.startsWith('☑️')
      ? tr('☑️ Aufgabe: {titel}', { titel: zwei })
      : tr('📋 Sitzung: {titel}', { titel: zwei });
  }
  return text.split(', ').map(wort).join(', ');
}

function wort(teil: string): string {
  const woerter: Record<string, string> = {
    Anruf: tr('Anruf'),
    Videoanruf: tr('Videoanruf'),
    Gruppenanruf: tr('Gruppenanruf'),
    'Gruppen-Videoanruf': tr('Gruppen-Videoanruf'),
    'Verpasster Anruf': tr('Verpasster Anruf'),
    'Verpasster Videoanruf': tr('Verpasster Videoanruf'),
    'Gruppenanruf – niemand ist beigetreten': tr('Gruppenanruf – niemand ist beigetreten'),
    'Gruppen-Videoanruf – niemand ist beigetreten': tr(
      'Gruppen-Videoanruf – niemand ist beigetreten',
    ),
    Konferenz: tr('Konferenz'),
    'Video-Konferenz': tr('Video-Konferenz'),
    'Konferenz – niemand ist beigetreten': tr('Konferenz – niemand ist beigetreten'),
    'Video-Konferenz – niemand ist beigetreten': tr('Video-Konferenz – niemand ist beigetreten'),
    '24 Stunden': tr('24 Stunden'),
    'nur Admins dürfen schreiben': tr('nur Admins dürfen schreiben'),
    'alle dürfen schreiben': tr('alle dürfen schreiben'),
    'nur Admins dürfen die Gruppeninfo ändern': tr('nur Admins dürfen die Gruppeninfo ändern'),
    'alle dürfen die Gruppeninfo ändern': tr('alle dürfen die Gruppeninfo ändern'),
    'langsamer Modus aus': tr('langsamer Modus aus'),
    Heute: tr('Heute'),
    'Diese Woche': tr('Diese Woche'),
    'Diesen Monat': tr('Diesen Monat'),
    Diesmal: tr('Diesmal'),
  };
  const fest = woerter[teil];
  if (fest !== undefined) return fest;
  let m = /^(\d+) Tage$/.exec(teil);
  if (m) return tr('{n} Tage', { n: m[1] });
  m = /^langsamer Modus: (.+)$/.exec(teil);
  if (m) return tr('langsamer Modus: {dauer}', { dauer: m[1] });
  m = /^(.+) · (\d+) Teilnehmer$/.exec(teil);
  if (m) return tr('{dauer} · {n} Teilnehmer', { dauer: m[1], n: m[2] });
  return teil;
}
