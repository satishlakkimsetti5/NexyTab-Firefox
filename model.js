export const defaults = {
  interval: 5, shuffle: false, sleeping: false, preload: true,
  skipPinned: false, skipAudible: false, autoPause: false,
  exclude: [], sleepExclude: [], playlists: [], playlist: "", rules: [],
  theme: "dark", recover: false
};

export function seconds(value, fallback = 5) {
  if (typeof value !== "string" && typeof value !== "number") return fallback;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= 3600 && Number.isInteger(parsed) ? parsed : fallback;
}

function strings(values) {
  return Array.isArray(values)
    ? [...new Set(values.filter(value => typeof value === "string").map(value => value.trim()).filter(Boolean))]
    : [];
}

export function settings(value = {}) {
  const result = {...defaults};
  for (const [key, fallback] of Object.entries(defaults)) {
    if (typeof fallback === "boolean" && typeof value[key] === "boolean") result[key] = value[key];
  }
  result.interval = seconds(value.interval);
  result.exclude = strings(value.exclude).map(normalizeHost).filter(Boolean);
  result.sleepExclude = [...new Set(strings(value.sleepExclude)
    .map(site => hostname(site.includes("://") ? site : "https://" + site)).filter(Boolean))];
  result.theme = ["dark", "light", "amoled", "system"].includes(value.theme) ? value.theme : "dark";
  if (Array.isArray(value.playlists)) {
    result.playlists = value.playlists.filter(list => typeof list?.name === "string" && list.name.trim())
      .map(list => ({name: list.name.trim(), urls: strings(list.urls)}));
  }
  if (result.playlists.some(list => list.name === value.playlist)) result.playlist = value.playlist;
  if (Array.isArray(value.rules)) {
    result.rules = value.rules.filter(rule => typeof rule?.url === "string" && rule.url.trim())
      .map(rule => ({url: rule.url.trim(), dwell: seconds(rule.dwell, 0), reload: seconds(rule.reload, 0)}));
  }
  return result;
}

function normalizeHost(host) {
  return host.toLowerCase().replace(/\.$/, "");
}

function hostname(url) {
  try { return normalizeHost(new URL(url).hostname); } catch { return ""; }
}

function matchesSite(url, sites) {
  if (!sites.length) return false;
  const host = hostname(url);
  return sites.some(site => host === site || host.endsWith("." + site));
}

export function eligible(tabs, config) {
  const playlist = config.playlists.find(list => list.name === config.playlist);
  return [...tabs].sort((left, right) => left.index - right.index).filter(tab => {
    if ((config.skipPinned && tab.pinned) || (config.skipAudible && tab.audible)) return false;
    if (playlist && !playlist.urls.includes(tab.url)) return false;
    return !matchesSite(tab.url, config.exclude);
  });
}

export function canSleep(tab, config, targets) {
  return config.sleeping && !tab.active && !tab.discarded && !targets.includes(tab.id)
    && !matchesSite(tab.url, config.sleepExclude);
}

export function tabRecord({id, index, active, discarded, pinned, audible, url, title}) {
  return {id, index, active, discarded, pinned, audible, url, title};
}

export function playerState(config, run, tabs) {
  const {interval, shuffle, sleeping, skipPinned, autoPause, theme} = config;
  const {playing, due, reason, windowId} = run;
  const rotationTabs = eligible(tabs, config);
  return {
    config: {interval, shuffle, sleeping, skipPinned, autoPause, theme},
    run: {playing, due, reason, windowId},
    count: rotationTabs.length,
    position: rotationTabs.findIndex(tab => tab.active) + 1
  };
}

export function activitySite(url) {
  try {
    const address = new URL(url);
    if (address.protocol === "http:" || address.protocol === "https:") {
      return address.protocol + "//" + address.hostname + "/*";
    }
  } catch {
    return null;
  }
  return null;
}

export function activitySites(tabs, config) {
  const candidates = new Set(eligible(tabs, config));
  const active = tabs.find(tab => tab.active);
  if (active) candidates.add(active);
  const sites = new Set();
  for (const {url} of candidates) {
    const site = activitySite(url);
    if (site) sites.add(site);
  }
  return [...sites];
}

export function pruneReloadMarkers(markers, now) {
  let nextExpiry = Infinity;
  for (const [id, expiry] of markers) {
    if (expiry <= now) markers.delete(id);
    else nextExpiry = Math.min(nextExpiry, expiry);
  }
  return nextExpiry;
}

export function sequential(tabs, active, direction = 1) {
  const ordered = direction === 1 ? tabs : [...tabs].reverse();
  const start = ordered.findIndex(tab => direction * (tab.index - active.index) > 0);
  const pivot = Math.max(0, start);
  return [...ordered.slice(pivot), ...ordered.slice(0, pivot)]
    .filter(tab => tab.id !== active.id).map(tab => tab.id);
}

function shuffled(ids, random) {
  const result = [...ids];
  for (let index = result.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

export function shuffleUpcoming(ids, activeId, state, random = Math.random) {
  const candidates = ids.filter(id => id !== activeId);
  const seen = new Set([...state.seen, activeId]);
  let queue = state.queue.filter(id => candidates.includes(id) && !seen.has(id));
  queue.push(...shuffled(candidates.filter(id => !seen.has(id) && !queue.includes(id)), random));
  if (!queue.length) {
    seen.clear();
    seen.add(activeId);
    queue = state.preview.filter(id => candidates.includes(id));
    queue.push(...shuffled(candidates.filter(id => !queue.includes(id)), random));
    state.preview = [];
  }
  state.queue = queue;
  state.seen = [...seen].filter(id => ids.includes(id));
  const remaining = candidates.filter(id => !queue.includes(id));
  state.preview = state.preview.filter(id => remaining.includes(id));
  state.preview.push(...shuffled(remaining.filter(id => !state.preview.includes(id)), random));
  return [...queue, ...state.preview];
}

export function preloadCount(available, interval) {
  return Math.min(available, Math.max(1, 12 - interval));
}

export function awakeTargets(upcoming, interval, preload) {
  return preload ? upcoming.slice(0, preloadCount(upcoming.length, interval)) : [];
}
