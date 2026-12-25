/**
 * Die Zurück-Taste des Handys – und die Esc-Taste – schliessen den OBERSTEN
 * offenen Dialog.
 *
 * Auf einem Handy ist Zurück die Geste für „einen Schritt zurück“, und ein
 * offener Dialog IST ein Schritt. Ohne das ist die Taste eine Falle: Man tippt
 * auf Plus, will das Blatt wieder loswerden, drückt Zurück – und steht in der
 * Chatübersicht, während der halb ausgefüllte Termin weg ist.
 *
 * # Warum das zentral steht und nicht in jedem Dialog
 *
 * Der erste Versuch legte den Verlaufseintrag im Dialog selbst an und nahm ihn
 * beim Schliessen zurück. Das ging an zwei Stellen schief, und beide sind
 * lehrreich:
 *
 * 1. React führt im Entwicklungsmodus jeden Effekt absichtlich zweimal aus –
 *    auf, zu, wieder auf. Der zurückgenommene Eintrag traf als `popstate`
 *    nachträglich ein und schloss das gerade geöffnete Blatt sofort wieder.
 *
 * 2. Beim Wechsel von einem Blatt zum nächsten („Mehr hinzufügen“ → „Foto“)
 *    schliesst das erste und öffnet das zweite im selben Zug. Das erste nahm
 *    dabei den Eintrag des zweiten weg – und schloss damit das Blatt, das
 *    gerade erst aufgegangen war. Vier Browser-Tests haben das gefunden.
 *
 * Beide Fälle haben dieselbe Wurzel: Ein einzelner Dialog kann nicht wissen,
 * ob nach ihm noch einer offen ist. Also führt eine Stelle Buch.
 *
 * # Wie es funktioniert
 *
 * Es gibt **genau einen** Verlaufseintrag, solange irgendein Dialog offen ist –
 * nicht einen je Dialog. Der Abgleich zwischen „wie viele sind offen“ und „liegt
 * ein Eintrag“ geschieht aufgeschoben und zusammengefasst, sodass ein Wechsel
 * im selben Durchgang gar nicht erst auffällt.
 */

type Schliesser = () => void;

const stapel: Schliesser[] = [];
const beobachterListe = new Set<() => void>();
let eintragLiegt = false;
let abgleichGeplant = false;
/** Unser eigenes `back()` ist unterwegs; sein `popstate` kommt erst noch. */
let eigenesZurueck = false;

const KENNUNG = 'initiativeDialog';

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    // Selbst zurückgenommen: Das meint keinen Dialog. Geht in der Zwischenzeit
    // schon der nächste auf (Blatt zu, Foto geladen, Editor auf), schlösse
    // dieses nachträgliche Ereignis sonst genau den.
    if (eigenesZurueck) {
      eigenesZurueck = false;
      eintragLiegt = false;
      abgleichen();
      return;
    }
    // Unser Eintrag ist damit fort – ob wir ihn selbst zurückgenommen haben
    // oder der Anwender gedrückt hat, ist an dieser Stelle einerlei.
    eintragLiegt = false;
    const oben = stapel[stapel.length - 1];
    // Nur den obersten schliessen. Liegt darunter noch einer, legt der
    // Abgleich gleich einen frischen Eintrag nach.
    if (oben) oben();
  });

  /*
   * Esc gehört hierher, aus genau demselben Grund wie die Zurück-Taste.
   *
   * Jedes Blatt hatte seinen eigenen `keydown` am Fenster. Liegen zwei
   * übereinander – das Speicherblatt über dem fertigen GIF etwa –, hören
   * beide zu, und ein Esc schliesst BEIDE. Wer nur die Paketwahl abbrechen
   * wollte, verlor damit ein GIF, das je nach Güte Minuten gerechnet hat.
   *
   * Ein Dialog kann nicht wissen, ob über ihm noch einer liegt. Also führt
   * dieselbe Stelle Buch, die es für die Zurück-Taste ohnehin tut.
   */
  window.addEventListener('keydown', (ereignis) => {
    if (ereignis.key !== 'Escape' || ereignis.defaultPrevented) return;
    const oben = stapel[stapel.length - 1];
    if (!oben) return;
    oben();
    /*
     * Verbraucht – und das markieren.
     *
     * Ansichten, die sich hier nicht anmelden (der Dateibetrachter), fragen
     * `dialogeOffen()`, bevor sie selbst auf Esc schliessen. Das kam zu spät:
     * Bei einem echten Tastendruck rendert React zwischen zwei Hörern, das
     * gerade geschlossene Blatt hat sich bis dahin abgemeldet, und der
     * Betrachter sah einen leeren Stapel und schloss sich mit. An
     * `defaultPrevented` erkennt er jetzt, dass dieser Esc schon vergeben ist.
     */
    ereignis.preventDefault();
  });
}

/**
 * Einen offenen Dialog anmelden. Gibt die Abmeldung zurück.
 *
 * `schliesser` wird gerufen, wenn die Zurück-Taste diesen Dialog trifft.
 */
export function dialogAnmelden(schliesser: Schliesser): () => void {
  stapel.push(schliesser);
  abgleichen();
  return () => {
    const index = stapel.lastIndexOf(schliesser);
    if (index >= 0) stapel.splice(index, 1);
    abgleichen();
  };
}

function abgleichen(): void {
  if (abgleichGeplant || typeof window === 'undefined') return;
  abgleichGeplant = true;
  // Ein Wimpernschlag Aufschub. In dieser Zeit hat sich ein Wechsel von einem
  // Blatt zum nächsten – und Reacts doppelter Effektlauf – längst erledigt,
  // und es bleibt genau eine Änderung übrig statt eines Hin und Her.
  window.setTimeout(() => {
    abgleichGeplant = false;
    for (const beobachter of beobachterListe) beobachter();
    // Erst das eigene Zurück abwarten – es nähme sonst den neuen Eintrag mit.
    // Sein `popstate` stösst den Abgleich wieder an.
    if (eigenesZurueck) return;
    const gebraucht = stapel.length > 0;
    if (gebraucht && !eintragLiegt) {
      window.history.pushState({ [KENNUNG]: true }, '');
      eintragLiegt = true;
    } else if (!gebraucht && eintragLiegt) {
      eintragLiegt = false;
      // Nur zurück, wenn unser Eintrag noch obenauf liegt.
      //
      // Manche Dialoge schliessen sich UND navigieren im selben Zug – „Neuer
      // Chat“ etwa öffnet danach den Chat. Dann hat die App über unseren
      // Eintrag einen eigenen gelegt, und ein blindes `back()` würde nicht
      // unseren wegräumen, sondern die Navigation zurücknehmen: Der Chat ging
      // auf und sofort wieder zu. Genau das haben zehn Browser-Tests gemeldet.
      //
      // Bleibt unser Eintrag in so einem Fall unter der neuen Seite liegen,
      // ist das harmlos: Er zeigt auf dieselbe Adresse wie die Seite davor,
      // ein Zurück landet also dort, wo der Anwender es erwartet.
      const stand = window.history.state as Record<string, unknown> | null;
      if (stand?.[KENNUNG]) {
        eigenesZurueck = true;
        window.history.back();
        // Bliebe das Ereignis je aus, hinge sonst die Zurück-Taste.
        window.setTimeout(() => {
          if (!eigenesZurueck) return;
          eigenesZurueck = false;
          abgleichen();
        }, 1000);
      }
    }
  }, 0);
}

/**
 * Wie viele Dialoge gerade offen sind.
 *
 * Für die wenigen Ansichten, die sich NICHT über `dialogAnmelden` führen –
 * ein Vollbildbetrachter etwa, der keinen eigenen Verlaufseintrag anlegen
 * soll, aber trotzdem auf Esc hört. Der fragt hier nach, ob über ihm noch
 * etwas liegt, und hält still, wenn ja.
 */
export function dialogeOffen(): number {
  return stapel.length;
}

/**
 * Bescheid sagen, wenn sich die Zahl offener Dialoge geändert hat – nach dem
 * Abgleich, also einmal je Wechsel und nicht für jedes Auf-und-Zu dazwischen.
 *
 * Für die Blätter, die von allein aufgehen („Erste Schritte“, „Neu in dieser
 * Version“): Sie warten, bis nichts anderes mehr offen ist. Passt zu
 * `useSyncExternalStore(dialogeBeobachten, dialogeOffen)`.
 */
export function dialogeBeobachten(beobachter: () => void): () => void {
  beobachterListe.add(beobachter);
  return () => {
    beobachterListe.delete(beobachter);
  };
}

/** Nur für Tests: den Buchführungsstand zurücksetzen. */
export function dialogVerlaufZuruecksetzen(): void {
  stapel.length = 0;
  eintragLiegt = false;
  eigenesZurueck = false;
}
