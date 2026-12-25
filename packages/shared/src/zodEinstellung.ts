import { z } from 'zod';

// Ohne `new Function`: Die Sicherheitsregeln der Seite (CSP) verbieten es, und
// schon der Versuch von zod, ob es geht, stünde als Verstoss im Protokoll.
z.config({ jitless: true });
