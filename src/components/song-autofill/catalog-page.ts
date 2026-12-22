const pages = new Map<string, RegExp>([
  ["DriveMusic", /^https:\/\/drivemusic\.club\/[a-z0-9_-]+\/[\w-]+\.html$/i],
  ["MP3xa", /^https:\/\/mp3xa\.me\/[a-z0-9_-]+\/[\w-]+\.html$/i],
  [
    "MP3UK",
    /^https:\/\/(?:[a-z0-9-]+\.)?mp3uk\.net\/track\/[a-z0-9-]+\.html$/i
  ],
  ["MiyZvuk", /^https:\/\/miyzvuk\.net\/\d+\/$/],
  ["UAFon", /^https:\/\/uafon\.net\/\d+-[a-z0-9-]+\/$/],
  ["UkrTone", /^https:\/\/ukrtone\.com\/\d+-[a-z0-9-]+\/$/],
  ["ZvukUA", /^https:\/\/zvukua\.com\/\d+-[a-z0-9-]+\/$/],
  ["MP3UA", /^https:\/\/mp3ua\.net\/[\w-]+\.html$/i],
  ["MuzRecord", /^https:\/\/muzrecord\.com\/[\w-]+\.html$/i],
  ["MP3.asia", /^https:\/\/\d+-[a-z0-9-]+\.mp3\.asia\/song\/[\w-]+\/$/i]
]);

export function isCatalogPage(name: string, url: string) {
  return pages.get(name)?.test(url) === true;
}
