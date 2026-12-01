// Expo's default Metro config, plus a minifier tweak that PRESERVES class and
// function names. Expo Modules' web layer registers each module by its class name
// (`registerWebModule` reads `moduleImplementation.name`), so if minification
// mangles class names the web bundle throws "Module implementation must be a
// class" at startup and the app never mounts. Keeping the names fixes that.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.transformer = config.transformer || {};
config.transformer.minifierConfig = {
  ...(config.transformer.minifierConfig || {}),
  keep_classnames: true,
  keep_fnames: true,
  mangle: {
    ...((config.transformer.minifierConfig && config.transformer.minifierConfig.mangle) || {}),
    keep_classnames: true,
    keep_fnames: true,
  },
};

module.exports = config;
