import test from "node:test";
import assert from "node:assert/strict";
import {
  activitySites, awakeTargets, canSleep, eligible, playerState, pruneReloadMarkers, seconds, sequential, settings,
  shuffleUpcoming, tabRecord
} from "../model.js";

test("seconds are whole numbers from 1 to 3600 inclusive", () => {
  assert.equal(seconds("1"), 1);
  assert.equal(seconds(3600), 3600);
  for (const invalid of [0, 3601, 2.5, NaN, Infinity, "2s", "", null]) {
    assert.equal(seconds(invalid, 5), 5);
  }
});

test("Auto-pause defaults to off and preserves a saved choice", () => {
  assert.equal(settings().autoPause, false);
  assert.equal(settings({interval: 8}).autoPause, false);
  assert.equal(settings({autoPause: true}).autoPause, true);
  assert.equal(settings({autoPause: false}).autoPause, false);
});

test("rotation filters explicit exclusions and exact playlist URLs", () => {
  const tabs = [
    {id: 1, index: 0, pinned: true, url: "https://yes.example/"},
    {id: 2, index: 1, audible: true, url: "https://yes.example/"},
    {id: 3, index: 2, url: "https://sub.no.example/"},
    {id: 4, index: 3, url: "https://notno.example/"},
    {id: 5, index: 4, url: "about:home"}
  ];
  const config = settings({skipPinned: true, skipAudible: true, exclude: ["No.Example"]});
  assert.deepEqual(eligible(tabs, config).map(tab => tab.id), [4, 5]);
  const playlist = settings({...config, playlist: "Work", playlists: [{name: "Work", urls: ["about:home"]}]});
  assert.deepEqual(eligible(tabs, playlist).map(tab => tab.id), [5]);
});

test("sequential traversal wraps from excluded active tabs in both directions", () => {
  const tabs = [{id: 1, index: 0}, {id: 3, index: 2}, {id: 4, index: 3}];
  assert.deepEqual(sequential(tabs, {id: 2, index: 1}), [3, 4, 1]);
  assert.deepEqual(sequential(tabs, {id: 2, index: 1}, -1), [1, 4, 3]);
  assert.deepEqual(sequential(tabs, tabs[2]), [1, 3]);
});

test("sleep exclusions protect sites and subdomains independently of rotation filters", () => {
  const config = settings({
    sleeping: true, skipPinned: true, exclude: ["rotate.example"],
    sleepExclude: ["HTTPS://KEEP.EXAMPLE./path", "keep.example", "bad host"]
  });
  assert.deepEqual(config.sleepExclude, ["keep.example"]);
  assert.deepEqual(settings().sleepExclude, []);
  const protectedTab = {id: 1, index: 0, url: "https://sub.keep.example/"};
  const rotationOnly = {id: 2, index: 1, url: "https://rotate.example/"};
  const similarHost = {id: 3, index: 2, url: "https://fakekeep.example/", audible: true, pinned: true};
  assert.deepEqual(eligible([protectedTab, rotationOnly, similarHost], config), [protectedTab]);
  assert.equal(canSleep(protectedTab, config, []), false);
  assert.equal(canSleep(rotationOnly, config, []), true);
  assert.equal(canSleep(similarHost, config, []), true);
  assert.equal(canSleep(similarHost, config, [similarHost.id]), false);
  assert.equal(canSleep({...similarHost, active: true}, config, []), false);
  assert.equal(canSleep(similarHost, settings(), []), false);
});

test("shuffle keeps a stable preview across laps and reconciles tab changes", () => {
  const state = {queue: [], seen: [], preview: []};
  let ids = [1, 2, 3, 4, 5];
  let active = 1;
  const random = () => 0.1;
  const initial = shuffleUpcoming(ids, active, state, random);
  assert.deepEqual(shuffleUpcoming(ids, active, state, random), initial);
  for (let turn = 0; turn < 30; turn++) {
    const queue = shuffleUpcoming(ids, active, state, random);
    assert.equal(new Set(queue).size, ids.length - 1);
    assert(!queue.includes(active));
    const destination = queue[0];
    assert.equal(shuffleUpcoming(ids, destination, state, random)[0], queue[1]);
    active = destination;
  }
  ids = ids.filter(id => id !== 4).concat(9);
  const changed = shuffleUpcoming(ids, active, state, random);
  assert(!changed.includes(4));
  assert(changed.includes(9));
});

test("preloading leaves room for the active tab and respects a short queue", () => {
  const queue = Array.from({length: 15}, (_, index) => index + 1);
  for (const [interval, amount] of [[1, 11], [2, 10], [11, 1], [3600, 1]]) {
    assert.deepEqual(awakeTargets(queue, interval, true), queue.slice(0, amount));
  }
  assert.deepEqual(awakeTargets([1], 1, true), [1]);
  assert.deepEqual(awakeTargets([], 1, true), []);
  assert.deepEqual(awakeTargets(queue, 1, false), []);
});

test("reload marker cleanup retains live markers and finds the next expiry", () => {
  const markers = new Map([[1, 500], [2, 800], [3, 400], [4, 650]]);
  assert.equal(pruneReloadMarkers(markers, 500), 650);
  assert.deepEqual([...markers], [[2, 800], [4, 650]]);
  assert.equal(pruneReloadMarkers(markers, 800), Infinity);
  assert.equal(markers.size, 0);
});

test("tab records retain scheduler fields and omit unrelated Firefox metadata", () => {
  const fields = {
    id: 5, index: 3, active: false, discarded: true, pinned: true, audible: true,
    url: "https://example.com/", title: "Example"
  };
  assert.deepEqual(tabRecord({...fields, favIconUrl: "data:image/png;base64,fixture", sharingState: {}}), fields);
});

test("compact player state keeps controls and eligible position without carrying tab or rule data", () => {
  const config = settings({
    interval: 2, shuffle: true, sleeping: true, skipPinned: true, autoPause: false, theme: "system",
    rules: [{url: "https://example.com/", dwell: 18}]
  });
  const run = {playing: true, due: 123, reason: "Playing", windowId: 7, history: [1, 2]};
  const tabs = [{index: 0, pinned: true}, {index: 1}, {index: 2, active: true}];
  assert.deepEqual(playerState(config, run, tabs), {
    config: {interval: 2, shuffle: true, sleeping: true, skipPinned: true, autoPause: false, theme: "system"},
    run: {playing: true, due: 123, reason: "Playing", windowId: 7},
    count: 2, position: 2
  });
});

test("activity access requests only HTTP(S) sites for eligible tabs and the active tab", () => {
  const config = settings({skipPinned: true, exclude: ["skip.example"]});
  const tabs = [
    {index: 0, active: true, pinned: true, url: "https://active.example:8443/path?private=1"},
    {index: 1, url: "http://rotate.example/path"},
    {index: 2, url: "http://rotate.example/other"},
    {index: 3, url: "https://skip.example/"},
    {index: 4, pinned: true, url: "https://pinned.example/"},
    {index: 5, url: "about:home"},
    {index: 6, url: "file:///private"},
    {index: 7}
  ];
  assert.deepEqual(activitySites(tabs, config), ["http://rotate.example/*", "https://active.example/*"]);
});
