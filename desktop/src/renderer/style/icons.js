// OpenBot-Style Icons: inline SVG mit benannten Teilen, damit jedes Icon seine eigene Animation bekommt (icons.css).
// Nutzung: <i data-icon="folder"></i>  oder  ob.icon("folder"). Vor kit.js laden.
// d = Pfad der sich zeichnet (pathLength="1").
(() => {
  const p = (cls, d, extra = "") => `<path class="${cls}" d="${d}" ${extra}/>`;
  const d = (cls, path) => p(cls, path, 'pathLength="1"');
  const c = (cls, x, y, r, extra = "") => `<circle class="${cls}" cx="${x}" cy="${y}" r="${r}" ${extra}/>`;
  const dot = (cls, x, y, r = 1.3) => c(cls, x, y, r, 'fill="currentColor" stroke="none"');
  const g = (cls, inner) => `<g class="${cls}">${inner}</g>`;

  const ICONS = {
    home: p("roof", "M3.5 11 12 4l8.5 7") + p("walls", "M6 9.5V20h12V9.5") + d("door", "M10 20v-5.5h4V20"),
    today: d("ring", "M12 3.5a8.5 8.5 0 1 1 0 17a8.5 8.5 0 1 1 0-17") + d("tick", "m8 12.3 2.8 2.8 5.2-5.8"),
    calendar: `<rect x="4" y="5.5" width="16" height="15" rx="3"/>` + p("line", "M4 10h16") + p("pin a", "M9 3.5v4") + p("pin b", "M15 3.5v4") + dot("day a", 8.5, 14, 1.1) + dot("day b", 12, 14, 1.1) + dot("day c", 15.5, 14, 1.1) + dot("day e", 8.5, 17.2, 1.1) + dot("day f", 12, 17.2, 1.1),
    chart: p("base", "M4 20.5h16") + p("bar a", "M7 17.5v-5") + p("bar b", "M12 17.5v-12") + p("bar c", "M17 17.5v-8"),
    folder: p("back", "M3.5 18V6.5a1.5 1.5 0 0 1 1.5-1.5h4.2l2 2.5H19a1.5 1.5 0 0 1 1.5 1.5v2") + p("paper", "M7 14V9.8h10V14") + p("flap", "M3.5 11.5h17V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z", 'style="fill:var(--ob-ico-bg, var(--ob-bg-canvas))"'),
    file: p("sheet", "M6 3.5h8L19 8.5V19a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.500 19V5A1.5 1.5 0 0 1 6 3.500z") + p("fold", "M13.500 3.800V9H18.800") + d("text a", "M8 12h7.500") + d("text b", "M8 15h7.500") + d("text c", "M8 18h4.500"),
    gear: p("wheel", "M18.60 10.35L21.09 10.56L21.09 13.44L18.60 13.65L17.83 15.50L19.44 17.41L17.41 19.44L15.50 17.83L13.65 18.60L13.44 21.09L10.56 21.09L10.35 18.60L8.50 17.83L6.59 19.44L4.56 17.41L6.17 15.50L5.40 13.65L2.91 13.44L2.91 10.56L5.40 10.35L6.17 8.50L4.56 6.59L6.59 4.56L8.50 6.17L10.35 5.40L10.56 2.91L13.44 2.91L13.65 5.40L15.50 6.17L17.41 4.56L19.44 6.59L17.83 8.50z") + c("hub", 12, 12, 2.8),
    sliders: p("", "M4 7h16M4 17h16") + c("knob a", 9, 7, 2.400, 'style="fill:var(--ob-ico-bg, var(--ob-bg-canvas))"') + c("knob b", 15, 17, 2.400, 'style="fill:var(--ob-ico-bg, var(--ob-bg-canvas))"'),
    sun: c("core", 12, 12, 4) + g("rays", p("", "M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300 7 7M17 17l1.700 1.700M5.300 18.700 7 17M17 7l1.700-1.700")),
    moon: p("crescent", "M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z") + dot("twinkle a", 16, 5.500, 1.100) + dot("twinkle b", 19.500, 9, .9),
    plus: g("cross", p("", "M5 12h14M12 5v14")),
    close: d("a", "M6.500 6.500l11 11") + d("b", "M17.500 6.500l-11 11"),
    trash: g("lid", p("", "M4.500 6.500h15M9.500 6V4h5v2")) + g("can", p("", "M6.500 7l1 13h9l1-13") + p("rib", "M10 10.500v6M14 10.500v6")),
    pen: g("pencil", p("", "M5 18.500l1-4L15.500 5a2 2 0 0 1 3 3L9 17.500z") + p("", "m13.500 7 3 3")) + d("stroke", "M5 21.500h14"),
    dots: dot("dot a", 5, 12, 1.700) + dot("dot b", 12, 12, 1.700) + dot("dot c", 19, 12, 1.700),
    search: g("lens", c("", 10.500, 10.500, 6.500) + p("", "m15.500 15.500 5 5") + d("glint", "M7.500 10a3.200 3.200 0 0 1 2.500-2.700")),
    bell: g("body", p("", "M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15z") + p("", "M12 3v2")) + p("clapper", "M10 20.500a2.200 2.200 0 0 0 4 0"),
    mail: `<rect x="3.500" y="6" width="17" height="13" rx="2.500"/>` + p("letter", "M7 10V3.500h10V10", 'opacity="0"') + p("flap", "m4 8 8 6 8-6"),
    send: g("plane", p("", "M20.500 3.500 3.500 10l7 3.500 3.500 7z") + p("", "m10.500 13.500 10-10")),
    download: g("arrow", p("", "M12 4v11M7.500 11l4.500 4.500 4.500-4.500")) + p("tray", "M4.500 16.500V20h15v-3.500"),
    upload: g("arrow", p("", "M12 15V4M7.500 8.500 12 4l4.500 4.500")) + p("tray", "M4.500 16.500V20h15v-3.500"),
    chat: p("bubble", "M5 4.500h14A1.500 1.500 0 0 1 20.500 6v9a1.500 1.500 0 0 1-1.500 1.500h-8L6 20.500v-4H5A1.500 1.500 0 0 1 3.500 15V6A1.500 1.500 0 0 1 5 4.500z") + dot("dot a", 8.500, 10.500) + dot("dot b", 12, 10.500) + dot("dot c", 15.500, 10.500),
    user: c("head", 12, 8, 4) + p("shoulders", "M4.500 20.500c.8-4 3.800-6 7.500-6s6.700 2 7.500 6"),
    star: p("shape", "m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1.100 5.800L12 16.800l-5.300 2.800 1.100-5.800-4.300-4.100 5.900-.8z") + d("spark", "M19 3l1.500-1.500M5 3 3.500 1.500M12 22.500V21"),
    heart: p("shape", "M12 20S3.500 15 3.500 9.200A4.400 4.400 0 0 1 12 7.500a4.400 4.400 0 0 1 8.500 1.700C20.500 15 12 20 12 20z"),
    clock: c("face", 12, 12, 8.500) + p("minute", "M12 12V7") + p("hour", "M12 12l3.500 2"),
    lock: p("shackle", "M8 11V8a4 4 0 0 1 8 0v3") + `<rect class="box" x="5" y="11" width="14" height="9.500" rx="2.500"/>` + dot("hole", 12, 15.800, 1.400),
    refresh: g("spin", p("", "M19.500 12a7.500 7.500 0 1 1-2.200-5.300") + p("", "M18 3v4h-4")),
    copy: g("back", p("", "M15 5.500V5a1.500 1.500 0 0 0-1.500-1.500H5A1.500 1.500 0 0 0 3.500 5v8.500A1.500 1.500 0 0 0 5 15h.500")) + `<rect class="front" x="8.500" y="8.500" width="12" height="12" rx="2"/>`,
    arrow: p("shaft", "M4.500 12h14") + p("head", "m13 6 6 6-6 6"),
    chevron: p("tip", "m9 6 6 6-6 6"),
    check: p("tick", "M5 12.5l4.5 4.5L19 7.5"),
    play: p("tri", "M7.500 5v14l11-7z"),
    image: `<rect x="3.500" y="4.500" width="17" height="15" rx="3"/>` + c("sunball", 9, 9.500, 1.600) + d("hill", "m4 17.500 5-4.500 3.500 3 3-2.500 4.500 4"),
    panel: `<rect x="3.500" y="4.500" width="17" height="15" rx="3.500"/>` + p("divider", "M9.500 4.500v15"),
    back: p("shaft", "M19.500 12h-14") + p("head", "m11 6-6 6 6 6"),
    filter: p("row a", "M4 7h16") + p("row b", "M7 12h10") + p("row c", "M10 17h4"),
    logo: p("shell", "M12 3c6.500 0 9 2.500 9 9s-2.500 9-9 9-9-2.500-9-9 2.500-9 9-9z") + p("eye a", "M9 10v4") + p("eye b", "M15 10v4"),
    mic: `<rect class="capsule" x="9" y="3.500" width="6" height="11" rx="3"/>` + d("cup", "M5.500 11.500a6.500 6.500 0 0 0 13 0") + p("stem", "M12 18v2.500"),
    phone: g("handset", p("", "M6.500 4h3l1.500 4.500-2 1.500a11 11 0 0 0 5 5l1.500-2 4.500 1.500v3A2 2 0 0 1 18 19.500C10.500 19.500 4.500 13.500 4.500 6a2 2 0 0 1 2-2z")) + d("wave a", "M14.500 4.500a5 5 0 0 1 5 5") + d("wave b", "M14.500 8a1.500 1.500 0 0 1 1.500 1.500"),
    hangup: g("handset", p("", "M3.500 14c4.500-5 12.500-5 17 0l-2 2.500-3.500-1.500v-2.500a10 10 0 0 0-6 0V15l-3.500 1.500z")),
    monitor: `<rect x="3.500" y="4.500" width="17" height="12" rx="2.500"/>` + p("stand", "M9 20h6M12 16.500V20") + d("line", "M7.500 9h6M7.500 12h9"),
    terminal: `<rect x="3.500" y="4.500" width="17" height="15" rx="3"/>` + p("prompt", "m7.500 9.500 3 2.500-3 2.500") + p("cursor", "M12.500 15h4"),
    globe: c("ball", 12, 12, 8.500) + p("equator", "M3.500 12h17") + p("meridian", "M12 3.500c-5 4.500-5 12.500 0 17c5-4.500 5-12.500 0-17"),
    brain: p("half l", "M12 5.500C10 3.500 6.500 4 6 7c-3 .5-3 5-.5 6.500C4.500 17 8 20 12 18.500") + p("half r", "M12 5.500c2-2 5.500-1.500 6 1.500 3 .5 3 5 .5 6.500 1 3.500-2.500 6.500-6.500 5") + d("fold", "M12 5.500v13M8.500 10.500h3.500M12 14h3.500"),
    expand: g("ne", p("", "M14 4.500h5.500V10M19.500 4.500 13.500 10.500")) + g("sw", p("", "M10 19.500H4.500V14M4.500 19.500l6-6")),
    shrink: g("ne", p("", "M19.500 10H14V4.500M14 10l6-6")) + g("sw", p("", "M4.500 14H10v5.500M10 14l-6 6")),
    keyboard: `<rect x="3" y="6" width="18" height="12" rx="3"/>` + dot("key a", 7, 10, .9) + dot("key b", 10.400, 10, .9) + dot("key c", 13.800, 10, .9) + dot("key e", 17.200, 10, .9) + d("space", "M8 14.500h8"),
    trackpad: `<rect x="4" y="3.500" width="16" height="17" rx="4"/>` + p("line", "M4 15.500h16") + dot("finger", 12, 9.500, 2),
    tap: g("hand", p("", "M9.500 12V5.500a1.800 1.800 0 0 1 3.600 0V11l4.300 1a2 2 0 0 1 1.500 2.300l-.8 4.400a2 2 0 0 1-2 1.800h-4.300a2 2 0 0 1-1.500-.7L6 15.500a1.600 1.600 0 0 1 2.400-2.100z")) + c("ripple", 11.300, 5.800, 3.800, 'opacity="0"'),
    video: `<rect x="3" y="6" width="13" height="12" rx="3"/>` + p("lens", "m16 10.500 5-3v9l-5-3z"),
    wave: p("bar a", "M5 10v4") + p("bar b", "M8.500 7v10") + p("bar c", "M12 4.500v15") + p("bar e", "M15.500 8v8") + p("bar f", "M19 10.500v3"),
    crop: g("top", p("", "M7 3v12.500a1.500 1.500 0 0 0 1.500 1.500H21")) + g("bottom", p("", "M3 7h12.500A1.500 1.500 0 0 1 17 8.500V21")),
    camera: p("body", "M4.500 8H8l1.500-2.500h5L16 8h3.500A1.500 1.500 0 0 1 21 9.500v8a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500v-8A1.500 1.500 0 0 1 4.500 8z") + c("lens", 12, 13.200, 3.300) + dot("flash", 17.800, 11, .9),
    back: g("go", p("", "M19 12H5.500") + d("head", "M11 6.500 5.500 12l5.500 5.500")),
    pin: g("stick", p("head", "M9 3.500h6M10 3.500v6L7 14h10l-3-4.500v-6") + p("needle", "M12 14v6.500")),
    key: g("turn", c("", 8, 12, 4) + p("", "M12 12h8.500M17.500 12v3.500M20.500 12v2.500")),
    eye: p("lid", "M2.500 12s3.500-6 9.500-6 9.500 6 9.500 6-3.500 6-9.500 6-9.500-6-9.500-6z") + c("pupil", 12, 12, 2.800),
    eyeoff: p("lid", "M2.500 12s3.500-6 9.500-6 9.500 6 9.500 6-3.500 6-9.500 6-9.500-6-9.500-6z") + c("pupil", 12, 12, 2.800) + d("slash", "M4.500 4.500l15 15"),
    external: p("ext-frame", "M18 13.500V18a1.500 1.500 0 0 1-1.500 1.500H6A1.500 1.500 0 0 1 4.500 18V7.500A1.500 1.500 0 0 1 6 6h4.500") + g("out", p("", "M14 4.500h5.500V10M19 5l-8 8")),
    sound: p("cone", "M4 10v4h3.500L12 18V6l-4.500 4z") + p("ring a", "M15.500 9.500a4 4 0 0 1 0 5") + p("ring b", "M18 7a8 8 0 0 1 0 10"),
    mute: p("cone", "M4 10v4h3.500L12 18V6l-4.500 4z") + g("cross", p("", "m15.500 9.500 5 5M20.500 9.500l-5 5")),
    shield: p("body", "M12 3.500 5 6v5.500c0 4.500 3 7.500 7 9 4-1.500 7-4.500 7-9V6z") + d("tick", "m8.500 12 2.500 2.500 4.500-5"),
    ask: p("bubble", "M12 3.500a8.500 8 0 1 1-4 15.100L3.500 20.500l1.500-4.200A7.700 8 0 0 1 3.500 11.500a8.500 8 0 0 1 8.500-8z") + d("mark", "M9.600 9.300a2.450 2.450 0 1 1 3.400 2.250c-.65.35-1 .85-1 1.600") + dot("point", 12, 15.800, 1.100),
    bot: p("antenna", "M12 7V3.500") + `<rect x="4" y="7" width="16" height="12.500" rx="5"/>` + p("eye a", "M9.500 11.500v3") + p("eye b", "M14.500 11.500v3"),
  };

  const svg = (name) => `<svg class="ob-ico" data-icon="${name}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  function icon(name) {
    const t = document.createElement("template");
    t.innerHTML = svg(ICONS[name] ? name : "dots");
    if (!ICONS[name]) console.error(`Unbekanntes Icon: ${name}`);
    return t.content.firstChild;
  }
  const hydrate = (root) => {
    if (root.matches?.("i[data-icon]")) return root.replaceWith(icon(root.dataset.icon));
    root.querySelectorAll?.("i[data-icon]").forEach((el) => el.replaceWith(icon(el.dataset.icon)));
  };
  const start = () => {
    hydrate(document.body);
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach(hydrate))).observe(document.body, { childList: true, subtree: true });
  };
  window.ob = Object.assign(window.ob || {}, { icon, iconNames: Object.keys(ICONS) });
  document.readyState === "loading" ? addEventListener("DOMContentLoaded", start) : start();
})();
