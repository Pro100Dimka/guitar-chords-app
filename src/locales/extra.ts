import type { ResourceLanguage } from "i18next";

// Load the selected dictionary on demand so Metro does not initialize every
// language when FreeTune starts.
export const extraLocales: Record<string, () => ResourceLanguage> = {
  af: () => require("./af.json"),
  am: () => require("./am.json"),
  an: () => require("./an.json"),
  ar: () => require("./ar.json"),
  as: () => require("./as.json"),
  ay: () => require("./ay.json"),
  az: () => require("./az.json"),
  ba: () => require("./ba.json"),
  be: () => require("./be.json"),
  bg: () => require("./bg.json"),
  bh: () => require("./bh.json"),
  bm: () => require("./bm.json"),
  bn: () => require("./bn.json"),
  bo: () => require("./bo.json"),
  br: () => require("./br.json"),
  bs: () => require("./bs.json"),
  ca: () => require("./ca.json"),
  co: () => require("./co.json"),
  de: () => require("./de.json"),
  es: () => require("./es.json"),
  fr: () => require("./fr.json"),
  hi: () => require("./hi.json"),
  it: () => require("./it.json"),
  ja: () => require("./ja.json"),
  ko: () => require("./ko.json"),
  pl: () => require("./pl.json"),
  pt: () => require("./pt.json"),
  tr: () => require("./tr.json"),
  zh: () => require("./zh.json")
};
