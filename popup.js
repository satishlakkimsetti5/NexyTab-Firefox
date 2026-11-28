import {seconds} from "./model.js";
import {get, send, fillWindows, setTheme} from "./ui.js";

const wide = new URLSearchParams(location.search).has("dashboard");
const view = wide ? "dashboard" : "popup";
const windowField = get("window");
const activeWindow = await browser.windows.getCurrent();
let state;
let requests = Promise.resolve();
let editing = false;
let pendingState = false;
let accessRequest = 0;
let missingSites = [];

if (wide) {
  document.documentElement.classList.add("wide");
  get("dashboard").hidden = false;
}

function render(next) {
  const checkAccess = state?.run.windowId !== next.run.windowId || state?.config.autoPause !== next.config.autoPause
    || state?.config.skipPinned !== next.config.skipPinned;
  state = next;
  const {config, run} = next;
  setTheme(config.theme);
  const play = get("play");
  const label = run.playing ? "Pause" : "Play";
  play.classList.toggle("playing", run.playing);
  play.title = label;
  play.setAttribute("aria-label", label);
  for (const key of ["shuffle", "sleeping"]) get(key).setAttribute("aria-pressed", config[key]);
  for (const key of ["skipPinned", "autoPause"]) get(key).checked = config[key];
  if (!editing && !["interval", "slider"].includes(document.activeElement?.id)) {
    get("interval").value = config.interval;
    get("slider").value = Math.min(60, config.interval);
  }
  const status = run.playing ? (run.due ? "Playing" : "Waiting") : (run.reason === "Ready" ? "Ready" : "Paused");
  const position = next.position || "–";
  const text = status + " · " + position + "/" + next.count;
  if (get("status").textContent !== text) get("status").textContent = text;
  get("status").title = run.reason + " · " + next.count + " eligible tabs";
  if (wide) {
    fillWindows(windowField, next.windows, run.windowId ?? activeWindow.id);
    const queue = JSON.stringify(next.queue);
    if (queue !== get("queue").dataset.queue) {
      get("queue").replaceChildren(...next.queue.map(title => {
        const item = document.createElement("li");
        item.textContent = title;
        return item;
      }));
      get("queue").dataset.queue = queue;
    }
  }
  if (checkAccess) refreshActivityAccess();
}

async function refreshActivityAccess() {
  const pass = ++accessRequest;
  const button = get("activity-access");
  missingSites = [];
  button.hidden = true;
  if (!state?.config.autoPause) return;
  try {
    const sites = await send("activity-access", {windowId: state.run.windowId ?? activeWindow.id});
    if (pass !== accessRequest) return;
    missingSites = sites;
    button.hidden = sites.length === 0;
  } catch (error) {
    if (pass === accessRequest) get("status").textContent = error.message;
  }
}

function update(action, extra = {}) {
  if (action === "state" && pendingState) return requests;
  if (action === "state") pendingState = true;
  requests = requests.then(async () => {
    try {
      const next = await send(action, {...extra, view});
      if (next.run.windowId === null && action === "state") {
        render(await send("window", {windowId: activeWindow.id, view}));
      } else {
        render(next);
      }
    } catch (error) {
      get("status").textContent = error.message;
    } finally {
      if (action === "state") pendingState = false;
    }
  });
  return requests;
}

const patch = config => update("config", {config});
get("play").onclick = () => {
  const windowId = state?.run.windowId ?? activeWindow.id;
  if (state?.run.playing) return update("pause");
  return update("play", {windowId}).then(refreshActivityAccess);
};
get("settings").onclick = () => browser.runtime.openOptionsPage();
get("activity-access").onclick = async () => {
  if (!missingSites.length) return;
  try {
    const granted = await browser.permissions.request({origins: missingSites});
    if (granted) await refreshActivityAccess();
    else get("status").textContent = "Site access declined";
  } catch (error) {
    get("status").textContent = error.message;
  }
};
get("reload-current").onclick = () => update("reload", {windowId: activeWindow.id});
get("reload").onclick = () => update("reload");
for (const key of ["previous", "next", "reload-all"]) {
  get(key).onclick = () => update(key, {windowId: activeWindow.id});
}
get("shuffle").onclick = () => patch({shuffle: !state?.config.shuffle});
get("sleeping").onclick = () => {
  if (state?.config.sleeping) patch({sleeping: false});
  else get("sleep-warning").showModal();
};
get("sleep-warning").onclose = event => {
  if (event.target.returnValue === "enable") patch({sleeping: true});
  event.target.returnValue = "";
};
for (const key of ["skipPinned", "autoPause"]) get(key).onchange = event => patch({[key]: event.target.checked});
get("interval").onchange = event => {
  const value = seconds(event.target.value, state?.config.interval);
  event.target.value = value;
  get("slider").value = Math.min(60, value);
  patch({interval: value});
};
get("slider").oninput = event => {
  editing = true;
  const value = Number(event.target.value);
  get("interval").value = value;
};
get("slider").onchange = () => {
  editing = false;
  patch({interval: Number(get("interval").value)});
};
windowField.onchange = () => update("window", {windowId: Number(windowField.value)});
get("kiosk").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) {
    get("status").textContent = error.message;
  }
};
document.addEventListener("fullscreenchange", () => {
  get("kiosk").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});
browser.runtime.onMessage.addListener(message => {
  if (message.action === "stateChanged") update("state");
});
browser.permissions.onAdded.addListener(refreshActivityAccess);
browser.permissions.onRemoved.addListener(refreshActivityAccess);
await update("state");
