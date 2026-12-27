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
const notes = ["E2", "A2", "D3", "G3", "B3", "E4"];
const hz = [82.407, 110, 146.832, 196, 246.942, 329.628];
let ctx;
function audio() {
  ctx ??= new AudioContext();
  if (ctx.state !== "running") ctx.resume();
  return ctx;
}
function sound(freq, time = audio().currentTime, length = 1.1) {
  const osc = ctx.createOscillator(),
    gain = ctx.createGain();
  osc.frequency.value = freq;
  osc.type = length < 0.1 ? "sine" : "triangle";
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(0.18, time + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + length);
  return osc;
}
const play = $("#play");
let timer,
  playing = false,
  sources = [],
  frame;
function stop() {
  clearInterval(timer);
  cancelAnimationFrame(frame);
  for (const osc of sources) osc.stop();
  sources = [];
  playing = false;
  if (play) play.textContent = "▶ " + play.dataset.play;
  document
    .querySelectorAll(".active")
    .forEach((e) => e.classList.remove("active"));
}
function transport(run) {
  play.onclick = () => {
    if (playing) return stop();
    audio();
    playing = true;
    play.textContent = "■ " + play.dataset.stop;
    run();
  };
}
if ($("#grid")) {
  const strings = [1, 2, 3, 4, 5, 4, 3, 2],
    frets = [0, 2, 2, 1, 0, 1, 2, 2];
  const cells = [];
  for (let i = 5; i >= 0; i--) {
    const row = document.createElement("div");
    row.textContent = notes[i][0];
    $("#grid").append(row);
    strings.forEach((s, k) => {
      const cell = document.createElement("span");
      if (s === i) {
        const el = document.createElement("b");
        el.textContent = frets[k];
        cell.append(el);
        cells[k] = cell;
      }
      row.append(cell);
    });
  }
  transport(() => {
    const start = ctx.currentTime + 0.04;
    sources = strings.map((s, k) =>
      sound(hz[s] * 2 ** (frets[k] / 12), start + k * 0.375, 0.78),
    );
    function animate() {
      const k = Math.floor((ctx.currentTime - start) / 0.375);
      if (k >= strings.length) return stop();
      cells.forEach((el, j) => el.classList.toggle("active", k === j));
      frame = requestAnimationFrame(animate);
    }
    animate();
  });
}
function closeAudio() {
  stop();

  ctx?.suspend();
}
addEventListener("pagehide", closeAudio);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) closeAudio();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".language")) $(".language").open = false;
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
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    filter.value = "";
    for (const link of languages) link.hidden = false;
    menu.querySelector("div").scrollTop = 0;
  });
  filter.oninput = () => {
    const query = filter.value.trim().toLowerCase();
    for (const link of languages)
      link.hidden = !link.textContent.toLowerCase().includes(query);
  };
  menu.addEventListener("click", (e) => {
    const a = e.target.closest("a[lang]");
    if (a)
      document.cookie =
        "ft_lang=" +
        encodeURIComponent(a.lang) +
        "; Path=/; Max-Age=31536000; SameSite=Lax; Secure";
  });
  menu.onkeydown = (e) => {
    if (e.key === "Escape") {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  };
}
