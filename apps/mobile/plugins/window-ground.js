const { AndroidConfig, createRunOncePlugin, withAndroidStyles } = require("expo/config-plugins");

/**
 * THE WINDOW STANDS ON THE LAUNCH PICTURE'S GROUND on Android. Between that picture and the app's first frame the
 * system shows the window itself, by default its own grey: on a slow phone that is a flash. The colour is the one
 * `expo-splash-screen` writes for light and dark.
 */
const GROUND = {
  parent: AndroidConfig.Styles.getAppThemeGroup(),
  name: "android:windowBackground",
  value: "@color/splashscreen_background",
};

const onLaunchGround = (styles) => AndroidConfig.Styles.assignStylesValue(styles, { ...GROUND, add: true });

const withWindowGround = (config) =>
  withAndroidStyles(config, (cfg) => {
    cfg.modResults = onLaunchGround(cfg.modResults);
    return cfg;
  });

module.exports = createRunOncePlugin(withWindowGround, "ohmail-window-ground", "1.0.0");
module.exports.onLaunchGround = onLaunchGround;
