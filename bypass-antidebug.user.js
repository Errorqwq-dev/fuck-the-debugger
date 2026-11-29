// ==UserScript==
// @name         反反调试fuckantidebug
// @namespace    local
// @version      1.2.0
// @description  剥离动态 debugger、绕过尺寸/右键检测，不改全局、不碰 console
// @match        *://*/*
// @run-at       document-start
// @grant        none
// ==/UserScript==
(function () {
  'use strict';

  const cfg = {
    stripDebugger: true,
    dropDebuggerOnlyTimers: true, // 只跳过「除了 debugger 什么都不做」的定时器回调
    fixSizeCheck: true,
    outerOffset: 0,               // 让 outer 比 inner 多几像素，像正常边框
    allowRightClick: false,
    hosts: [],                    // 例 ['example.com']，空数组表示全站
  };

  if (cfg.hosts.length && !cfg.hosts.some((h) =>
    location.hostname === h || location.hostname.endsWith('.' + h))) {
    return;
  }

  const STRIP = /\bdebugger\b(?=\s*[;}\)\r\n])/g;

  // 所有注入出去的函数都过一层 Proxy：
  // Function.prototype.toString.call(proxy) 天然是 [native code]，不用改全局 toString
  function hide(fn) {
    try { return new Proxy(fn, {}); } catch (e) { return fn; }
  }

  function descriptor(owner, name) {
    try { return Object.getOwnPropertyDescriptor(owner, name); } catch (e) { return void 0; }
  }

  function canSet(owner, name) {
    const d = descriptor(owner, name);
    if (!d) return true;
    return d.configurable || d.writable === true;
  }

  function define(owner, name, value) {
    const d = descriptor(owner, name);
    if (d && !d.configurable && d.writable !== true) return false;

    try {
      if (d && !d.configurable) {
        owner[name] = value; // 不可配置但可写，只能赋值
      } else {
        Object.defineProperty(owner, name, { value, configurable: true, writable: true });
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function strip(src) {
    if (typeof src !== 'string' || !cfg.stripDebugger) return src;
    return src.replace(STRIP, ';');
  }

  function stripArgs(args) {
    if (!args.length) return args;
    const out = Array.prototype.slice.call(args);
    out[out.length - 1] = strip(out[out.length - 1]);
    return out;
  }

  // 只改 prototype.constructor，不往 window 上塞新全局。
  // (async () => {}).constructor 读的就是这
  function wrapCtor(real) {
    if (typeof real !== 'function') return real;

    let proxy;
    try {
      proxy = new Proxy(real, {
        apply(t, thisArg, args) { return Reflect.apply(t, thisArg, stripArgs(args)); },
        construct(t, args) { return Reflect.construct(t, stripArgs(args)); },
      });
    } catch (e) {
      return real;
    }

    define(real.prototype, 'constructor', proxy);
    return proxy;
  }

  // 1. Function 和 eval 是全局绑定，只能从 window 上换
  const fnProxy = wrapCtor(window.Function);
  if (fnProxy !== window.Function) define(window, 'Function', fnProxy);

  if (typeof window.eval === 'function') {
    const realEval = window.eval;
    define(window, 'eval', new Proxy(realEval, {
      apply(t, thisArg, args) {
        if (args.length) args[0] = strip(args[0]);
        return Reflect.apply(t, thisArg, args);
      },
    }));
  }

  // 2. AsyncFunction / GeneratorFunction 不是全局绑定。
  //    在 window 上 defineProperty 只会多出一个 'AsyncFunction' in window === true 的指纹，
  //    而 (async () => {}).constructor 拿的是内建对象，照样绕过你。
  try { wrapCtor(Object.getPrototypeOf(async function () {}).constructor); } catch (e) {}
  try { wrapCtor(Object.getPrototypeOf(function* () {}).constructor); } catch (e) {}
  try { wrapCtor(Object.getPrototypeOf(async function* () {}).constructor); } catch (e) {}

  // 3. 定时器
  function debuggerOnly(fn) {
    let src = '';
    try { src = Function.prototype.toString.call(fn); } catch (e) { return false; }
    if (src.indexOf('debugger') === -1) return false;

    const open = src.indexOf('{');
    const close = src.lastIndexOf('}');
    const body = (open >= 0 && close > open ? src.slice(open + 1, close) : src)
      .replace(STRIP, '')
      .replace(/[\s;]/g, '');

    return body.length === 0;
  }

  ['setTimeout', 'setInterval'].forEach((name) => {
    const real = window[name];
    if (typeof real !== 'function') return;

    define(window, name, new Proxy(real, {
      apply(t, thisArg, args) {
        if (!args.length) return Reflect.apply(t, thisArg, args);

        if (typeof args[0] === 'string') {
          args[0] = strip(args[0]);
          return Reflect.apply(t, thisArg, args);
        }

        if (cfg.dropDebuggerOnlyTimers && typeof args[0] === 'function' && debuggerOnly(args[0])) {
          // 真的挂一个空定时器，返回合法 id；直接 return 0 会让页面的 clearTimeout 对不上
          return Reflect.apply(t, thisArg, [hide(function () {}), 0]);
        }

        return Reflect.apply(t, thisArg, args);
      },
    }));
  });

  // 4. 尺寸差检测：停靠 DevTools 会缩小 innerWidth，outer 不变，差值变大
  if (cfg.fixSizeCheck) {
    const pin = (name, get) => {
      const d = descriptor(window, name);
      if (d && !d.configurable) return; // 有的环境里是只读 accessor

      try {
        Object.defineProperty(window, name, { get: hide(get), configurable: true });
      } catch (e) {}
    };

    pin('outerWidth', function () { return window.innerWidth + cfg.outerOffset; });
    pin('outerHeight', function () { return window.innerHeight + cfg.outerOffset; });
  }

  // 5. 右键/选中：让 preventDefault 失效
  if (cfg.allowRightClick) {
    const realPrevent = Event.prototype.preventDefault;

    define(Event.prototype, 'preventDefault', hide(function preventDefault() {
      const type = this && this.type;
      if (type === 'contextmenu' || type === 'selectstart') return;
      return realPrevent.call(this);
    }));
  }
})();
