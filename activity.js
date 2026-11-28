(() => {
  if (globalThis.nexyTabActivityInstalled) return;
  globalThis.nexyTabActivityInstalled = true;
  let lastSignal = -Infinity;
  const signal = event => {
    if (!event.isTrusted || document.visibilityState !== "visible") return;
    const now = performance.now();
    if (now - lastSignal < 150) return;
    lastSignal = now;
    browser.runtime.sendMessage({action: "activity"}).catch(() => {});
  };
  for (const type of ["pointerdown", "click", "wheel", "keydown", "touchmove"]) {
    window.addEventListener(type, signal, {capture: true, passive: true});
  }
})();
