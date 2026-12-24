import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App.js';
import {
  anmeldungMerken,
  nachNeuerFassungSehen,
  neueFassungMelden,
  steuererwechselBeachten,
} from './lib/aktualisieren.js';
import { useUi } from './state/ui.js';
import { sprachwahlAbgleichen } from './lib/spracheKonto.js';
import { appName } from './lib/instanz.js';
import { fehlerProtokollStarten } from './modules/hilfe/fehlerProtokoll.js';
// Ende-zu-Ende-Verschlüsselung in API und Echtzeit einhängen.
import './lib/e2e/einbinden.js';
import { tr } from './lib/sprache.js';

// Die letzten Browserfehler für „Fehler melden“ – so früh wie möglich.
fehlerProtokollStarten();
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

registerSW({
  immediate: true,
  onNeedRefresh() {
    void neueFassungMelden(useUi.getState().setSwUpdate);
  },
  onOfflineReady() {
    useUi
      .getState()
      .toast(tr('{appName} ist offline verfügbar', { appName: appName() }), 'success');
  },
  onRegisteredSW(_url, registration) {
    if (registration) {
      anmeldungMerken(registration);
      nachNeuerFassungSehen(registration);
    }
  },
});
