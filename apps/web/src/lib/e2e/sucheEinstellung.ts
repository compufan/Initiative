/**
 * „Suche in unverschlüsselten Inhalten auf dem Server“ (Einstellungen →
 * Verschlüsselung). Vorgabe: an. Aus: Der Suchbegriff verlässt das Gerät
 * gar nicht mehr im Klartext – gesucht wird nur noch blind über
 * verschlüsselte Chats und Sammlungen. Eine Einstellung dieses Geräts.
 */
const SCHLUESSEL = 'initiative.e2e.klarSuche';

export function klarSucheErlaubt(): boolean {
  try {
    return globalThis.localStorage?.getItem(SCHLUESSEL) !== 'aus';
  } catch {
    return true;
  }
}

export function klarSucheSetzen(an: boolean): void {
  try {
    if (an) globalThis.localStorage?.removeItem(SCHLUESSEL);
    else globalThis.localStorage?.setItem(SCHLUESSEL, 'aus');
  } catch {
    /* privates Fenster ohne Speicher: dann eben nur für diese Sitzung nicht */
  }
}
