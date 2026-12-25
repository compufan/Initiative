import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import {
  anmeldungMerken,
  nachNeuerFassungSehen,
  neueFassungMelden,
  wurzelPflegen,
  steuererwechselBeachten,
} from './lib/aktualisieren.js';
import { useUi } from './state/ui.js';
import { sprachwahlAbgleichen } from './lib/spracheKonto.js';
import { appName } from './lib/instanz.js';
// Ende-zu-Ende-Verschlüsselung in API und Echtzeit einhängen.
import './lib/e2e/einbinden.js';
import { tr } from './lib/sprache.js';

sprachwahlAbgleichen();

const container = document.getElementById('root');
if (!container) throw new Error('#root missing');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The service worker never reloads the app behind the user's back – the update
// banner asks first (a chat you are typing in should not vanish).
steuererwechselBeachten(
  (anwenden) => useUi.getState().setSwUpdate(anwenden),
  () => useUi.getState().swUpdateReady !== null,
);

/** Was der Service Worker meldet – angemeldet wird er schon in `main.tsx`. */
export function neueFassungLiegtBereit(): void {
  void neueFassungMelden(useUi.getState().setSwUpdate);
}

export function offlineBereit(): void {
  useUi.getState().toast(tr('{appName} ist offline verfügbar', { appName: appName() }), 'success');
}

export function arbeiterAngemeldet(registration: ServiceWorkerRegistration): void {
  anmeldungMerken(registration);
  nachNeuerFassungSehen(registration);
  void wurzelPflegen();
}
