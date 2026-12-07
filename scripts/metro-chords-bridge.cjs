// @ts-nocheck
// Local Metro only. The backend accepts no client-selected filesystem paths.
const http = require("node:http");
module.exports = (original) => (req, res, next) => {
  const path = (req.url || "").split("?")[0];
  const routes = {
    "/__freetune_chords/status": ["GET", "/status"],
    "/__freetune_chords/analyze-local": ["POST", "/analyze"],
    "/__freetune_chords/transcribe": ["POST", "/transcribe"]
  };
  const route = routes[path];
  if (!route) return original(req, res, next);
  if (
    req.method !== route[0] ||
    Number(req.headers["content-length"] || 0) >
      (route[1] === "/transcribe" ? 26_000_000 : 0) ||
    req.headers["transfer-encoding"]
  ) {
    res.writeHead(400);
    return res.end();
  }
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: 8767,
      path: route[1],
      method: route[0],
      headers:
        route[1] === "/transcribe"
          ? {
              "Content-Type": req.headers["content-type"] || "",
              "Content-Length": req.headers["content-length"] || "0"
            }
          : {}
    },
    (incoming) => {
      res.writeHead(incoming.statusCode || 503, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      });
      incoming.pipe(res);
    }
  );
  // Long tracks can need several minutes for local guitar separation.
  upstream.setTimeout(route[1] === "/analyze" ? 910000 : 190000, () =>
    upstream.destroy()
  );
  upstream.on("error", () => {
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ code: "DevBridgeUnavailable" }));
    }
  });
  res.on("close", () => {
    if (!res.writableEnded) upstream.destroy();
  });
  if (route[1] === "/transcribe") req.pipe(upstream);
  else upstream.end();
};
