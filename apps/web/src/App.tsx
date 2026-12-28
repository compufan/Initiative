import { useEffect, useState } from 'react';
import {
  BrowserRouter,
  NavLink,
  Navigate,
  useLocation,
  useNavigate,
  useRoutes,
} from 'react-router-dom';
import { ToastHost } from './components/Feedback.js';
import { ProfilHost } from './modules/messenger/ProfilSheet.js';
import { Tipp } from './components/Tipp.js';
import { AuthScreen } from './screens/AuthScreen.js';
import { EmailLinkScreen, emailLinkErkennen, type EmailLink } from './screens/EmailLinkScreen.js';
import { EmailHinweis } from './modules/profile/EmailHinweis.js';
import { ZweiterFaktorHinweis } from './modules/profile/ZweiterFaktorHinweis.js';
import { HilfeHost } from './modules/hilfe/HilfeHost.js';
import { SplashScreen } from './screens/SplashScreen.js';
import { UpdateBanner } from './screens/UpdateBanner.js';
import { BesuchLeiste } from './screens/BesuchLeiste.js';
import { geseheneSchliessen } from './lib/pushNachfrage.js';
import { initModules, moduleNavItems, moduleRoutes } from './modules/registry.js';
import { appModules } from './modules/registry.js';
import { connectChatRealtime, useChat } from './state/chat.js';
import { connectVerlaufRealtime } from './state/verlauf.js';
import { useSession } from './state/session.js';
import { sitzungsZustandLeeren } from './state/abmelden.js';
import { useNavVisibility } from './state/ui.js';
import { anhaengeEntzogen } from './state/medienEntzug.js';
import {
  aktiveInstanz,
  appBasis,
  ERSTE_INSTANZ,
  mitInstanz,
  ohneInstanzPfad,
  slugAusAdresse,
  wechseln,
} from './lib/instanz.js';
import { useInstanz, instanzLaden } from './modules/instanzen/stand.js';
import { OfflineBanner } from './components/OfflineBanner.js';
import { vorratKonto } from './lib/lesevorrat.js';
import { hinweisSetzen, warteschlangeVerdrahten } from './lib/warteschlange.js';
import { realtime } from './lib/realtime.js';
import { toast } from './state/ui.js';
import { Seitensuche } from './components/Seitensuche.js';
import { tr } from './lib/sprache.js';

function BottomNav() {
  const items = moduleNavItems();
  const hidden = useNavVisibility((state) => state.hidden > 0);
  if (hidden || items.length === 0) return null;
  return (
    <nav className="app-nav" aria-label={tr('Hauptnavigation')}>
      {items.map((item) => (
        <NavItemLink
          key={item.path}
          path={item.path}
          label={item.label}
          icon={item.icon}
          useBadge={item.useBadge}
          useSichtbar={item.useSichtbar}
        />
      ))}
    </nav>
  );
}

function NavItemLink({
  path,
  label,
  icon,
  useBadge,
  useSichtbar,
}: {
  path: string;
  label: string;
  icon: string;
  useBadge?: () => number;
  useSichtbar?: () => boolean;
}) {
  const badge = useBadge?.() ?? 0;
  // Hook-Reihenfolge bleibt fest: Jeder Eintrag hat seinen Hook oder keinen.
  const sichtbar = useSichtbar?.() ?? true;
  if (!sichtbar) return null;
  return (
    <NavLink to={path} className={({ isActive }) => (isActive ? 'active' : undefined)}>
      <span className="nav-icon" aria-hidden="true">
        {icon}
      </span>
      <span>{label}</span>
      {badge > 0 && <span className="nav-badge">{badge > 99 ? '99+' : badge}</span>}
    </NavLink>
  );
}

function ModuleOverlays() {
  return (
    <>{appModules.map((module) => (module.overlay ? <module.overlay key={module.key} /> : null))}</>
  );
}

/** Wer eine Seite ansieht, braucht die Mitteilung nicht mehr, die zu ihr führt. */
function GeseheneMitteilungen() {
  const { pathname } = useLocation();
  useEffect(() => {
    const pruefen = () => {
      if (document.visibilityState === 'hidden') return;
      void navigator.serviceWorker
        ?.getRegistrations?.()
        .then((alle) =>
          Promise.all(
            alle.map((r) => geseheneSchliessen(r, window.location.href, aktiveInstanz())),
          ),
        )
        .catch(() => {});
    };
    pruefen();
    document.addEventListener('visibilitychange', pruefen);
    return () => document.removeEventListener('visibilitychange', pruefen);
  }, [pathname]);
  return null;
}

function AppRoutes() {
  return useRoutes([
    { path: '/', element: <Navigate to="/chats" replace /> },
    ...moduleRoutes(),
    { path: '*', element: <Navigate to="/chats" replace /> },
  ]);
}

/** Lets the service worker (notification click) drive in-app navigation. */
function ServiceWorkerBridge() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string; ids?: string[] } | undefined;
      if (data?.type === 'navigate' && data.url) {
        // Aus einer anderen Instanz (Push): dorthin wechseln, statt fremde
        // Kennungen in dieser zu öffnen.
        const ziel = slugAusAdresse(data.url);
        if (ziel && ziel !== (aktiveInstanz() ?? ERSTE_INSTANZ))
          wechseln(ziel, data.url, undefined, true);
        else navigate(ohneInstanzPfad(data.url));
      }
      // Rechte entzogen: Der Arbeiter hat das Bild schon aus dem Speicher.
      if (data?.type === 'medien-entzogen' && Array.isArray(data.ids)) anhaengeEntzogen(data.ids);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);
  return null;
}

function AuthedApp() {
  useEffect(() => {
    connectChatRealtime();
    // Die eigene Kennung wird beim Ereignis gelesen, nicht beim Verdrahten:
    // Beim Anmelden steht sie noch nicht fest, und ein einmal eingefrorener
    // leerer String bliebe für die ganze Sitzung falsch.
    connectVerlaufRealtime(() => useSession.getState().user?.id ?? '');
    void useChat.getState().hydrate();
    const teardown = initModules();
    // Offline geänderte Kleinigkeiten nachspielen (lib/warteschlange.ts).
    hinweisSetzen(toast);
    const schlangeAus = warteschlangeVerdrahten((los) =>
      realtime.onStateChange((zustand) => {
        if (zustand === 'online') los();
      }),
    );
    return () => {
      schlangeAus();
      teardown();
    };
  }, []);

  return (
    <div className="app-shell">
      {/* Tastatur und Vorlesehilfe: an Kopf und Leiste vorbei direkt zum Inhalt
          (WCAG 2.4.1). Unsichtbar, bis er den Fokus hat. */}
      <a className="skip-link" href="#inhalt">
        {tr('Zum Inhalt springen')}
      </a>
      <ServiceWorkerBridge />
      <GeseheneMitteilungen />
      <BesuchLeiste />
      <UpdateBanner />
      <OfflineBanner />
      <main id="inhalt" className="app-inhalt" tabIndex={-1}>
        <AppRoutes />
      </main>
      <BottomNav />
      <ModuleOverlays />
      <ProfilHost />
      <EmailHinweis />
      <ZweiterFaktorHinweis />
      <HilfeHost />
      <ToastHost />
      <Tipp />
      <Seitensuche />
    </div>
  );
}

export function App() {
  const status = useSession((state) => state.status);
  // Beim allerersten Besuch erst mit dem Stand vom Server bekannt.
  useInstanz((zustand) => zustand.stand);
  const basis = appBasis();
  // Die Seiten hinter den Links aus Mails – vor allem anderen, ob angemeldet
  // oder nicht: Ein Bestätigungslink wird oft auf einem anderen Gerät geöffnet.
  const [emailLink, setEmailLink] = useState<EmailLink | null>(() => emailLinkErkennen());

  useEffect(() => {
    // Lesevorrat je Konto (lib/lesevorrat.ts) – vor dem Start gesetzt, damit
    // schon die ersten Anfragen aus dem gespeicherten Profil das Konto kennen.
    const kontoAus = useSession.subscribe((jetzt) => vorratKonto(jetzt.user?.id ?? null));
    vorratKonto(useSession.getState().user?.id ?? null);
    void useSession.getState().bootstrap();
    // Name und Marke der Instanz – auch schon auf der Anmeldeseite.
    void instanzLaden();
    return kontoAus;
  }, []);

  // Wer abgemeldet ist – ausdrücklich oder weil die Sitzung von aussen endete –,
  // hinterlässt dem Nächsten im selben Tab nichts im Arbeitsspeicher.
  useEffect(
    () =>
      useSession.subscribe((jetzt, vorher) => {
        if (vorher.status === 'authenticated' && jetzt.status === 'anonymous') {
          sitzungsZustandLeeren();
        }
      }),
    [],
  );

  if (emailLink) {
    return (
      <>
        <EmailLinkScreen
          link={emailLink}
          onFertig={() => {
            // Token aus der Adresszeile und dem Verlauf entfernen.
            window.history.replaceState(null, '', mitInstanz('/'));
            setEmailLink(null);
          }}
        />
        <ToastHost />
      </>
    );
  }

  return (
    <BrowserRouter key={basis} basename={basis}>
      {status === 'loading' ? (
        <SplashScreen />
      ) : status === 'anonymous' ? (
        <>
          <BesuchLeiste />
          <AuthScreen />
          <ToastHost />
          <Tipp />
        </>
      ) : (
        <AuthedApp />
      )}
    </BrowserRouter>
  );
}
