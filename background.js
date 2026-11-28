import {
  activitySite, activitySites, awakeTargets, canSleep, eligible, playerState, pruneReloadMarkers, sequential, settings,
  shuffleUpcoming, tabRecord
} from "./model.js";

const clock = "nexytab-clock";
const scriptId = "nexytab-activity";
const newQueue = () => ({queue: [], seen: [], preview: []});
const idle = () => ({windowId: null, playing: false, reason: "Ready", due: 0, order: newQueue(), history: []});
let config;
let run;
let version = 0;
let maintenance = 0;
let timer;
let reloadMarkerTimer;
let ticking = false;
let queuedTick = false;
let expectedActivation;
let windowTabs = [];
let upcoming = [];
let reloads = {};
let writes = Promise.resolve();
let checkpointWrites = Promise.resolve();
let refreshPass = 0;
const automatedLoads = new Map();
const reloadMarkerLifetime = 30000;
const awakeAttempts = new Set();
const ignored = promise => promise.catch(() => {});

function saveSession() {
  const snapshot = structuredClone({run, reloads});
  ignored(browser.runtime.sendMessage({action: "stateChanged"}));
  writes = writes.catch(() => {}).then(() => browser.storage.session.set(snapshot));
  return writes;
}

function checkpoint() {
  const recoverPlaying = config.recover && run.playing;
  checkpointWrites = checkpointWrites.catch(() => {}).then(() => browser.storage.local.set({recoverPlaying}));
  return checkpointWrites;
}

const ready = (async () => {
  const saved = await browser.storage.local.get(["settings", "rotationTime", "sleepEnabled"]);
  config = settings(saved.settings ?? {interval: saved.rotationTime});
  const session = await browser.storage.session.get(["run", "reloads"]);
  run = session.run ?? idle();
  reloads = session.reloads ?? {};
  if (run.windowId !== null) {
    try {
      windowTabs = await queryWindowTabs(run.windowId);
      await browser.windows.get(run.windowId);
      plan();
    } catch {
      run = idle();
    }
  }
  arm();
})();

function arm() {
  clearTimeout(timer);
  const deadlines = Object.values(reloads).map(job => job.due);
  if (run.playing && run.due) deadlines.push(run.due);
  const due = Math.min(...deadlines);
  if (!Number.isFinite(due)) {
    ignored(browser.alarms.clear(clock));
    return;
  }
  browser.alarms.create(clock, {when: Math.max(Date.now() + 25, due)});
  timer = setTimeout(() => ignored(tick()), Math.max(0, due - Date.now()));
}

function current() {
  return windowTabs.find(tab => tab.active);
}

async function queryWindowTabs(windowId) {
  return (await browser.tabs.query({windowId})).map(tabRecord);
}

function plan() {
  const active = current();
  const tabs = eligible(windowTabs, config);
  upcoming = !active || tabs.length < 2 ? [] : config.shuffle
    ? shuffleUpcoming(tabs.map(tab => tab.id), active.id, run.order)
    : sequential(tabs, active);
  return tabs;
}

function interval(tab) {
  return config.rules.find(rule => rule.url === tab?.url)?.dwell || config.interval;
}

function syncReloads() {
  const jobs = {};
  let stagger = 0;
  for (const tab of windowTabs) {
    const period = config.rules.find(rule => rule.url === tab.url)?.reload;
    if (!period) continue;
    const existing = reloads[tab.id];
    jobs[tab.id] = existing?.period === period && existing.url === tab.url ? existing
      : {url: tab.url, period, due: Date.now() + period * 1000 + stagger++ * 350};
  }
  reloads = jobs;
}

function expireReloadMarkers() {
  reloadMarkerTimer = undefined;
  const now = Date.now();
  const nextExpiry = pruneReloadMarkers(automatedLoads, now);
  if (Number.isFinite(nextExpiry)) {
    reloadMarkerTimer = setTimeout(expireReloadMarkers, nextExpiry - now);
  }
}

function forgetReloadMarker(tabId) {
  if (!automatedLoads.delete(tabId) || automatedLoads.size) return;
  clearTimeout(reloadMarkerTimer);
  reloadMarkerTimer = undefined;
}

function reload(tabId) {
  automatedLoads.set(tabId, Date.now() + reloadMarkerLifetime);
  if (reloadMarkerTimer === undefined) {
    reloadMarkerTimer = setTimeout(expireReloadMarkers, reloadMarkerLifetime);
  }
  return browser.tabs.reload(tabId).catch(() => forgetReloadMarker(tabId));
}

function maintain() {
  const pass = ++maintenance;
  const generation = version;
  const windowId = run.windowId;
  const targets = awakeTargets(upcoming, config.interval, config.preload);
  for (const id of awakeAttempts) if (!targets.includes(id)) awakeAttempts.delete(id);
  const jobs = [...targets.filter(id => windowTabs.some(tab => tab.id === id && tab.discarded) && !awakeAttempts.has(id))];
  if (config.sleeping) {
    jobs.push(...windowTabs.filter(tab => canSleep(tab, config, targets)).map(tab => tab.id));
  }
  const valid = () => pass === maintenance && generation === version && run.playing;
  const step = async () => {
    if (!valid() || !jobs.length) return;
    const id = jobs.shift();
    const tab = await browser.tabs.get(id).catch(() => null);
    if (!valid()) return;
    if (tab?.windowId === windowId && !tab.active) {
      if (targets.includes(id) && tab.discarded) {
        awakeAttempts.add(id);
        await reload(id);
      } else if (canSleep(tab, config, targets)) {
        await ignored(browser.tabs.discard(id));
      }
    }
    if (valid() && jobs.length) setTimeout(() => ignored(step()), 55);
  };
  if (run.playing && jobs.length) setTimeout(() => ignored(step()), 25);
}

async function refresh(generation, resetDue = false) {
  const pass = ++refreshPass;
  const windowId = run.windowId;
  if (windowId === null) return;
  const tabs = await queryWindowTabs(windowId).catch(() => []);
  if (generation !== version || pass !== refreshPass) return;
  windowTabs = tabs;
  plan();
  syncReloads();
  if (run.playing) {
    if (!upcoming.length) run.due = 0;
    else if (resetDue || !run.due) run.due = Date.now() + interval(current()) * 1000;
    maintain();
  }
  arm();
  await saveSession();
}

function pause(reason, preserveRecovery = false) {
  ++version;
  ++maintenance;
  run.playing = false;
  run.due = 0;
  run.reason = reason;
  awakeAttempts.clear();
  arm();
  return preserveRecovery ? saveSession() : Promise.all([saveSession(), checkpoint()]);
}

function interrupt(reason) {
  return run.playing && config.autoPause ? pause(reason) : Promise.resolve();
}

async function activate(id, windowId, generation) {
  const tab = await browser.tabs.get(id).catch(() => null);
  if (!tab || tab.windowId !== windowId || version !== generation) return false;
  if (tab.active) return true;
  const observed = !tab.discarded && tab.status === "complete" && await observe(id);
  if (version !== generation) return false;
  const marker = {id, windowId, observed};
  expectedActivation = marker;
  try {
    await browser.tabs.update(id, {active: true});
    return true;
  } catch {
    if (expectedActivation === marker) expectedActivation = undefined;
    return false;
  } finally {
    setTimeout(() => {
      if (expectedActivation === marker) expectedActivation = undefined;
    }, 500);
  }
}

async function tick() {
  await ready;
  if (ticking) {
    queuedTick = true;
    return;
  }
  ticking = true;
  try {
    const generation = version;
    const windowId = run.windowId;
    if (run.playing && run.due && run.due <= Date.now()) {
      ++maintenance;
      const window = await browser.windows.get(windowId).catch(() => null);
      if (generation !== version) return;
      if (!window) {
        await pause("Window closed");
        return;
      }
      windowTabs = await queryWindowTabs(windowId);
      if (generation !== version) return;
      plan();
      const active = current();
      const next = upcoming[0];
      if (window.state !== "minimized" && next !== undefined && await activate(next, windowId, generation)
          && generation === version) {
        run.history = [...run.history.slice(-99), active.id];
      }
      if (generation !== version) return;
      await refresh(generation, true);
    }
    const now = Date.now();
    const jobEntry = Object.entries(reloads).filter(([, job]) => job.due <= now)
      .sort((left, right) => left[1].due - right[1].due)[0];
    if (jobEntry) {
      const [key, job] = jobEntry;
      const id = Number(key);
      const tab = await browser.tabs.get(id).catch(() => null);
      if (reloads[key] !== job) return;
      if (tab?.windowId === run.windowId && tab.url === job.url) {
        job.due = Date.now() + job.period * 1000;
        for (const other of Object.values(reloads)) {
          if (other !== job && other.due < now + 350) other.due = now + 350;
        }
        await reload(id);
      } else {
        delete reloads[key];
      }
      await saveSession();
    }
  } finally {
    ticking = false;
    arm();
    if (queuedTick) {
      queuedTick = false;
      ignored(tick());
    }
  }
}

async function observe(tabId) {
  if (!config.autoPause || tabId === undefined) return false;
  const results = await browser.scripting.executeScript({
    target: {tabId, allFrames: true}, files: ["activity.js"], injectImmediately: true
  }).catch(() => []);
  return results.some(result => result.frameId === 0 && !result.error);
}

async function missingActivitySites(windowId) {
  if (!config.autoPause || windowId == null) return [];
  const tabs = await queryWindowTabs(windowId).catch(() => []);
  const sites = activitySites(tabs, config);
  if (!sites.length || await browser.permissions.contains({origins: sites})) return [];
  const missing = await Promise.all(sites.map(async origin =>
    (await browser.permissions.contains({origins: [origin]})) ? null : origin));
  return missing.filter(Boolean);
}

async function syncActivity() {
  const granted = (await browser.permissions.getAll()).origins;
  const origins = granted.includes("<all_urls>") ? ["http://*/*", "https://*/*"]
    : granted.filter(origin => /^(https?|\*):/.test(origin));
  const registered = await browser.scripting.getRegisteredContentScripts({ids: [scriptId]});
  if (!config.autoPause || !origins.length) {
    if (registered.length) await browser.scripting.unregisterContentScripts({ids: [scriptId]});
  } else {
    if (registered.length) {
      await browser.scripting.updateContentScripts([{id: scriptId, matches: origins}]);
    } else {
      await browser.scripting.registerContentScripts([{
        id: scriptId, matches: origins, js: ["activity.js"], allFrames: true, runAt: "document_start",
        persistAcrossSessions: true
      }]);
    }
    await observe(current()?.id);
  }
}

async function state(view) {
  if (view === "none") return;
  if (view === "popup") return playerState(config, run, windowTabs);
  const windows = await browser.windows.getAll({windowTypes: ["normal"]});
  if (view === "dashboard") {
    const titles = new Map();
    for (const {id, title} of windowTabs) titles.set(id, title);
    return {
      ...playerState(config, run, windowTabs),
      windows,
      queue: upcoming.map(id => titles.get(id) ?? "Tab")
    };
  }
  const origins = (await browser.permissions.getAll()).origins;
  if (view === "settings") return {config, run: {windowId: run.windowId}, windows, origins};
  const {count, position} = playerState(config, run, windowTabs);
  return {
    config, run, upcoming, windows, tabs: windowTabs, count, position, origins
  };
}

async function request(message, sender) {
  await ready;
  if (message.action === "activity") {
    if (!run.playing || !config.autoPause || !sender.tab?.active || sender.tab.windowId !== run.windowId) return;
    const site = activitySite(sender.url);
    const generation = version;
    if (site && await browser.permissions.contains({origins: [site]}) && generation === version) {
      await interrupt("Page activity");
    }
    return;
  }
  if (sender.tab && !sender.url?.startsWith(browser.runtime.getURL(""))) return;
  switch (message.action) {
    case "activity-access":
      return missingActivitySites(message.windowId ?? run.windowId);
    case "play": {
      const window = await browser.windows.get(message.windowId ?? run.windowId);
      if (window.type !== "normal") throw new Error("Select a normal Firefox window.");
      const generation = ++version;
      if (config.autoPause) {
        const [active] = await browser.tabs.query({windowId: window.id, active: true});
        await observe(active?.id);
        if (generation !== version) break;
      }
      run = {...idle(), windowId: window.id, playing: true, reason: "Playing"};
      const saved = checkpoint();
      await refresh(generation, true);
      await saved;
      break;
    }
    case "pause":
      await pause("Paused manually");
      break;
    case "window": {
      if (run.windowId === message.windowId) break;
      await pause("Window selected");
      run = {...idle(), windowId: message.windowId};
      await refresh(++version);
      break;
    }
    case "config": {
      const previous = config;
      config = settings(message.replace ? message.config : {...config, ...message.config});
      if (message.replace) await pause("Settings changed");
      if (config.shuffle !== previous.shuffle || config.playlist !== previous.playlist) {
        run.order = newQueue();
        run.history = [];
      }
      const generation = ++version;
      await browser.storage.local.set({settings: config});
      await refresh(generation, config.interval !== previous.interval ||
        JSON.stringify(config.rules) !== JSON.stringify(previous.rules));
      if (config.recover !== previous.recover) await checkpoint();
      if (config.autoPause !== previous.autoPause) await queueActivitySync();
      break;
    }
    case "next":
    case "previous": {
      await interrupt("Manual tab control");
      const windowId = run.windowId ?? message.windowId;
      const generation = ++version;
      if (run.windowId === null) run.windowId = windowId;
      await refresh(generation);
      if (generation !== version) break;
      const active = current();
      const tabs = eligible(windowTabs, config);
      const previous = message.action === "previous";
      if (!active || tabs.length < 2) break;
      const prior = previous && config.shuffle
        ? [...run.history].reverse().find(id => id !== active.id && tabs.some(tab => tab.id === id))
        : undefined;
      const id = previous ? prior ?? sequential(tabs, active, -1)[0] : upcoming[0];
      if (await activate(id, windowId, generation) && generation === version) {
        if (prior !== undefined) run.history = run.history.slice(0, run.history.lastIndexOf(prior));
        else if (!previous) run.history = [...run.history.slice(-99), active.id];
        await refresh(generation, true);
      }
      break;
    }
    case "reload": {
      const windowId = message.windowId ?? run.windowId;
      if (windowId === null) break;
      if (windowId === run.windowId) await interrupt("Manual reload");
      const [tab] = await browser.tabs.query({windowId, active: true});
      if (tab) await reload(tab.id);
      break;
    }
    case "reload-all": {
      await interrupt("Manual reload");
      const generation = version;
      const ids = [...windowTabs].sort((left, right) => Number(right.active) - Number(left.active)).map(tab => tab.id);
      const step = async () => {
        if (generation !== version || !ids.length) return;
        const id = ids.shift();
        const tab = await browser.tabs.get(id).catch(() => null);
        if (generation !== version) return;
        if (tab?.windowId === run.windowId) await reload(id);
        if (ids.length) setTimeout(() => ignored(step()), 350);
      };
      ignored(step());
      break;
    }
    case "state": break;
    default: throw new Error("Unknown NexyTab action.");
  }
  return state(message.view);
}

let activitySync = Promise.resolve();
function queueActivitySync() {
  activitySync = activitySync.catch(() => {}).then(syncActivity);
  return activitySync;
}

function changed(windowId, reason, resetDue = false) {
  return ready.then(async () => {
    if (windowId !== run.windowId) return;
    if (reason) await interrupt(reason);
    await refresh(version, resetDue);
  });
}

browser.runtime.onMessage.addListener((message, sender) =>
  request(message, sender).catch(error => ({error: error.message})));
browser.alarms.onAlarm.addListener(alarm => { if (alarm.name === clock) ignored(tick()); });
browser.permissions.onAdded.addListener(() => ignored(ready.then(queueActivitySync)));
browser.permissions.onRemoved.addListener(() => ignored(ready.then(queueActivitySync)));
browser.tabs.onActivated.addListener(({tabId, windowId}) => {
  if (expectedActivation?.id === tabId && expectedActivation.windowId === windowId) {
    const {observed} = expectedActivation;
    expectedActivation = undefined;
    if (!observed) ignored(ready.then(() => observe(tabId)));
    return;
  }
  ignored(changed(windowId, "Tab switched", true).then(() => {
    if (windowId === run.windowId) return observe(tabId);
  }));
});
browser.tabs.onCreated.addListener(tab => ignored(changed(tab.windowId, "Tab opened")));
browser.tabs.onRemoved.addListener((id, info) => {
  forgetReloadMarker(id);
  awakeAttempts.delete(id);
  if (!info.isWindowClosing) ignored(changed(info.windowId, "Tab closed"));
});
browser.tabs.onMoved.addListener((id, info) => ignored(changed(info.windowId, "Tabs reordered")));
browser.tabs.onAttached.addListener((id, info) => ignored(changed(info.newWindowId, "Tab moved between windows")));
browser.tabs.onDetached.addListener((id, info) => ignored(changed(info.oldWindowId, "Tab moved between windows")));
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if ("url" in change || "pinned" in change || "audible" in change || "hidden" in change) {
    ignored(changed(tab.windowId, null, "url" in change && tab.active));
  }
});
browser.windows.onFocusChanged.addListener(windowId => ignored(ready.then(() => {
  if (windowId !== run.windowId && windowId !== browser.windows.WINDOW_ID_NONE) return interrupt("Window switched");
})));
browser.windows.onRemoved.addListener(windowId => ignored(ready.then(async () => {
  if (windowId !== run.windowId) return;
  const generation = version;
  const windows = await browser.windows.getAll({windowTypes: ["normal"]}).catch(() => []);
  if (generation !== version || windowId !== run.windowId) return;
  const preserveRecovery = config.recover && run.playing && !windows.some(window => window.id !== windowId);
  reloads = {};
  windowTabs = [];
  upcoming = [];
  run.windowId = null;
  await pause("Window closed", preserveRecovery);
})));
browser.webNavigation.onCommitted.addListener(event => {
  if (event.frameId !== 0) return;
  const automated = (automatedLoads.get(event.tabId) ?? 0) > Date.now() && event.transitionType === "reload";
  if (event.transitionType === "reload") forgetReloadMarker(event.tabId);
  if (automated) return;
  if (!["typed", "keyword", "keyword_generated", "auto_bookmark"].includes(event.transitionType)
      && !event.transitionQualifiers?.includes("forward_back")
      && !event.transitionQualifiers?.includes("from_address_bar")) return;
  ignored(ready.then(async () => {
    const tab = await browser.tabs.get(event.tabId).catch(() => null);
    if (tab?.active && tab.windowId === run.windowId) await interrupt("Browser navigation");
  }));
});
browser.commands.onCommand.addListener(name => ignored(ready.then(async () => {
  const window = await browser.windows.getLastFocused({windowTypes: ["normal"]});
  const action = name === "toggle" ? (run.playing ? "pause" : "play") : name;
  await request({action, windowId: window.id, view: "none"}, {});
})));
browser.runtime.onStartup.addListener(() => ignored(ready.then(async () => {
  const {recoverPlaying} = await browser.storage.local.get("recoverPlaying");
  if (!config.recover || !recoverPlaying || run.windowId !== null) return;
  const window = await browser.windows.getLastFocused({windowTypes: ["normal"]});
  await request({action: "play", windowId: window.id, view: "none"}, {});
})));

browser.runtime.onInstalled.addListener(() => ignored(ready.then(async () => {
  await browser.alarms.clear("tabRotationAlarm");
  await queueActivitySync();
})));
