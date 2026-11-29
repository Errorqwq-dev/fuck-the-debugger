// ==UserScript==
// @name         移动端指纹伪装
// @namespace    local
// @version      2.1.0
// @description  前端指纹伪装为 iPhone Safari，并用 webRequest 改写真实 UA 请求头
// @match        *://*/*
// @run-at       document-start
// @grant        none
// @webRequest   [{"selector":{"include":"*://*/*"},"action":"modifyHeaders","headers":{"user-agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"}}]
// ==/UserScript==
(function () {
  'use strict';

  const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const APP_VERSION = UA.replace(/^Mozilla\//, '');

  const SCREEN_W = 393;
  const SCREEN_H = 852;
  const PIXEL_RATIO = 3;

  // 注入出去的函数都过 Proxy，toString 天然是 [native code]
  function hide(fn) {
    try { return new Proxy(fn, {}); } catch (e) { return fn; }
  }

  function pinValue(owner, name, value) {
    try {
      Object.defineProperty(owner, name, {
        get: hide(function () { return value; }),
        configurable: true,
      });
    } catch (e) {}
  }

  function removeProp(owner, name) {
    try { delete owner[name]; return; } catch (e) {}
    try {
      Object.defineProperty(owner, name, {
        get: hide(function () { return void 0; }),
        configurable: true,
      });
    } catch (e) {}
  }

  // 1. navigator：只留 Safari 真正有的东西
  const NP = Navigator.prototype;

  pinValue(NP, 'userAgent', UA);
  pinValue(NP, 'appVersion', APP_VERSION);
  pinValue(NP, 'platform', 'iPhone');
  pinValue(NP, 'vendor', 'Apple Computer, Inc.');
  pinValue(NP, 'vendorSub', '');
  pinValue(NP, 'product', 'Gecko');
  pinValue(NP, 'productSub', '20030107');
  pinValue(NP, 'maxTouchPoints', 5);
  pinValue(NP, 'hardwareConcurrency', 6);
  pinValue(NP, 'webdriver', false);

  // Safari 没有 userAgentData / deviceMemory / connection。
  // 原脚本把 UA 写成 Safari 却塞了这三个，等于自报「我是桌面 Chrome 装的」。
  removeProp(NP, 'userAgentData');
  removeProp(NP, 'deviceMemory');
  removeProp(NP, 'connection');

  // 桌面 Chrome 有 5 个 PDF 插件，iPhone 是空的
  const emptyList = Object.freeze({
    length: 0,
    item: hide(function () { return null; }),
    namedItem: hide(function () { return null; }),
  });

  try {
    Object.defineProperty(NP, 'plugins', { get: hide(function () { return emptyList; }), configurable: true });
    Object.defineProperty(NP, 'mimeTypes', { get: hide(function () { return emptyList; }), configurable: true });
  } catch (e) {}

  // Safari 没有 window.chrome，留着就是一个反证
  try { delete window.chrome; } catch (e) {
    try { window.chrome = void 0; } catch (e2) {}
  }

  // 2. screen
  const SP = Screen.prototype;

  pinValue(SP, 'width', SCREEN_W);
  pinValue(SP, 'height', SCREEN_H);
  pinValue(SP, 'availWidth', SCREEN_W);
  pinValue(SP, 'availHeight', SCREEN_H);
  pinValue(SP, 'availLeft', 0);
  pinValue(SP, 'availTop', 0);
  pinValue(SP, 'colorDepth', 24);
  pinValue(SP, 'pixelDepth', 24);

  try {
    Object.defineProperty(window.screen, 'orientation', {
      value: Object.freeze({
        type: 'portrait-primary',
        angle: 0,
        onchange: null,
        addEventListener: hide(function () {}),
        removeEventListener: hide(function () {}),
      }),
      configurable: true,
    });
  } catch (e) {}

  // 3. 视口与像素比：只改 screen 不改这些，innerWidth 一万多像素，一眼假
  pinValue(window, 'innerWidth', SCREEN_W);
  pinValue(window, 'innerHeight', SCREEN_H);
  pinValue(window, 'outerWidth', SCREEN_W);
  pinValue(window, 'outerHeight', SCREEN_H);
  pinValue(window, 'devicePixelRatio', PIXEL_RATIO);

  // 4. 触摸：'ontouchstart' in window 必须是 true
  ['ontouchstart', 'ontouchmove', 'ontouchend', 'ontouchcancel'].forEach((name) => {
    try {
      Object.defineProperty(window, name, { value: null, configurable: true, writable: true });
    } catch (e) {}
    try {
      Object.defineProperty(Document.prototype, name, { value: null, configurable: true, writable: true });
    } catch (e) {}
  });

  try { pinValue(window, 'orientation', 0); } catch (e) {}

  // 5. matchMedia：只翻转 matches，其余交给原对象，避免造出一个残缺的 MediaQueryList
  const realMatchMedia = window.matchMedia;

  if (typeof realMatchMedia === 'function') {
    const COARSE = /(pointer\s*:\s*(coarse|none))|(hover\s*:\s*none)|(any-pointer\s*:\s*coarse)|(any-hover\s*:\s*none)/i;
    const FINE = /(pointer\s*:\s*fine)|(hover\s*:\s*hover)|(any-pointer\s*:\s*fine)|(any-hover\s*:\s*hover)/i;

    const patchMql = (mql, query) => {
      let matches = mql.matches;

      if (COARSE.test(query)) matches = true;
      else if (FINE.test(query)) matches = false;

      if (matches === mql.matches) return mql;

      try {
        return new Proxy(mql, {
          get(target, prop) {
            if (prop === 'matches') return matches;
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      } catch (e) {
        return mql;
      }
    };

    try {
      window.matchMedia = hide(function matchMedia(query) {
        const mql = Reflect.apply(realMatchMedia, window, [query]);
        return patchMql(mql, String(query));
      });
    } catch (e) {}
  }

  // 6. WebGL：桌面显卡名是深层检测里最容易露的一处
  const patchGl = (proto) => {
    if (!proto || typeof proto.getParameter !== 'function') return;

    const original = proto.getParameter;
    proto.getParameter = hide(function getParameter(param) {
      if (param === 37445) return 'Apple Inc.'; // UNMASKED_VENDOR_WEBGL
      if (param === 37446) return 'Apple GPU';  // UNMASKED_RENDERER_WEBGL
      return original.call(this, param);
    });
  };

  try { patchGl(window.WebGLRenderingContext && WebGLRenderingContext.prototype); } catch (e) {}
  try { patchGl(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype); } catch (e) {}

  // 7. 请求头不在这里改。
  //    setRequestHeader('User-Agent') / new Headers().set('User-Agent') 都是 forbidden header，
  //    浏览器直接丢掉，写了等于没写。UA 由文件头的 @webRequest 改写，那才是真的出站头。
})();
