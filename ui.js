export const get = id => document.getElementById(id);

export async function send(action, extra = {}) {
  const response = await browser.runtime.sendMessage({action, ...extra});
  if (response?.error) throw new Error(response.error);
  return response;
}

export function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
}

export function fillWindows(select, windows, selected) {
  const options = windows.map((window, index) => [window.id, window.title || "Window " + (index + 1)]);
  const serialized = JSON.stringify(options);
  if (select.dataset.options !== serialized) {
    select.replaceChildren(...options.map(([id, title]) => new Option(title, id)));
    select.dataset.options = serialized;
  }
  select.value = selected;
}
