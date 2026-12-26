import { lazy, Suspense, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { AlleKlappen } from './KlappKarte.js';
import { AboutCard } from './AboutCard.js';
import { AccountCard } from './AccountCard.js';
import { EmailCard } from './EmailCard.js';
import { EmailEinstellungenCard } from './EmailEinstellungenCard.js';
import { PrivacyCard } from './PrivacyCard.js';
import { PrivatsphaereCard } from './PrivatsphaereCard.js';
import { GesichterCard } from './GesichterCard.js';
import { GeraeteCard } from './GeraeteCard.js';
import { AdminCard } from './AdminCard.js';
import { CutoutCard } from './CutoutCard.js';
import { SpieleCard } from './SpieleCard.js';
import { SpracheCard } from './SpracheCard.js';
import { FolgenCard } from './FolgenCard.js';
import { TiefeCard } from './TiefeCard.js';
import { PaymentProfileCard } from '../expenses/PaymentProfileCard.js';
import { PasskeyCard } from './PasskeyCard.js';
import { ZweiterFaktorCard } from './ZweiterFaktorCard.js';
import { VerschluesselungCard } from './VerschluesselungCard.js';
import { AppearanceCard } from './AppearanceCard.js';
import { UebersetzenCard } from './UebersetzenCard.js';
import { SpracheZuTextCard } from './SpracheZuTextCard.js';
import { VorlesenCard } from './VorlesenCard.js';
import { CalendarCard } from './CalendarCard.js';
import { KartenAppCard } from './KartenAppCard.js';
import { InstallCard } from './InstallCard.js';
import { AnrufeCard } from './AnrufeCard.js';
import { NotificationsCard } from './NotificationsCard.js';
import { HilfeCard } from '../hilfe/HilfeCard.js';
import { NeuigkeitenKarte } from '../hilfe/NeuigkeitenHinweise.js';
import { InstanzenCard } from '../instanzen/InstanzenCard.js';
import { tr } from '../../lib/sprache.js';

// Braucht kaum jemand: gehört nicht ins Start-Stück der App.
const GeheimIndexCard = lazy(() => import('./GeheimIndexCard.js'));

/** `/profil/einstellungen` – one card per topic, in the order people need them. */
export function SettingsScreen() {
  const { hash } = useLocation();

  // `/profil/einstellungen#kalender` jumps straight to the subscription card.
  useEffect(() => {
    if (!hash) return undefined;
    const timer = window.setTimeout(() => {
      document.getElementById(hash.slice(1))?.scrollIntoView({
        // Wer Bewegung reduziert hat, springt (WCAG 2.3.3).
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
        block: 'start',
      });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [hash]);

  return (
    <Screen title={tr('Einstellungen')} back="/profil">
      <NeuigkeitenKarte />
      <AlleKlappen />
      <InstanzenCard />
      <AppearanceCard />
      <SpracheCard />
      <NotificationsCard />
      <AnrufeCard />
      <InstallCard />
      <CalendarCard />
      <KartenAppCard />
      <UebersetzenCard />
      <SpracheZuTextCard />
      <VorlesenCard />
      <Suspense fallback={null}>
        <GeheimIndexCard />
      </Suspense>
      <CutoutCard />
      <SpieleCard />
      <TiefeCard />
      <FolgenCard />
      <PaymentProfileCard />
      <EmailCard />
      <EmailEinstellungenCard />
      <PasskeyCard />
      <ZweiterFaktorCard />
      <VerschluesselungCard />
      <AdminCard />
      <PrivatsphaereCard />
      <GesichterCard />
      <GeraeteCard />
      <PrivacyCard />
      <AccountCard />
      <HilfeCard />
      <AboutCard />
    </Screen>
  );
}
