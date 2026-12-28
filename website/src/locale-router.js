// Explicit language links always win.
export function preferred(request, languages) {
  const saved = request.headers
    .get("Cookie")
    ?.match(/(?:^|;\s*)ft_lang=([^;]*)/)?.[1];
  if (languages.includes(saved)) return saved;
  const country = request.cf?.country;
  if (!country || ["UA", "XX", "T1"].includes(country)) return "uk";
  const preferences = (request.headers.get("Accept-Language") || "")
    .split(",")
    .map((item) => {
      const [tag, quality] = item
        .toLowerCase()
        .trim()
        .split(/\s*;\s*q\s*=\s*/);
      return { tag, q: quality === undefined ? 1 : Number(quality) };
    })
    .filter((x) => x.q > 0 && x.q <= 1)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of preferences) {
    const [base] = tag.split("-");
    if (/^zh-(hant|hk|tw|mo)(-|$)/.test(tag)) return "zh-Hant";
    const code =
      new Map([
        ["nb", "no"],
        ["fil", "tl"],
        ["bho", "bh"],
        ["ua", "uk"],
        ["iw", "he"],
        ["in", "id"],
      ]).get(base) || base;
    if (languages.includes(code)) return code;
  }
  return "en";
}
export function route(request, env, languages) {
  const url = new URL(request.url);
  if (url.hostname === "freetune-guitar.pages.dev") {
    url.protocol = "https:";
    url.host = "freetune.pp.ua";
    return Response.redirect(url.href, 301);
  }
  if (url.pathname.startsWith("/_metrics/")) return metric(request, env, languages, url);
  if (
    !["GET", "HEAD"].includes(request.method) ||
    !/^\/(?:(?:tuner|metronome|chords|tabs)\/?)?$/.test(url.pathname)
  )
    return env.ASSETS.fetch(request);
  url.pathname =
    "/" + preferred(request, languages) + url.pathname.replace(/\/?$/, "/");
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      Link: '<' + url.origin + url.pathname + '>; rel="canonical"',
      "Cache-Control": "private, no-store",
      Vary: "Cookie, Accept-Language, CF-IPCountry",
    },
  });
}

async function metric(request, env, languages, url) {
  const [, , lang, page, source, field, ...rest] = url.pathname.split("/");
  if (url.hostname !== "freetune.pp.ua" || request.method !== "POST" ||
      request.headers.get("Origin") !== url.origin || rest.length || url.search ||
      !languages.includes(lang) ||
      !["home","tuner","chords","metronome","tabs"].includes(page) && !/^(?:chords-(?:am|c|g|em|d|dm|a|e|f|bm|a7|d7|e7|g7|cmaj7|am7|dm7|em7)|tuner-(?:standard|drop-d|drop-c|open-d|open-g|dadgad|half-step|standard-d|drop-b|double-drop-d|open-dm|open-gm))$/.test(page) ||
      !["test","internal","google","unknown","other"].includes(source) ||
      !["views","ios","android"].includes(field)) return new Response(null,{status:404});
  if (!env.FT_METRICS) return new Response(null,{status:503});
  await env.FT_METRICS.prepare(
    "INSERT INTO daily(day,lang,page,source,views,ios,android) VALUES(date('now'),?,?,?,?,?,?) " +
    "ON CONFLICT(day,lang,page,source) DO UPDATE SET views=views+excluded.views,ios=ios+excluded.ios,android=android+excluded.android"
  ).bind(lang,page,source,Number(field==="views"),Number(field==="ios"),Number(field==="android")).run();
  return new Response(null,{status:204});
}
