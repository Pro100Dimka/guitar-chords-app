import { FileSystem } from "react-native-file-access";
import { recognizeLocalSong } from "../src/components/local-song-chords";
import { analyzeOnlineRecording } from "../src/components/song-autofill/online-recording";
import {
  findArchiveRecording,
  findLiveMuzRecording,
  findOpenRecording,
  monoFrames
} from "../src/components/song-autofill/recording-catalog";

jest.mock("react-native-file-access", () => ({
  Dirs: { CacheDir: "/cache" },
  FileSystem: {
    fetchManaged: jest.fn(),
    readFileChunk: jest.fn(),
    hash: jest.fn(),
    stat: jest.fn(),
    unlink: jest.fn()
  }
}));
jest.mock("../src/components/local-song-chords", () => ({
  recognizeLocalSong: jest.fn()
}));

const song = {
  artist: "Artist",
  title: "Track",
  duration: 224,
  source: "Shazam" as const
};
const info = {
  identifier: "album_01",
  title: "TRACK",
  creator: "artist",
  licenseurl: "https://creativecommons.org/licenses/by/4.0/",
  mediatype: "audio"
};
const mp3 = {
  name: "Original 01.mp3",
  title: "Track",
  artist: "Artist",
  size: "1234567",
  length: "3:44",
  sha1: "a".repeat(40)
};
const result = {
  duration: 224,
  artist: song.artist,
  title: song.title,
  segments: []
};
const phase = jest.fn();
const response = (data: unknown) =>
  ({
    ok: true,
    headers: { get: () => null },
    json: async () => data
  }) as unknown as Response;
const manifest = (data: Record<string, unknown> = {}) => ({
  metadata: info,
  files: [mp3],
  ...data
});
function serve(data = manifest(), docs = [info]) {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(
      response({ response: { docs, numFound: docs.length } })
    )
    .mockResolvedValueOnce(response(data));
}
const analyze = () =>
  analyzeOnlineRecording(song, phase, new AbortController().signal);

beforeEach(() => {
  jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected network"));
  jest.mocked(FileSystem.fetchManaged).mockReturnValue({
    cancel: jest.fn(),
    result: Promise.resolve({ status: 200, getHeader: () => "audio/mpeg" })
  } as unknown as ReturnType<typeof FileSystem.fetchManaged>);
  jest.mocked(FileSystem.hash).mockResolvedValue(mp3.sha1);
  jest
    .mocked(FileSystem.stat)
    .mockResolvedValue({ size: Number(mp3.size) } as Awaited<
      ReturnType<typeof FileSystem.stat>
    >);
  jest.mocked(FileSystem.unlink).mockResolvedValue(undefined);
  jest.mocked(recognizeLocalSong).mockResolvedValue(result);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

test("uses the phone analyzer on a complete matching file and retains its source", async () => {
  serve();
  const analysis = await analyze();
  expect(analysis?.contentSource).toMatchObject({
    url: "https://archive.org/details/album_01",
    credit: expect.stringContaining(info.licenseurl)
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(FileSystem.fetchManaged).toHaveBeenCalledWith(
    "https://archive.org/download/album_01/Original%2001.mp3",
    expect.anything(),
    expect.any(Function)
  );
  const path = jest.mocked(FileSystem.fetchManaged).mock.calls[0][1].path;
  expect(recognizeLocalSong).toHaveBeenCalledWith(
    phase,
    false,
    expect.objectContaining({
      song: expect.objectContaining({
        uri: "file://" + path,
        artist: "Artist",
        title: "Track"
      })
    }),
    false
  );
  expect(FileSystem.unlink).toHaveBeenCalledWith(path);
});
test.each([
  {
    metadata: {
      ...info,
      licenseurl: "https://creativecommons.org/licenses/by-nc/4.0/"
    }
  },
  { metadata: { ...info, "access-restricted-item": true } },
  { files: [mp3, mp3] },
  { files: [{ ...mp3, title: "Track (live)" }] },
  { files: [{ ...mp3, artist: "Cover band" }] },
  { files: [{ ...mp3, length: "0:30" }] },
  { files: [{ ...mp3, size: 99999999 }] },
  { files: [{ ...mp3, name: "../outside.mp3" }] },
  { files: [{ ...mp3, private: true }] }
])("rejects invalid recording %# before downloading", async (data) => {
  serve(manifest(data));
  expect(
    await findArchiveRecording(song, new AbortController().signal)
  ).toBeUndefined();
  expect(FileSystem.fetchManaged).not.toHaveBeenCalled();
});
test.each(
  [
    [],
    [info, info],
    [{ ...info, identifier: "../private" }],
    [{ ...info, creator: "Artist Tribute" }],
    [{ ...info, licenseurl: "https://example.org/" }]
  ].map((docs) => ({ docs }))
)("rejects ambiguous or unlicensed result %#", async ({ docs }) => {
  serve(manifest(), docs);
  expect(
    await findArchiveRecording(song, new AbortController().signal)
  ).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
});
test("a missing filename or changed metadata cannot supply a recording", async () => {
  serve(manifest({ files: [{}] }));
  expect(
    await findArchiveRecording(song, new AbortController().signal)
  ).toBeUndefined();
});
test.each(["length", "hash", "decoder", "duration"])(
  "cleans the cache on %s failure",
  async (reason) => {
    serve();
    if (reason === "length")
      jest
        .mocked(FileSystem.stat)
        .mockResolvedValueOnce({ size: 200 } as Awaited<
          ReturnType<typeof FileSystem.stat>
        >);
    if (reason === "hash")
      jest.mocked(FileSystem.hash).mockResolvedValueOnce("b".repeat(40));
    if (reason === "duration")
      jest
        .mocked(recognizeLocalSong)
        .mockResolvedValueOnce({ ...result, duration: 30 });
    if (reason === "decoder") {
      jest
        .mocked(recognizeLocalSong)
        .mockRejectedValueOnce(new Error("decoder"));
      await expect(analyze()).rejects.toThrow("decoder");
    } else expect(await analyze()).toBeNull();
    if (reason === "length" || reason === "hash")
      expect(recognizeLocalSong).not.toHaveBeenCalled();
    expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
  }
);
test("abort stops a download and never starts analysis", async () => {
  serve();
  const controller = new AbortController();
  const cancel = jest.fn().mockResolvedValue(undefined);
  jest.mocked(FileSystem.fetchManaged).mockImplementationOnce(
    () =>
      ({
        cancel,
        result: Promise.resolve().then(() => {
          controller.abort();
          return { status: 200 };
        })
      }) as unknown as ReturnType<typeof FileSystem.fetchManaged>
  );
  expect(
    await analyzeOnlineRecording(song, phase, controller.signal)
  ).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(recognizeLocalSong).not.toHaveBeenCalled();
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});

test.each([
  ["03 | http://creativecommons.org/licenses/by/3.0/", true],
  ["04 | http://creativecommons.org/licenses/by/3.0/", false],
  ["03 | http://creativecommons.org/licenses/by-nc/3.0/", false],
  ["03 | http://creativecommons.org/licenses/by/3.0/\n03 | unknown", false]
] as const)(
  "checks the individual Jamendo track license %s",
  async (notice, available) => {
    const album = {
      ...info,
      title: "Artist - Record",
      identifier: "jamendo-000123",
      collection: "jamendo-albums",
      licenseurl: "http://creativecommons.org/licenses/by/3.0/"
    };
    serve(
      manifest({
        metadata: album,
        files: [
          { ...mp3, title: "Intro" },
          { ...mp3, name: "03-012345-Artist-Track.mp3" }
        ]
      }),
      [album]
    );
    jest.mocked(fetch).mockResolvedValueOnce({
      ...response(null),
      text: async () => notice
    } as Response);
    const match = await findArchiveRecording(
      song,
      new AbortController().signal
    );
    expect(!!match).toBe(available);
    if (match)
      expect(match.url).toBe(
        "https://archive.org/download/jamendo-000123/03-012345-Artist-Track.mp3"
      );
  }
);

const track = {
  user: { is_verified: true, name: "Artist" },
  id: "TrackId",
  title: "Track",
  permalink: "/Artist/track-123",
  duration: 224,
  access: { download: true },
  is_available: true,
  is_downloadable: true,
  is_unlisted: false,
  is_download_gated: false,
  is_stream_gated: false,
  license: null
};
function audius(data: unknown[]) {
  jest
    .mocked(fetch)
    .mockResolvedValueOnce(response({ response: { docs: [], numFound: 0 } }))
    .mockResolvedValueOnce(response({ data }));
}
test("official Audius download after an archive miss verifies duration and removes the temporary MP3", async () => {
  audius([track]);
  const analysis = await analyze();
  expect(analysis?.contentSource).toMatchObject({
    name: "Audius",
    url: "https://audius.co/Artist/track-123"
  });
  expect(FileSystem.fetchManaged).toHaveBeenCalledWith(
    "https://api.audius.co/v1/tracks/TrackId/download?app_name=FreeTune",
    expect.anything(),
    expect.any(Function)
  );
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});
test.each([
  { user: { is_verified: false, name: "Artist" } },
  { access: { download: false } },
  { is_download_gated: true },
  { is_downloadable: false },
  { duration: 30 },
  { title: "Track live" },
  { id: "../track" },
  { license: "CC BY-NC" },
  { permalink: "//other.host" }
])("Audius rejects unsafe or mismatched result %#", async (change) => {
  audius([{ ...track, ...change }]);
  expect(await analyze()).toBeNull();
  expect(FileSystem.fetchManaged).not.toHaveBeenCalled();
});
test("no fallback request once cancelled", async () => {
  const controller = new AbortController();
  jest.mocked(fetch).mockImplementationOnce(async () => {
    controller.abort();
    throw Error("abort");
  });
  await expect(
    analyzeOnlineRecording(song, phase, controller.signal)
  ).rejects.toThrow("Cancelled");
  expect(fetch).toHaveBeenCalledTimes(1);
});

const liveTrack = {
  artist: "Lumen",
  title: "Гореть",
  duration: "319",
  url: "/getlk/lumen-goret.mp3"
};
function livePage(...tracks: unknown[]) {
  audius([]);
  jest.mocked(fetch).mockResolvedValueOnce({
    ...response(null),
    text: async () =>
      tracks
        .map((item) => `<li data-track='${JSON.stringify(item)}'></li>`)
        .join("")
  } as Response);
  jest.mocked(FileSystem.fetchManaged).mockReturnValue({
    cancel: jest.fn(),
    result: Promise.resolve({
      status: 200,
      url: "https://cdn.livemuz.com/file.mp3",
      getHeader: () => "binary/octet-stream"
    })
  } as unknown as ReturnType<typeof FileSystem.fetchManaged>);
  jest.mocked(FileSystem.readFileChunk).mockResolvedValue("SUQz");
  jest
    .mocked(recognizeLocalSong)
    .mockResolvedValue({ ...result, duration: 319 });
}
const liveAnalysis = () =>
  analyzeOnlineRecording(
    {
      ...song,
      artist: liveTrack.artist,
      title: liveTrack.title,
      duration: 319
    },
    phase,
    new AbortController().signal
  );
test("LiveMuz uses the full matched song with the local analyzer and cleans up", async () => {
  livePage(
    { ...liveTrack, duration: "64", url: "/getlk/preview.mp3" },
    liveTrack
  );
  expect((await liveAnalysis())?.contentSource).toMatchObject({
    name: "LiveMuz",
    url: "https://livemuz.com/song/lumen-goret/"
  });
  expect(fetch).toHaveBeenLastCalledWith(
    "https://livemuz.com/song/lumen-goret/",
    expect.anything()
  );
  expect(FileSystem.fetchManaged).toHaveBeenCalledWith(
    "https://livemuz.com/getlk/lumen-goret.mp3",
    expect.anything(),
    expect.any(Function)
  );
  expect(recognizeLocalSong).toHaveBeenCalledTimes(1);
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});
test.each([
  { artist: "Cover" },
  { title: "Гореть (Live)" },
  { duration: "30" },
  { url: "https://example.org/bad.mp3" }
])("LiveMuz ignores mismatches %#", async (change) => {
  livePage({ ...liveTrack, ...change });
  expect(await liveAnalysis()).toBeNull();
  expect(FileSystem.fetchManaged).not.toHaveBeenCalled();
});
test("LiveMuz rejects ambiguous versions", async () => {
  livePage(liveTrack, { ...liveTrack, url: "/getlk/other.mp3" });
  expect(await liveAnalysis()).toBeNull();
  expect(FileSystem.fetchManaged).not.toHaveBeenCalled();
});
test("LiveMuz rejects an HTML response labeled as binary", async () => {
  livePage(liveTrack);
  jest.mocked(FileSystem.readFileChunk).mockResolvedValueOnce("PGh0");
  expect(await liveAnalysis()).toBeNull();
  expect(recognizeLocalSong).not.toHaveBeenCalled();
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});

const uaTrack = "/uploads/files/2025-05/123_artist-track.mp3";
const uaPage = "https://ua-zvuk.net/ukrainian-artists/artist/page/2/";
function uaCatalog(...rows: string[]) {
  livePage();
  for (const page of ["", `<a href="${uaPage}">2</a>`, rows.join("")]) {
    jest.mocked(fetch).mockResolvedValueOnce({
      ...response(null),
      text: async () => page
    } as Response);
  }
  jest.mocked(FileSystem.fetchManaged).mockReturnValue({
    cancel: jest.fn(),
    result: Promise.resolve({
      status: 200,
      url: "https://ua-zvuk.net" + uaTrack,
      getHeader: () => "audio/mpeg"
    })
  } as unknown as ReturnType<typeof FileSystem.fetchManaged>);
  jest.mocked(recognizeLocalSong).mockResolvedValue(result);
}
const uaRow = `<div data-track="${uaTrack}" data-title="Track" data-artist="Artist">
  <a href="https://ua-zvuk.net/123-artist-track/">Track</a>
  <div class="track-time">3:44</div></div>`;
test("UA-Zvuk follows artist pagination after a LiveMuz miss and cleans up", async () => {
  uaCatalog(uaRow);
  expect((await analyze())?.contentSource).toMatchObject({
    name: "UA-Zvuk",
    url: "https://ua-zvuk.net/123-artist-track/"
  });
  expect(fetch).toHaveBeenLastCalledWith(uaPage, expect.anything());
  expect(recognizeLocalSong).toHaveBeenCalledTimes(1);
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});
test.each([
  uaRow.replace("3:44", "0:30"),
  uaRow.replace('data-artist="Artist"', 'data-artist="Other"'),
  uaRow.replace('data-title="Track"', 'data-title="Track Live"'),
  uaRow.replace(uaTrack, "https://example.com/audio.mp3"),
  uaRow + uaRow.replace("123_artist", "124_artist")
])("UA-Zvuk rejects wrong, ambiguous and unsafe matches %#", async (row) => {
  uaCatalog(row);
  expect(await analyze()).toBeNull();
  expect(FileSystem.fetchManaged).not.toHaveBeenCalled();
});

test("catalog search preserves acoustic edition despite missing display letters", async () => {
  const rows = ["sky", "sky-acoustics", "sky-live", "sky-snippet"].map(
    (id, i) =>
      JSON.stringify({
        artist: "Group",
        title: ["Sky", "S (aus)", "Sky Live", "Sky"][i],
        duration: i === 3 ? 31 : 223,
        url: "/getlk/group-" + id + ".mp3"
      })
  );
  jest
    .mocked(fetch)
    .mockRejectedValueOnce(Error("404"))
    .mockResolvedValueOnce({
      ...response(null),
      text: async () =>
        rows.map((item) => "<li data-track='" + item + "'></li>").join("")
    } as Response);
  const hit = await findLiveMuzRecording(
    { ...song, artist: "Group", title: "Sky (Acoustic)" },
    new AbortController().signal
  );
  expect(hit?.url).toBe("https://livemuz.com/getlk/group-sky-acoustics.mp3");
});
test.each([
  ["Літо", "Лiто", true],
  ["Літо (Live)", "Лiто", false],
  ["Літо", "Лiто (Acoustic)", false]
] as const)(
  "album lookup verifies romanized artist and edition %s / %s",
  async (stored, requested, expected) => {
    const row = JSON.stringify({
      artist: "Музика",
      title: stored,
      duration: 212,
      url: "/getlk/muzika-lito.mp3"
    });
    jest.mocked(fetch).mockImplementation(
      async (url) =>
        ({
          ...response(null),
          text: async () =>
            String(url).endsWith("/artist/muzika/")
              ? '<a href="/album/muzika-svit-2024/">Світ</a>'
              : String(url).endsWith("/album/muzika-svit-2024/")
                ? `<li data-track='${row}'></li>`
                : ""
        }) as Response
    );
    const hit = await findLiveMuzRecording(
      {
        ...song,
        artist: "Muzyka",
        title: requested,
        album: "Світ",
        duration: undefined
      },
      new AbortController().signal
    );
    expect(hit?.url).toBe(
      expected ? "https://livemuz.com/getlk/muzika-lito.mp3" : undefined
    );
  }
);
test("a phonetic artist match alone cannot identify a Latin title", async () => {
  const row = JSON.stringify({
    artist: "Музика",
    title: "Home",
    duration: 212,
    url: "/getlk/muzika-home.mp3"
  });
  jest
    .mocked(fetch)
    .mockImplementation(
      async () =>
        ({
          ...response(null),
          text: async () => `<li data-track='${row}'></li>`
        }) as Response
    );
  expect(
    await findLiveMuzRecording(
      { ...song, artist: "Muzyka", title: "Home", duration: undefined },
      new AbortController().signal
    )
  ).toBeUndefined();
});
test("mono check rejects silence and different channel data", () => {
  const bytes = new Uint8Array(417 * 11);
  for (let i = 0; i < 11; i++) bytes.set([255, 251, 144, 0], i * 417);
  expect(monoFrames(bytes)).toBe(false);
  for (let i = 0; i < 11; i++) {
    bytes[i * 417 + 6] = 8;
    bytes[i * 417 + 13] = 1;
  }
  expect(monoFrames(bytes)).toBe(true);
  bytes[10] = 1;
  expect(monoFrames(bytes)).toBe(false);
});
test.each([
  [
    "jamendo",
    "https://prod-1.storage.jamendo.com/?trackid=123&format=mp32",
    "https://www.jamendo.com/track/123"
  ],
  [
    "wikimedia_audio",
    "https://upload.wikimedia.org/wikipedia/commons/a/ab/Song.mp3",
    "https://commons.wikimedia.org/w/index.php?curid=145"
  ]
])(
  "Openverse %s requires a matching recording and source",
  async (source, url, page) => {
    const track = {
      source,
      url,
      foreign_landing_url: page,
      license_url: "https://creativecommons.org/licenses/by/4.0/",
      creator: song.artist,
      title: song.title,
      duration: 224000
    };
    const find = async (row: unknown) => {
      jest.mocked(fetch).mockResolvedValueOnce(response({ results: [row] }));
      return findOpenRecording(song, new AbortController().signal);
    };
    expect((await find(track))?.url).toBe(url);
    for (const change of [
      { url: "https://example.org/file.mp3" },
      { duration: 30000 },
      { title: "Track (live)" },
      { license_url: "" },
      { creator: "Other" }
    ])
      expect(await find({ ...track, ...change })).toBeUndefined();
  }
);
