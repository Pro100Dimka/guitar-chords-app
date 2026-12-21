const path = require("node:path");
const { getDefaultConfig } = require("@react-native/metro-config");
const { onlineSongMiddleware } = require("./scripts/metro-online-song.cjs");

const defaultConfig = getDefaultConfig(__dirname);
// Metro's Windows watcher matches slash-normalized paths as well as native paths.
const buildDir = path
  .join(__dirname, "build")
  .split(path.sep)
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("[/\\\\]");

module.exports = {
  ...defaultConfig,
  server: {
    ...defaultConfig.server,
    enhanceMiddleware: (middleware, server) => {
      const chords = require("./scripts/metro-chords-bridge.cjs")(
        defaultConfig.server.enhanceMiddleware
          ? defaultConfig.server.enhanceMiddleware(middleware, server)
          : middleware
      );
      return (req, res, next) =>
        onlineSongMiddleware(req, res, () => chords(req, res, next));
    }
  },
  resolver: {
    ...defaultConfig.resolver,
    blockList: [
      ...[defaultConfig.resolver.blockList].flat().filter(Boolean),
      new RegExp("^" + buildDir + "(?:[/\\\\]|$)"),
      /[/\\]\.local-signing(?:[/\\]|$)/,
      /[/\\]node_modules[/\\]\.cache(?:[/\\]|$)/,
      /[/\\]android[/\\]\.gradle(?:[/\\]|$)/,
      // On Windows, watched subdirectories prevent Chaquopy from moving packages.
      /[/\\]android[/\\]app[/\\]build(?:[/\\]|$)/,
      /[/\\][^/\\]+\.avd(?:[/\\]|$)/,
      /[/\\]android[/\\]song-fingerprint[/\\]target(?:[/\\]|$)/
    ],
    sourceExts: [...defaultConfig.resolver.sourceExts, "ts", "tsx"] // добавляем ts и tsx
  }
};
