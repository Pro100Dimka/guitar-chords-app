const { getDefaultConfig } = require("@react-native/metro-config");
const { onlineSongMiddleware } = require("./scripts/metro-online-song.cjs");

const defaultConfig = getDefaultConfig(__dirname);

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
      /[/\\]\.local-signing(?:[/\\]|$)/,
      /[/\\]node_modules[/\\]\.cache(?:[/\\]|$)/,
      /[/\\]android[/\\]\.gradle(?:[/\\]|$)/,
      /[/\\][^/\\]+\.avd(?:[/\\]|$)/,
      /[/\\]android[/\\]song-fingerprint[/\\]target(?:[/\\]|$)/
    ],
    sourceExts: [...defaultConfig.resolver.sourceExts, "ts", "tsx"] // добавляем ts и tsx
  }
};
