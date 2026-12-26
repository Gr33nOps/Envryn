/** Put on the page by MainActivity.kt. See .dev-tools/patch-android-mdns.mjs. */
interface AndroidInsets {
  top(): number;
  bottom(): number;
}

/**
 * Keep `--safe-top` and `--safe-bottom` the size of Android's system bars.
 *
 * `env(safe-area-inset-*)` only counts those bars in WebView 144 and newer.
 * Before that the navigation bar would lie on top of the app's own.
 */
export function followSafeArea(): void {
  const insets = (window as { EnvrynInsets?: AndroidInsets }).EnvrynInsets;
  if (!insets) return;
  const apply = () => {
    const { style } = document.documentElement;
    style.setProperty("--safe-top", `${insets.top()}px`);
    style.setProperty("--safe-bottom", `${insets.bottom()}px`);
  };
  apply();
  window.addEventListener("envryn-insets", apply);
}
