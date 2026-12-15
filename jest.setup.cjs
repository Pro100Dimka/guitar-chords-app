// jest.setup.cjs
require("react-native-gesture-handler/jestSetup");
jest.mock("react-native-vector-icons/MaterialCommunityIcons", () => "Icon");
jest.mock("react-native-linear-gradient", () => "LinearGradient");
jest.mock("react-native-svg", () => ({
  __esModule: true,
  default: "Svg",
  Circle: "Circle",
  Defs: "Defs",
  Ellipse: "Ellipse",
  Line: "Line",
  LinearGradient: "SvgLinearGradient",
  Path: "Path",
  RadialGradient: "SvgRadialGradient",
  Rect: "Rect",
  Stop: "Stop",
  SvgXml: "SvgXml",
  G: "G",
  Text: "SvgText"
}));
jest.mock("@react-native-documents/picker", () => ({
  pick: jest.fn(),
  keepLocalCopy: jest.fn(),
  saveDocuments: jest.fn(),
  types: { images: "image/*", audio: "audio/*" },
  errorCodes: { OPERATION_CANCELED: "cancelled" },
  isErrorWithCode: (error) => typeof error?.code === "string"
}));
jest.mock("@bam.tech/react-native-image-resizer", () => ({
  createResizedImage: jest.fn()
}));
jest.mock("react-native-file-access", () => ({
  Dirs: { CacheDir: "E:/CodexTemp/guitar-release" },
  FileSystem: {
    mkdir: jest.fn(),
    fetchManaged: jest.fn(),
    readFile: jest.fn(),
    writeFile: jest.fn(),
    appendFile: jest.fn(),
    stat: jest.fn(),
    unlink: jest.fn()
  }
}));
jest.mock("./src/components/performance-audio", () => ({
  performanceAudio: {
    start: jest.fn(),
    stop: jest.fn(),
    list: jest.fn(),
    play: jest.fn(),
    remove: jest.fn(),
    stopPlayback: jest.fn(),
    success: jest.fn(),
    guitar: jest.fn(),
    guitarString: jest.fn(),
    pluckGuitarString: jest.fn(),
    prepareGuitarHaptics: jest.fn(),
    stopGuitarString: jest.fn(),
    metronomeBeat: jest.fn(),
    stopMetronomeBeats: jest.fn(),
    prepareGuitar: jest.fn(),
    preparedFingeringSupported: false,
    sampleRate: 22050,
    prepareFingering: jest.fn().mockResolvedValue(true),
    playPreparedGuitar: jest.fn(),
    listen: () => ({ remove() {} })
  }
}));
jest.mock("react-native-webview", () => ({ WebView: "WebView" }));
jest.mock("react-native-permissions", () =>
  require("react-native-permissions/mock")
);
