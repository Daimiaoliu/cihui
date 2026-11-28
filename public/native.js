/* 原生外壳：状态栏配色、硬件返回键。网页里这些函数什么都不做。 */
(function () {
  'use strict';

  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const plugin = (n) => (cap && cap.Plugins && cap.Plugins[n]) || null;

  const PAGE_LIGHT = '#FBFAF7';
  const PAGE_DARK = '#0F1114';

  /* 状态栏跟着 App 主题走：浅色底配深色图标，深色底配浅色图标 */
  async function syncChrome(dark) {
    if (!isNative) return;
    const sb = plugin('StatusBar');
    if (!sb) return;
    try {
      if (sb.setOverlaysWebView) await sb.setOverlaysWebView({ overlay: true });
      if (sb.setBackgroundColor) await sb.setBackgroundColor({ color: dark ? PAGE_DARK : PAGE_LIGHT });
      if (sb.setStyle) await sb.setStyle({ style: dark ? 'LIGHT' : 'DARK' });
    } catch (e) {
      /* 插件版本差异，失败了也不该影响主流程 */
    }
  }

  /* 安卓返回键：没有监听器时 Capacitor 会直接关掉 Activity，所以必须接管 */
  function onBack(handler) {
    if (!isNative) return false;
    const App = plugin('App');
    if (!App || !App.addListener) return false;
    App.addListener('backButton', () => handler());
    return true;
  }

  function exitApp() {
    const App = plugin('App');
    if (App && App.exitApp) App.exitApp();
  }

  window.DictNative = { isNative: isNative, syncChrome: syncChrome, onBack: onBack, exitApp: exitApp };
})();
