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
 * Markiert Felder, in denen gerade ein Geheimnis steht (z. B. nach „Passwort anzeigen“),
 * und meldet, ob eines als gewöhnlicher Text auf der Seite steht.
 */
export const MARK_SECRETS_SCRIPT = `((secrets) => {
  let shown = false;
  const hit = (text) => !!text && secrets.some((s) => text.includes(s));
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && hit(el.value)) el.setAttribute('data-eddie-secret', '1');
    }
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = texts.nextNode())) {
      const parent = node.parentElement;
      if (parent && !['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(parent.tagName) && hit(node.textContent)) shown = true;
    }
  };
  if (document.body) walk(document.body);
  return shown;
})`;
