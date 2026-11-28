import {defaults, settings} from "./model.js";
import {get, send as sendMessage, fillWindows, setTheme} from "./ui.js";

const booleanFields = Object.keys(defaults).filter(key => typeof defaults[key] === "boolean");
const allSites = ["http://*/*", "https://*/*"];
const send = (action, extra) => sendMessage(action, {...extra, view: "settings"});
const activeWindow = await browser.windows.getCurrent();
let state;

function report(message) {
  get("status").textContent = message;
}

function lines(text) {
  return text.split("\n").map(line => line.trim()).filter(Boolean);
}

function readPlaylists() {
  const lists = new Map();
  for (const line of lines(get("playlists").value)) {
    const delimiter = line.indexOf("|");
    if (delimiter < 1) continue;
    const name = line.slice(0, delimiter).trim();
    const url = line.slice(delimiter + 1).trim();
    if (!lists.has(name)) lists.set(name, []);
    if (url) lists.get(name).push(url);
  }
  return [...lists].map(([name, urls]) => ({name, urls}));
}

function showPlaylists(selected) {
  get("playlist").replaceChildren(new Option("All eligible tabs", ""), ...readPlaylists()
    .map(list => new Option(list.name, list.name)));
  get("playlist").value = selected;
  if (get("playlist").selectedIndex === -1) get("playlist").value = "";
}

function showOrigins(origins) {
  get("origins").replaceChildren(...origins.map(origin => {
    const row = document.createElement("div");
    row.textContent = origin;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove access";
    remove.setAttribute("aria-label", "Remove access to " + origin);
    remove.onclick = () => perform(async () => {
      await browser.permissions.remove({origins: [origin]});
      showOrigins((await send("state")).origins);
      report("Site access updated.");
    });
    row.append(remove);
    return row;
  }));
}

function render(next) {
  state = next;
  const {config, windows, run, origins} = next;
  setTheme(config.theme);
  fillWindows(get("window"), windows, run.windowId ?? activeWindow.id);
  for (const key of booleanFields) get(key).checked = config[key];
  get("interval").value = config.interval;
  get("theme").value = config.theme;
  get("exclude").value = config.exclude.join("\n");
  get("sleepExclude").value = config.sleepExclude.join("\n");
  get("playlists").value = config.playlists.flatMap(list =>
    (list.urls.length ? list.urls : [""]).map(url => list.name + " | " + url)).join("\n");
  get("rules").value = config.rules.map(rule => [rule.url, rule.dwell, rule.reload].join(" | ")).join("\n");
  showPlaylists(config.playlist);
  showOrigins(origins);
}

async function perform(callback) {
  try { await callback(); } catch (error) { report(error.message); }
}

async function replace(config) {
  if (config.sleeping && !state?.config.sleeping
      && !window.confirm("Tab Sleeping can discard background tabs and interrupt audio or unsaved work. Enable it?")) return;
  render(await send("config", {replace: true, config}));
  report("Settings saved.");
}

get("options").onsubmit = event => {
  event.preventDefault();
  perform(async () => {
    const config = Object.fromEntries(booleanFields.map(key => [key, get(key).checked]));
    const rules = lines(get("rules").value).map(line => {
      const [url, dwell, reload] = line.split("|").map(part => part.trim());
      return {url, dwell, reload};
    });
    await replace(settings({
      ...config, interval: get("interval").value, theme: get("theme").value,
      exclude: lines(get("exclude").value), sleepExclude: lines(get("sleepExclude").value),
      playlists: readPlaylists(), playlist: get("playlist").value, rules
    }));
  });
};

get("window").onchange = () => perform(async () => {
  state = await send("window", {windowId: Number(get("window").value)});
  report("Rotation window selected.");
});
get("playlists").oninput = () => showPlaylists(get("playlist").value);

async function grant(origins) {
  const granted = await browser.permissions.request({origins});
  showOrigins((await send("state")).origins);
  report(granted ? "Site access granted." : "Site access declined.");
}

get("grant").onclick = () => perform(async () => {
  const url = new URL(get("origin").value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Enter an HTTP or HTTPS site.");
  await grant([url.protocol + "//" + url.hostname + "/*"]);
});
get("grant-all").onclick = () => perform(() => grant(allSites));
get("export").onclick = () => perform(async () => {
  const {config} = await send("state");
  const url = URL.createObjectURL(new Blob([JSON.stringify({schema: 1, settings: config}, null, 2)],
    {type: "application/json"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "nexytab-settings.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  report("Settings exported.");
});
get("import").onclick = () => get("file").click();
get("file").onchange = () => perform(async () => {
  const file = get("file").files[0];
  get("file").value = "";
  if (!file) return;
  if (file.size > 1024 * 1024) throw new Error("Settings files must be smaller than 1 MB.");
  const data = JSON.parse(await file.text());
  if (data?.schema !== 1 || !data.settings || typeof data.settings !== "object" || Array.isArray(data.settings)) {
    throw new Error("Choose a NexyTab settings export.");
  }
  await replace(settings(data.settings));
});
get("reset").onclick = () => {
  if (window.confirm("Reset all NexyTab settings?")) perform(() => replace(defaults));
};
await perform(async () => {
  render(await send("state"));
  for (const command of await browser.commands.getAll()) {
    const item = document.createElement("li");
    item.textContent = command.description + " · " + (command.shortcut || "Unassigned");
    get("shortcuts").append(item);
  }
});
