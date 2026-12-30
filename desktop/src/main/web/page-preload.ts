/**
 * Läuft getrennt vom Code der Webseite (eigene Welt): bemerkt Anmeldungen, die der Mensch selbst abschickt, damit
 * die App fragen kann, ob das Passwort gespeichert werden soll. Die Seite selbst bekommt davon nichts und kann
 * nichts unterschieben.
 */
import { ipcRenderer } from 'electron';

/** Nur was wirklich getippt oder eingefügt wurde; von der Seite gesetzte Werte zählen nicht. */
const typed = new WeakSet<EventTarget>();
let last = '';

addEventListener(
  'input',
  (event) => {
    const field = event.target;
    if (!event.isTrusted || !(field instanceof HTMLInputElement) || field.type !== 'password') return;
    typed.add(field);
    // bleibt auch verdeckt, wenn „Passwort anzeigen“ das Feld zu Text macht: Eddie sieht jeden Tab
    field.setAttribute('data-eddie-secret', '1');
  },
  true,
);

function report(from: EventTarget | null): void {
  const scope: ParentNode = (from instanceof Element && from.closest('form')) || document;
  const fields = [...scope.querySelectorAll('input')];
  const filled = fields.filter((f) => typed.has(f) && f.value);
  const password = filled.at(-1);
  if (!password) return;
  const before = fields.slice(0, fields.indexOf(filled[0]!)).filter((f) => ['text', 'email', 'tel'].includes(f.type) && f.value);
  const named = fields.find((f) => f.autocomplete === 'username' && f.value);
  const username = (named ?? before.at(-1))?.value ?? '';
  const key = `${username}\n${password.value}`;
  if (key === last) return;
  last = key;
  ipcRenderer.send('eddie:login', { username: username.slice(0, 200), password: password.value.slice(0, 1000) });
}

addEventListener('submit', (event) => event.isTrusted && report(event.target), true);
addEventListener(
  'click',
  (event) => {
    const button = event.target instanceof Element ? event.target.closest('button, input[type=submit], input[type=button], [role=button]') : null;
    if (event.isTrusted && button) report(button);
  },
  true,
);
addEventListener('keydown', (event) => event.isTrusted && event.key === 'Enter' && report(event.target), true);
