/*
 * Der Kopf der Seite für die gewählte Instanz – BEVOR ein Browser ihn liest.
 *
 * Manche Browser lesen Manifest und Symbole nur beim Laden der Seite: Chromes
 * „App installieren“, „Seite hinzufügen → Startbildschirm“ in Samsung
 * Internet, Firefox auf Android. Setzt erst die App (nach `GET /instanz`) den
 * Kopf, bekam die Verknüpfung das Symbol der vorigen Instanz. Deshalb steht
 * das hier als gewöhnliches Skript im Kopf (die Sicherheitsregel erlaubt
 * keine eingebetteten), läuft sofort und noch einmal bei `DOMContentLoaded` –
 * dann sind auch Verweise da, die der Bau ans Ende des Kopfs hängt.
 *
 * Welche Instanz: `/i/<slug>/` oder `?instanz=` in der Adresse, sonst die zuletzt gewählte –
 * dieselbe Regel wie `lib/instanz.ts`. Was sie braucht (Name, Manifest,
 * Symbol), hat die App unter `initiative.kopf@<slug>` abgelegt. Die erste
 * Instanz („haupt“) behält ohne Eintrag ihren eingebauten Kopf: genau die
 * Dateien, die sie schon immer hatte.
 */
(function () {
  'use strict';
  function gueltig(roh) {
    var slug = String(roh || '')
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/.test(slug)) return null;
    if (/^\d+$/.test(slug)) return null;
    return slug;
  }
  var speicher = null;
  try {
    speicher = window.localStorage;
  } catch (e) {
    speicher = null;
  }
  var slug = null;
  try {
    var imPfad = /^\/i\/([a-z0-9-]+)(?:\/|$)/.exec(window.location.pathname || '');
    slug =
      gueltig(imPfad && imPfad[1]) ||
      gueltig(new URLSearchParams(window.location.search).get('instanz'));
  } catch (e) {
    slug = null;
  }
  // Dann die dieses Fensters (übersteht das Neuladen nach einem Update),
  // erst danach die zuletzt auf dem Gerät gewählte – wie `lib/instanz.ts`.
  if (!slug) {
    try {
      slug = gueltig(window.sessionStorage.getItem('initiative.instanz'));
    } catch (e) {
      slug = null;
    }
  }
  // Installierte Apps teilen sich den Gerätespeicher – dort gilt die zuletzt
  // gewählte Instanz womöglich für eine ANDERE App (siehe `lib/instanz.ts`).
  var installiert = false;
  try {
    installiert =
      window.navigator.standalone === true ||
      ['standalone', 'window-controls-overlay', 'minimal-ui', 'fullscreen'].some(function (m) {
        return window.matchMedia && window.matchMedia('(display-mode: ' + m + ')').matches;
      });
  } catch (e) {
    installiert = false;
  }
  if (!slug && speicher && !installiert) {
    try {
      slug = gueltig(speicher.getItem('initiative.instanz'));
    } catch (e) {
      slug = null;
    }
  }
  if (!slug) return;
  var erste = slug === 'haupt';
  var kopf = null;
  try {
    kopf = JSON.parse(
      (speicher && speicher.getItem(erste ? 'initiative.kopf' : 'initiative.kopf@' + slug)) ||
        'null',
    );
  } catch (e) {
    kopf = null;
  }
  if (!kopf || typeof kopf !== 'object') kopf = {};
  var frage = 'instanz=' + encodeURIComponent(slug);
  // Ohne Eintrag: dieselbe API wie die Seite (so läuft sie im Betrieb).
  var symbol =
    typeof kopf.symbol === 'string'
      ? kopf.symbol
      : erste
        ? null
        : '/api/v1/instanz/symbol?kante=192&' + frage;
  var manifest =
    typeof kopf.manifest === 'string'
      ? kopf.manifest
      : erste
        ? null
        : '/api/v1/instanz/manifest.webmanifest?' + frage;

  function inGroesse(adresse, kante) {
    return /[?&]kante=\d+/.test(adresse)
      ? adresse.replace(/([?&]kante=)\d+/, '$1' + kante)
      : adresse + (adresse.indexOf('?') >= 0 ? '&' : '?') + 'kante=' + kante;
  }
  function meta(name, inhalt) {
    var element = document.querySelector('meta[name="' + name + '"]');
    if (!element) {
      element = document.createElement('meta');
      element.setAttribute('name', name);
      document.head.appendChild(element);
    }
    element.setAttribute('content', inhalt);
  }
  function setzen() {
    var i;
    if (manifest) {
      var manifeste = document.querySelectorAll('link[rel="manifest"]');
      for (i = 0; i < manifeste.length; i++) manifeste[i].setAttribute('href', manifest);
    }
    if (symbol) {
      var apple = document.querySelectorAll('link[rel="apple-touch-icon"]');
      for (i = 0; i < apple.length; i++) apple[i].setAttribute('href', inGroesse(symbol, 180));
      var symbole = document.querySelectorAll('link[rel="icon"]');
      for (i = 0; i < symbole.length; i++) {
        var kante = parseInt(symbole[i].getAttribute('sizes') || '', 10);
        symbole[i].setAttribute('href', inGroesse(symbol, kante > 0 ? kante : 64));
      }
    }
    if (typeof kopf.name === 'string' && kopf.name) {
      document.title = kopf.name;
      meta('apple-mobile-web-app-title', kopf.name);
      meta('application-name', kopf.name);
    }
    document.documentElement.setAttribute('data-instanz', slug);
  }
  setzen();
  document.addEventListener('DOMContentLoaded', setzen);
})();
