/**
 * Läuft in der Webseite (deshalb als Text): beschreibt sie mit nummerierten Bedienelementen.
 */
export const SNAPSHOT_SCRIPT = `(() => {
  const INTERACTIVE = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=textbox],[role=combobox],[contenteditable=""],[contenteditable=true],[onclick]';
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'HEAD']);
  const lines = [];
  let ref = 0, size = 0, line = '';
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const push = (s) => { if (size < 20000) { lines.push(s); size += s.length + 1; } };
  const flush = () => { if (clean(line)) push(clean(line).slice(0, 600)); line = ''; };
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || el.getAttribute('aria-hidden') === 'true') return false;
    if (style.display === 'contents') return true;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
    // Eine Hülle ohne eigene Fläche kann trotzdem sichtbaren Inhalt tragen (absolut platziert, z. B. bei WhatsApp)
    return !/hidden|clip/.test(style.overflow) && el.childElementCount > 0 && !el.matches(INTERACTIVE);
  };
  const labelOf = (el) => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || (el.tagName === 'INPUT' ? (['submit', 'button', 'reset'].includes(el.type) ? el.value : el.name) : el.innerText) || el.getAttribute('name') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').alt)).slice(0, 120);
  document.querySelectorAll('[data-eddie-ref]').forEach((el) => el.removeAttribute('data-eddie-ref'));
  const describe = (el) => {
    el.setAttribute('data-eddie-ref', String(++ref));
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.type || 'text') : '';
    const role = el.getAttribute('role');
    let kind = role || { a: 'link', button: 'button', textarea: 'textarea', select: 'select', summary: 'button' }[tag] || (tag === 'input' ? 'input(' + type + ')' : el.isContentEditable ? 'textbox' : 'button');
    let out = '[' + ref + '] ' + kind + ' "' + labelOf(el) + '"';
    if (el.hasAttribute('data-eddie-secret')) out += ' (ausgefüllt, geheim)';
    else if (tag === 'input' && type === 'password') out += el.value ? ' (ausgefüllt)' : '';
    else if (el.hasAttribute('data-eddie-hide')) out += el.value ? ' (ausgefüllt, geheim)' : '';
    else if (tag === 'input' && ['checkbox', 'radio'].includes(type)) out += el.checked ? ' (an)' : ' (aus)';
    else if ((tag === 'input' && !['submit', 'button', 'reset', 'file'].includes(type)) || tag === 'textarea') out += el.value ? ' Wert="' + clean(el.value).slice(0, 200) + '"' : '';
    else if (tag === 'select') out += ' Wert="' + clean(el.selectedOptions[0] && el.selectedOptions[0].text) + '" Auswahl: ' + [...el.options].slice(0, 20).map((o) => clean(o.text)).join(' | ');
    if (el.disabled) out += ' (deaktiviert)';
    return out;
  };
  const walk = (node) => {
    if (size >= 20000) return;
    if (node.nodeType === 3) { line += ' ' + node.textContent; return; }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      const el = node;
      if (SKIP.has(el.tagName.toUpperCase()) || !visible(el)) return;
      if (el.matches(INTERACTIVE)) { flush(); push(describe(el)); if (el.isContentEditable && clean(el.innerText)) push('    Inhalt: ' + clean(el.innerText).slice(0, 500)); return; }
      const block = !getComputedStyle(el).display.startsWith('inline');
      if (block) flush();
      const heading = /^H([1-6])$/.exec(el.tagName);
      if (heading) line += '#'.repeat(Number(heading[1])) + ' ';
      if (el.tagName === 'IMG' && el.alt) line += ' [Bild: ' + el.alt + ']';
      if (el.shadowRoot) walk(el.shadowRoot);
      for (const child of el.childNodes) walk(child);
      if (block) flush();
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  if (document.body) walk(document.body);
  flush();
  return lines.join('\\n') + (size >= 20000 ? '\\n[gekürzt, weiter mit scroll]' : '');
})()`;

/**
 * Läuft in jeder Seite von Anfang an: Passwortfelder werden nie sichtbar gezeichnet, auch nicht nach „Anzeigen“.
 * Als fertiges Stylesheet, damit auch Seiten mit strenger CSP es nicht abweisen.
 */
const BLANK = `
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(secret.join(',') + '{-webkit-text-fill-color:transparent!important;color:transparent!important;caret-color:transparent!important;text-shadow:none!important;-webkit-text-stroke:0 transparent!important;text-decoration:none!important;transition:none!important}'
    + secret.map((s) => s + '::selection').join(',') + '{background:transparent!important;color:transparent!important}'
    + secret.map((s) => s + '::placeholder').join(',') + '{-webkit-text-fill-color:#8a8a90!important}');`;

/**
 * Im Browser der PC-App sitzt der Mensch selbst davor: dort stehen in Geheimfeldern die gewohnten Punkte, auch wenn
 * eine Seite das Passwort „anzeigen“ will. Klartext wird also auch dort nie gezeichnet.
 */
const DOTS = `
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(secret.join(',') + '{-webkit-text-security:disc!important;transition:none!important}');`;

const hide = (style: string) => `(() => {
  const secret = ['input[type=password i]', 'input[data-eddie-hide]', '[data-eddie-secret]'];${style}
  const adopt = (root) => { if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]; };
  const hide = (el) => { el.setAttribute('data-eddie-hide', ''); el.setAttribute('spellcheck', 'false'); };
  const mark = (el) => { if (el.tagName === 'INPUT' && el.type === 'password' && !el.hasAttribute('data-eddie-hide')) hide(el); };
  const scan = (node) => { if (node.nodeType !== 1) return; mark(node); node.querySelectorAll('input').forEach(mark); };
  const watch = (root) => {
    adopt(root);
    new MutationObserver((changes) => {
      adopt(root);
      for (const c of changes) {
        if (c.type !== 'attributes') { c.addedNodes.forEach(scan); continue; }
        if (c.attributeName === 'type' && String(c.oldValue).toLowerCase() === 'password') hide(c.target);
        else if (c.attributeName === 'data-eddie-hide' && c.oldValue !== null && !c.target.hasAttribute('data-eddie-hide')) hide(c.target);
        else mark(c.target);
      }
    }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['type', 'data-eddie-hide'], attributeOldValue: true });
    root.querySelectorAll('input').forEach(mark);
  };
  watch(document);
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { const root = attach.call(this, init); watch(root); return root; };
})()`;

export const HIDE_SCRIPT = hide(BLANK);
export const HIDE_DOTS_SCRIPT = hide(DOTS);

/**
 * Liest, was auf der Seite steht: Texte, Feldinhalte, die Flächen gefüllter Geheimfelder. Verglichen wird erst im
 * Wächter. Gespeicherte Passwörter werden NIE in eine Seite gereicht, denn die könnte sie dort abfangen.
 */
const inspect = (dots: boolean) => `(() => {
  const view = window.visualViewport || { scale: 1, offsetLeft: 0, offsetTop: 0 };
  const texts = [], values = [], boxes = [];
  let exposed = false, login = false;
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') continue;
      values.push(String(el.value));
      const password = el.tagName === 'INPUT' && el.type === 'password';
      const secret = password || el.hasAttribute('data-eddie-hide') || el.hasAttribute('data-eddie-secret');
      const r = el.getBoundingClientRect();
      const visible = r.width > 3 && r.height > 3;
      if (visible && (password || (['text', 'email'].includes(el.type) && /user|login|e-?mail|benutzer|kennung/i.test(el.autocomplete + ' ' + el.name + ' ' + el.id)))) login = true;
      if (!secret) continue;
      const drawn = getComputedStyle(el);
      if (!(${dots} && drawn.webkitTextSecurity === 'disc') && !/^(transparent|rgba\\(.*,\\s*0\\))$/.test(drawn.webkitTextFillColor)) exposed = true;
      if (visible && el.value) boxes.push([(r.left - view.offsetLeft) * view.scale, (r.top - view.offsetTop) * view.scale, r.width * view.scale, r.height * view.scale]);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent && !['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(parent.tagName)) texts.push(node.textContent);
    }
  };
  if (document.body) walk(document.body);
  return { texts, values, boxes, exposed, login };
})()`;

export const INSPECT_SCRIPT = inspect(false);
/** Für den Browser der PC-App: dort gelten auch die gewohnten Punkte als verdeckt. */
export const INSPECT_DOTS_SCRIPT = inspect(true);

/** Markiert die Felder mit den genannten Nummern (Reihenfolge wie in INSPECT_SCRIPT) als geheim. */
export const MARK_SCRIPT = `((hits) => {
  let i = 0, fresh = 0;
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if ((el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') || !hits.includes(i++)) continue;
      if (el.type !== 'password' && !el.hasAttribute('data-eddie-hide') && !el.hasAttribute('data-eddie-secret')) fresh++;
      el.setAttribute('data-eddie-secret', '1');
    }
  };
  if (document.body) walk(document.body);
  return fresh;
})`;

/** Welchen Mauszeiger die Seite an dieser Stelle zeigen würde. */
export const CURSOR_SCRIPT = `(([x, y]) => {
  let el = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
  if (!el) return 'default';
  const set = getComputedStyle(el).cursor;
  if (set !== 'auto') return set;
  if (el.isContentEditable || el.matches('textarea,input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio])')) return 'text';
  return el.closest('a[href]') ? 'pointer' : 'default';
})`;

/** Inhalt des fokussierten Passwortfelds, sonst null. */
export const PASSWORD_FIELD_SCRIPT = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el && el.tagName === 'INPUT' && el.type === 'password' ? el.value : null;
})()`;

/** Läuft in jeder Seite: meldet abgeschickte Anmeldungen an den Wächter. */
export const LOGIN_SCRIPT = `((binding) => {
  const report = (from) => {
    const scope = (from && from.closest && from.closest('form')) || document;
    const fields = [...scope.querySelectorAll('input')];
    const filled = fields.filter((f) => f.type === 'password' && f.value);
    if (!filled.length || typeof window[binding] !== 'function') return;
    const password = filled[filled.length - 1];
    const before = fields.slice(0, fields.indexOf(filled[0])).filter((f) => ['text', 'email', 'tel'].includes(f.type) && f.value);
    const named = fields.find((f) => f.autocomplete === 'username' && f.value);
    const username = (named || before[before.length - 1] || {}).value || '';
    void window[binding]({ username, password: password.value });
  };
  document.addEventListener('submit', (e) => report(e.target), true);
  document.addEventListener('click', (e) => {
    const button = e.target && e.target.closest && e.target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (button) report(button);
  }, true);
  document.addEventListener('keydown', (e) => e.key === 'Enter' && report(e.target), true);
  addEventListener('pagehide', () => report(null));
})`;

/** Flächen der sichtbaren Eingabefelder, in Pixeln des Ausschnitts, den man sieht. */
export const FIELDS_SCRIPT = `(() => {
  const view = window.visualViewport || { scale: 1, offsetLeft: 0, offsetTop: 0 };
  const out = [];
  const fields = 'input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=range]):not([type=color]):not([type=image]),textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox]';
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (out.length >= 60) return;
      if (el.shadowRoot) walk(el.shadowRoot);
      if (!el.matches(fields) || el.disabled || el.readOnly) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
      out.push([(r.left - view.offsetLeft) * view.scale, (r.top - view.offsetTop) * view.scale, r.width * view.scale, r.height * view.scale].map(Math.round));
    }
  };
  walk(document);
  return out;
})()`;

/** Steht der Cursor gerade in etwas, in das man tippen kann? */
export const TYPING_SCRIPT = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return false;
  if (el.tagName === 'IFRAME') return true;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'image'].includes(el.type);
})()`;

/** Hat jemand etwas in ein Formular geschrieben, das beim Neuladen weg wäre? */
export const DIRTY_SCRIPT = `(() => [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), textarea')].some((e) => e.value !== e.defaultValue))()`;
