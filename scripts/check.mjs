import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {extensionFiles, manifest} from "./files.mjs";

assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, JSON.parse(readFileSync("package.json", "utf8")).version);
const references = [manifest.background.page, manifest.action.default_popup, manifest.options_ui.page];
for (const [size, file] of Object.entries(manifest.icons)) {
  const data = readFileSync(file);
  assert.equal(data.subarray(1, 4).toString(), "PNG");
  assert.equal(data.readUInt32BE(16), Number(size));
  assert.equal(data.readUInt32BE(20), Number(size));
}
for (const file of extensionFiles) {
  const contents = readFileSync(file);
  if (file.endsWith(".js")) {
    execFileSync(process.execPath, ["--check", file], {stdio: "inherit"});
    for (const match of contents.toString().matchAll(/from "\.\/([^"]+)"/g)) references.push(match[1]);
  } else if (file.endsWith(".html")) {
    for (const match of contents.toString().matchAll(/(?:src|href)="([^"?]+)(?:\?[^"]*)?"/g)) references.push(match[1]);
  }
}
for (const path of references) assert(extensionFiles.includes(path), "Missing package resource " + path);
console.log("Syntax, manifest, linked resources and icon dimensions passed.");
