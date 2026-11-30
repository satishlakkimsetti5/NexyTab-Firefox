import {
  awakeTargets, canSleep, eligible, indexTimingRules, nextReloadId, playerState, sequential, settings,
  shuffleUpcoming, tabRecord
} from "./model.js";

const clock = "nexytab-clock";
const newQueue = () => ({queue: [], seen: [], preview: []});
const idle = () => ({windowId: null, playing: false, reason: "Ready", due: 0, order: newQueue(), history: []});
let config;
let timingRules;
let run;
let version = 0;
let maintenance = 0;
let timer;
let ticking = false;
let queuedTick = false;
let expectedActivation;
let windowTabs = [];
let upcoming = [];
let reloads = {};
let writes = Promise.resolve();
let checkpointWrites = Promise.resolve();
let refreshPass = 0;
let pendingDueReset = false;
const awakeAttempts = new Set();
const ignored = promise => promise.catch(() => {});
const reload = tabId => ignored(browser.tabs.reload(tabId));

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

async function removeLegacyWebsiteAccess(savedSettings) {
  const {origins} = await browser.permissions.getAll();
  const sites = origins.filter(origin => /^(https?|\*):/.test(origin) || origin === "<all_urls>");
  if (sites.length && !await browser.permissions.remove({origins: sites})) return;
  await browser.storage.local.set(savedSettings
    ? {websiteAccessRemoved: true, settings: config}
    : {websiteAccessRemoved: true});
}

const ready = (async () => {
  const saved = await browser.storage.local.get(["settings", "rotationTime", "websiteAccessRemoved"]);
  config = settings(saved.settings ?? {interval: saved.rotationTime});
  timingRules = indexTimingRules(config.rules);
  if (!saved.websiteAccessRemoved) await ignored(removeLegacyWebsiteAccess(saved.settings));
  const session = await browser.storage.session.get(["run", "reloads"]);
  run = session.run ?? idle();
  reloads = session.reloads ?? {};
  if (run.windowId !== null) {
    try {
      windowTabs = await queryWindowTabs(run.windowId);
      await browser.windows.get(run.windowId);
    } catch {
      windowTabs = [];
      run = idle();
    }
    reconcile(false);
    await saveSession();
  }
  arm();
})();

function arm() {
  clearTimeout(timer);
  const nextReload = nextReloadId(reloads);
  const reloadDue = nextReload === null ? Infinity : reloads[nextReload].due;
  const rotationDue = run.playing && run.due ? run.due : Infinity;
  const due = Math.min(reloadDue, rotationDue);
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
}

function interval(tab) {
  return timingRules.get(tab?.url)?.dwell || config.interval;
}

function syncReloads() {
  const jobs = {};
  let stagger = 0;
  for (const tab of windowTabs) {
    const period = timingRules.get(tab.url)?.reload;
    if (!period) continue;
    const existing = reloads[tab.id];
    jobs[tab.id] = existing?.period === period && existing.url === tab.url ? existing
      : {url: tab.url, period, due: Date.now() + period * 1000 + stagger++ * 350};
  }
  reloads = jobs;
}

function maintain() {
  const pass = ++maintenance;
  const generation = version;
  const windowId = run.windowId;
  const targets = awakeTargets(upcoming, config.interval, config.preload);
  for (const id of awakeAttempts) if (!targets.includes(id)) awakeAttempts.delete(id);
  const jobs = targets.filter(id => !awakeAttempts.has(id) && windowTabs.some(tab => tab.id === id && tab.discarded));
  if (config.sleeping) {
    for (const tab of windowTabs) if (canSleep(tab, config, targets)) jobs.push(tab.id);
  }
  const valid = () => pass === maintenance && generation === version && run.playing;
  let jobIndex = 0;
  const step = async () => {
    if (!valid() || jobIndex >= jobs.length) return;
    const id = jobs[jobIndex++];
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
    if (valid() && jobIndex < jobs.length) setTimeout(() => ignored(step()), 55);
  };
  if (run.playing && jobs.length) setTimeout(() => ignored(step()), 25);
}

async function refresh(generation, resetDue = false) {
  if (generation !== version) return;
  const pass = ++refreshPass;
  const windowId = run.windowId;
  if (windowId === null) return;
  pendingDueReset ||= resetDue;
  const tabs = await queryWindowTabs(windowId).catch(() => []);
  if (generation !== version || pass !== refreshPass) return;
  windowTabs = tabs;
  reconcile(pendingDueReset);
  pendingDueReset = false;
  arm();
  await saveSession();
}

function reconcile(resetDue) {
  plan();
  syncReloads();
  if (run.playing) {
    if (!upcoming.length) run.due = 0;
    else if (resetDue || !run.due) run.due = Date.now() + interval(current()) * 1000;
    maintain();
  }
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

async function activate(id, windowId, generation) {
  const tab = await browser.tabs.get(id).catch(() => null);
  if (!tab || tab.windowId !== windowId || version !== generation) return false;
  if (tab.active) return true;
  const marker = {id, windowId};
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
          && generation === version && config.shuffle) {
        run.history = [...run.history.slice(-99), active.id];
      }
      if (generation !== version) return;
      await refresh(generation, true);
    }
    const now = Date.now();
    const key = nextReloadId(reloads, now);
    if (key !== null) {
      const job = reloads[key];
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
  if (view === "settings") return {config, run: {windowId: run.windowId}, windows};
  const {count, position} = playerState(config, run, windowTabs);
  return {
    config, run, upcoming, windows, tabs: windowTabs, count, position
  };
}

async function request(message, sender) {
  await ready;
  if (sender.tab && !sender.url?.startsWith(browser.runtime.getURL(""))) return;
  switch (message.action) {
    case "play": {
      const window = await browser.windows.get(message.windowId ?? run.windowId);
      if (window.type !== "normal") throw new Error("Select a normal Firefox window.");
      const generation = ++version;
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
      const rulesChanged = JSON.stringify(config.rules) !== JSON.stringify(previous.rules);
      if (rulesChanged) timingRules = indexTimingRules(config.rules);
      if (message.replace) await pause("Settings changed");
      if (config.shuffle !== previous.shuffle || config.playlist !== previous.playlist) {
        run.order = newQueue();
        run.history = [];
      }
      const generation = ++version;
      await browser.storage.local.set({settings: config});
      await refresh(generation, config.interval !== previous.interval || rulesChanged);
      if (config.recover !== previous.recover) await checkpoint();
      break;
    }
    case "next":
    case "previous": {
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
        else if (config.shuffle && !previous) run.history = [...run.history.slice(-99), active.id];
        await refresh(generation, true);
      }
      break;
    }
    case "reload": {
      const windowId = message.windowId ?? run.windowId;
      if (windowId === null) break;
      const [tab] = await browser.tabs.query({windowId, active: true});
      if (tab) await reload(tab.id);
      break;
    }
    case "reload-all": {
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

function changed(windowId, resetDue = false) {
  return ready.then(() => {
    if (windowId === run.windowId) return refresh(version, resetDue);
  });
}

browser.runtime.onMessage.addListener((message, sender) =>
  request(message, sender).catch(error => ({error: error.message})));
browser.alarms.onAlarm.addListener(alarm => { if (alarm.name === clock) ignored(tick()); });
browser.tabs.onActivated.addListener(({tabId, windowId}) => {
  if (expectedActivation?.id === tabId && expectedActivation.windowId === windowId) {
    expectedActivation = undefined;
    return;
  }
  ignored(changed(windowId, true));
});
browser.tabs.onCreated.addListener(tab => ignored(changed(tab.windowId)));
browser.tabs.onRemoved.addListener((id, info) => {
  awakeAttempts.delete(id);
  if (!info.isWindowClosing) ignored(changed(info.windowId));
});
browser.tabs.onMoved.addListener((id, info) => ignored(changed(info.windowId)));
browser.tabs.onAttached.addListener((id, info) => ignored(changed(info.newWindowId)));
browser.tabs.onDetached.addListener((id, info) => ignored(changed(info.oldWindowId)));
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if ("url" in change || "pinned" in change || "audible" in change || "hidden" in change) {
    ignored(changed(tab.windowId, "url" in change && tab.active));
  }
});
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

browser.runtime.onInstalled.addListener(() => ignored(browser.alarms.clear("tabRotationAlarm")));
