import {readFileSync} from "node:fs";

export const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
export const extensionFiles = [
  "manifest.json", "LICENSE", "background.html", "background.js", "activity.js", "model.js",
  "ui.js", "popup.html", "popup.css", "popup.js", "settings.html", "settings.css", "settings.js",
  manifest.action.default_icon, ...Object.values(manifest.icons)
];
