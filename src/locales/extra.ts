import type { ResourceLanguage } from "i18next";
import en from "./en.json";

// Load the selected dictionary on demand so Metro does not initialize every
// language when FreeTune starts.
const loaders: Record<string, () => ResourceLanguage> = {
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
  cs: () => require("./cs.json"),
  cv: () => require("./cv.json"),
  cy: () => require("./cy.json"),
  da: () => require("./da.json"),
  de: () => require("./de.json"),
  dv: () => require("./dv.json"),
  dz: () => require("./dz.json"),
  ee: () => require("./ee.json"),
  el: () => require("./el.json"),
  eo: () => require("./eo.json"),
  es: () => require("./es.json"),
  et: () => require("./et.json"),
  fa: () => require("./fa.json"),
  fi: () => require("./fi.json"),
  fr: () => require("./fr.json"),
  gu: () => require("./gu.json"),
  he: () => require("./he.json"),
  hi: () => require("./hi.json"),
  hr: () => require("./hr.json"),
  hu: () => require("./hu.json"),
  hy: () => require("./hy.json"),
  id: () => require("./id.json"),
  it: () => require("./it.json"),
  ja: () => require("./ja.json"),
  ka: () => require("./ka.json"),
  kk: () => require("./kk.json"),
  km: () => require("./km.json"),
  kn: () => require("./kn.json"),
  ko: () => require("./ko.json"),
  lt: () => require("./lt.json"),
  lv: () => require("./lv.json"),
  ml: () => require("./ml.json"),
  mr: () => require("./mr.json"),
  ms: () => require("./ms.json"),
  my: () => require("./my.json"),
  ne: () => require("./ne.json"),
  nl: () => require("./nl.json"),
  no: () => require("./no.json"),
  or: () => require("./or.json"),
  pa: () => require("./pa.json"),
  pl: () => require("./pl.json"),
  pt: () => require("./pt.json"),
  ro: () => require("./ro.json"),
  si: () => require("./si.json"),
  sk: () => require("./sk.json"),
  sl: () => require("./sl.json"),
  sr: () => require("./sr.json"),
  sv: () => require("./sv.json"),
  sw: () => require("./sw.json"),
  ta: () => require("./ta.json"),
  te: () => require("./te.json"),
  th: () => require("./th.json"),
  tl: () => require("./tl.json"),
  tr: () => require("./tr.json"),
  ur: () => require("./ur.json"),
  uz: () => require("./uz.json"),
  vi: () => require("./vi.json"),
  zh: () => require("./zh.json"),
  "zh-Hant": () => require("./zh-Hant.json")
};

// Only supply new score and import labels until a dictionary translates them.
const scoreDefaults = {
  TabBass: en.TabBass,
  TabDrumKick: en.TabDrumKick,
  TabDrumSnare: en.TabDrumSnare,
  TabDrumSoftSnare: en.TabDrumSoftSnare,
  TabDrumHat: en.TabDrumHat,
  TabDrumOpenHat: en.TabDrumOpenHat,
  TabDrumCymbal: en.TabDrumCymbal,
  TabDrumRide: en.TabDrumRide,
  TabDrumPosition: en.TabDrumPosition,
  TabMuteTrack: en.TabMuteTrack,
  TabSoloTrack: en.TabSoloTrack,
  TabRepeatPasses: en.TabRepeatPasses,
  TabRepeatPassValue: en.TabRepeatPassValue,
  "TabAccidental_double-sharp": en["TabAccidental_double-sharp"],
  "TabAccidental_flat-flat": en["TabAccidental_flat-flat"],
  LocalChordsOnlineUnavailable: en.LocalChordsOnlineUnavailable,
  TabImportXml: en.TabImportXml,
  TabBarsPerRow: en.TabBarsPerRow,
  TabXmlFormat: en.TabXmlFormat,
  TabXmlInvalid: en.TabXmlInvalid,
  TabXmlTooLarge: en.TabXmlTooLarge,
  TabXmlReadFailed: en.TabXmlReadFailed
};

export const extraLocales: typeof loaders = Object.fromEntries(
  Object.entries(loaders).map(([code, load]) => [
    code,
    () => {
      const dictionary = load();
      // Optional languages without a translated policy share the current English notice.
      return {
        ...scoreDefaults,
        ...dictionary,
        PrivacyText: ["be", "ja", "pl"].includes(code)
          ? dictionary.PrivacyText
          : en.PrivacyText
      };
    }
  ])
);
