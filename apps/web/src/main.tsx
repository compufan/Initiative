/**
 * Der Anfang: erst die Sprache, dann die App.
 *
 * Viele Texte stehen in Konstanten, die einmal beim Laden ihres Moduls
 * entstehen. Sie sind nur dann in der richtigen Sprache, wenn das Wörterbuch
 * vorher da ist – deshalb liegt alles Weitere in `start.tsx` und wird erst
 * danach geladen (`index.html` lädt es schon vor, es entsteht also kein
 * zweiter Umweg). Kein `await` auf oberster Ebene: Safari verschluckt sich
 * daran, wenn mehrere Module darauf warten.
 */
import { spracheLaden } from './lib/sprache.js';
import './styles/schriften.css';
import './styles/global.css';

void spracheLaden().then(() => import('./start.js'));
