import assert from "node:assert/strict";
import test from "node:test";

test("restoring a waiting session reconciles current tabs and reload rules", async t => {
  let onMessage;
  let saved;
  const event = {addListener() {}};
  const run = {playing: true, windowId: 4, due: 0, history: [], order: {queue: [], seen: [], preview: []}};
  const url = "https://example.com/";
  const tabs = [{id: 1, index: 0, active: true, url}, {id: 2, index: 1, url: "about:blank"}];
  globalThis.browser = {
    runtime: {onMessage: {addListener(fn) { onMessage = fn; }}, onInstalled: event, onStartup: event,
      sendMessage: async () => {}},
    storage: {
      local: {get: async () => ({websiteAccessRemoved: true, settings: {rules: [{url, reload: 60}]}})},
      session: {get: async () => ({run, reloads: {9: {due: Date.now() + 60000}}}), set: async data => { saved = data; }}
    },
    tabs: {query: async () => tabs, onActivated: event, onCreated: event, onRemoved: event, onMoved: event,
      onAttached: event, onDetached: event, onUpdated: event},
    windows: {get: async () => ({id: 4}), onRemoved: event},
    alarms: {create() {}, clear: async () => true, onAlarm: event},
    commands: {onCommand: event}
  };
  t.mock.timers.enable({apis: ["setTimeout"]});
  t.after(() => { delete globalThis.browser; });
  await import("../background.js");
  const state = await onMessage({action: "state", view: "popup"}, {});
  assert.ok(state.run.due > Date.now());
  assert.deepEqual(Object.keys(saved.reloads), ["1"]);
});
