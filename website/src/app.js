import { setIcon } from "/icons.js";
const $ = (s) => document.querySelector(s);
const page = document.body.dataset.page;
function countMetric(event) {
  const test = location.hash === "#ft-metrics-test";
  if (location.hostname !== "freetune.pp.ua") return;
  if (!test && (navigator.doNotTrack === "1" ||
      navigator.globalPrivacyControl || navigator.webdriver)) return;
  try {
    const host = document.referrer ? new URL(document.referrer).hostname : "";
    const source = test ? "test" : !host ? "unknown" : host === location.hostname ? "internal"
      : /^(www\.)?google\.(com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/.test(host)
        ? "google" : "other";
    const key = [document.documentElement.lang, document.body.dataset.metric || page || "home", source, event].join("/");
    fetch("/_metrics/" + key, {
      method: "POST", credentials: "omit", keepalive: true, referrerPolicy: "strict-origin",
    }).then(response => {
      if (test) document.title = "FreeTune QA " + event + " " + response.status;
    }).catch(() => {
      if (test) document.title = "FreeTune QA offline";
    });
  } catch { /* Measurement must never interrupt navigation. */ }
}
if (document.prerendering)
  document.addEventListener("prerenderingchange", () => countMetric("views"), {once:true});
else countMetric("views");
const play = $("#play");
if (play) {
  const track = $(".demo-track");
  const audio = track.querySelector("audio");
  const message = $(".panel [role=alert]");
  const notes = [...track.querySelectorAll(".demo-bar span")];
  let active, frame;
  function highlight(note) {
    if (note === active) return;
    active?.classList.remove("active");
    active = note;
    active?.classList.add("active");
  }
  function sync() {
    if (audio.paused) return;
    if (audio.duration > 0) {
      const fraction = audio.currentTime / audio.duration;
      highlight(notes[Math.floor(fraction * notes.length)]);
      track.style.setProperty("--played", fraction);
    }
    frame = requestAnimationFrame(sync);
  }
  function stop() {
    cancelAnimationFrame(frame);
    audio.pause();
    if (audio.currentTime) audio.currentTime = 0;
    highlight(null);
    track.style.removeProperty("--played");
    delete play.dataset.running;
    setIcon(play, "play", play.dataset.play);
  }
  audio.onended = stop;
  audio.onplaying = () => {
    cancelAnimationFrame(frame);
    sync();
  };
  play.onclick = () => {
    if (play.dataset.running) return stop();
    message.hidden = true;
    track.classList.add("revealed");
    play.dataset.running = "true";
    setIcon(play, "stop", play.dataset.stop);
    audio.play().catch(error => {
      if (error.name === "AbortError") return;
      stop();
      message.hidden = false;
    });
  };
  addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
  });
}
const gallery = $(".feature");
if (gallery) {
  const list = gallery.querySelector('[role="tablist"]');
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const screens = gallery.querySelector(".screens");
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
  const narrow = matchMedia("(max-width: 800px)");
  const direction = document.documentElement.dir === "rtl" ? -1 : 1;
  let selected = 0, start;

  function orientation() {
    list.setAttribute("aria-orientation", narrow.matches ? "horizontal" : "vertical");
  }
  orientation();
  narrow.addEventListener("change", orientation);
  function load(i) {
    const image = panels[i].querySelector("img");
    if (image.dataset.src && (!image.src || (image.complete && !image.naturalWidth))) {
      image.src = image.dataset.src;
    }
    return image;
  }
  function mark(i) {
    selected = i;
    tabs.forEach((tab, j) => {
      tab.tabIndex = j === i ? 0 : -1;
      tab.setAttribute("aria-selected", j === i);
    });
  }
  async function select(index, focus) {
    const i = (index + tabs.length) % tabs.length;
    mark(i);
    if (focus) tabs[i].focus({ preventScroll: true });
    const image = load(i);
    // Keep the last screen visible until the requested one can be painted.
    screens.setAttribute("aria-busy", "true");
    try {
      await image.decode();
    } catch {
      // A failed request must not replace the previous screenshot with a broken image.
      if (i === selected && !image.naturalWidth) {
        mark(panels.findIndex(panel => panel.getAttribute("aria-hidden") === "false"));
        screens.removeAttribute("aria-busy");
        return;
      }
    }
    if (i !== selected) return;
    panels.forEach((panel, j) => panel.setAttribute("aria-hidden", i !== j));
    screens.removeAttribute("aria-busy");
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(i);
    tab.onpointerenter = () => load(i);
  });
  list.onkeydown = e => {
    const next = {
      ArrowLeft: selected - direction, ArrowRight: selected + direction,
      Home: 0, End: tabs.length - 1,
      ...(!narrow.matches && { ArrowUp: selected - 1, ArrowDown: selected + 1 }),
    }[e.key];
    if (typeof next !== "number" || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    select(next, true);
  };
  screens.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    screens.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };
  screens.onpointercancel = () => { start = null; };
  screens.onpointerup = e => {
    if (start?.id !== e.pointerId) return;
    const dx = start.x - e.clientX, dy = start.y - e.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(36, Math.abs(dy) * 1.5))
      select(selected + Math.sign(dx) * direction);
  };
}
const header = $("body > header");
const panels = header.querySelectorAll("details");
header.addEventListener("click", (e) => {
  const link = e.target.closest("nav a, .brand");
  if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey ||
      e.shiftKey || e.altKey || link.pathname !== location.pathname) return;
  // Return to the running instrument without losing its playback or edits.
  e.preventDefault();
  link.closest("details")?.querySelector("summary").focus({preventScroll: true});
  window.scrollTo({top: 0});
});
document.addEventListener("click", (e) => {
  for (const panel of panels) {
    if (!panel.open) continue;
    if (!panel.contains(e.target) || e.target.closest("a")) panel.open = false;
  }
  const a = e.target.closest("[data-store]");
  if (a) countMetric(a.dataset.store);
  if (a)
    (window.dataLayer ??= []).push({
      event: "store_click",
      store: a.dataset.store,
      language: document.documentElement.lang,
      page: page || "home",
    });
});

const menu = document.querySelector(".language");
const filter = menu.querySelector("input");
if (filter) {
  const languages = [...menu.querySelectorAll("a[lang]")];
  const empty = menu.querySelector("[role=status]");
  const normalize = text => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  let searchNames;
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    filter.value = "";
    empty.hidden = true;
    if (!searchNames) {
      const names = [];
      for (const locale of new Set([document.documentElement.lang, "en"])) {
        try { names.push(new Intl.DisplayNames(locale, { type: "language" })); } catch {}
      }
      searchNames = languages.map(a => normalize(
        [a.textContent, ...names.map(language => {
          try { return language.of(a.lang); } catch { return ""; }
        })].join(" "),
      ));
    }
    if (matchMedia("(pointer:fine)").matches) filter.focus({preventScroll:true});
    for (const link of languages) link.hidden = false;
    menu.querySelector("div").scrollTop = 0;
  });
  filter.oninput = () => {
    const query = normalize(filter.value.trim());
    languages.forEach((link, i) => { link.hidden = !searchNames[i].includes(query); });
    empty.hidden = languages.some(link => !link.hidden);
    menu.querySelector("div").scrollTop = 0;
  };
  menu.addEventListener("click", (e) => {
    const a = e.target.closest("a[lang]");
    if (a)
      document.cookie =
        "ft_lang=" +
        encodeURIComponent(a.lang) +
        "; Path=/; Max-Age=31536000; SameSite=Lax; Secure";
  });
}

for (const panel of panels) {
  panel.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !panel.contains(e.relatedTarget)) panel.open = false;
  });
  panel.onkeydown = (e) => {
    if (e.key === "Escape") {
      panel.open = false;
      panel.querySelector("summary").focus();
    }
  };
}
