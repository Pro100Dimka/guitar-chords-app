const { getDefaultConfig } = require("@react-native/metro-config");

const defaultConfig = getDefaultConfig(__dirname);

module.exports = {
  ...defaultConfig,
  server: {
    ...defaultConfig.server,
    enhanceMiddleware: (middleware, server) =>
      require("./scripts/metro-chords-bridge.cjs")(
        defaultConfig.server.enhanceMiddleware
          ? defaultConfig.server.enhanceMiddleware(middleware, server)
          : middleware
      )
  },
  resolver: {
    ...defaultConfig.resolver,
    blockList: [
      ...[defaultConfig.resolver.blockList].flat().filter(Boolean),
      /[/\\]android[/\\]song-fingerprint[/\\]target(?:[/\\]|$)/
    ],
    sourceExts: [...defaultConfig.resolver.sourceExts, "ts", "tsx"] // добавляем ts и tsx
  }
};
