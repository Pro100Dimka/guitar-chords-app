import { FileSystem } from "react-native-file-access";
import { recognizeLocalSong } from "../src/components/local-song-chords";
import {
  analyzeArchiveRecording,
  findArchiveRecording
} from "../src/components/song-autofill/archive-recording";

jest.mock("react-native-file-access", () => ({
  Dirs: { CacheDir: "/cache" },
  FileSystem: {
    fetchManaged: jest.fn(),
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
  analyzeArchiveRecording(song, phase, new AbortController().signal);

beforeEach(() => {
  jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected network"));
  jest
    .mocked(FileSystem.fetchManaged)
    .mockReturnValue({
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
    })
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
  expect(await analyze()).toBeNull();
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
  expect(await analyze()).toBeNull();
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
    await analyzeArchiveRecording(song, phase, controller.signal)
  ).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(recognizeLocalSong).not.toHaveBeenCalled();
  expect(FileSystem.unlink).toHaveBeenCalledTimes(1);
});
