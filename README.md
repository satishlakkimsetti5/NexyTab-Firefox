<img src="icons/nexytab.svg" width="96" alt="NexyTab mint tab icon">

# NexyTab 6.0.1 for Firefox

NexyTab rotates tabs in one Firefox window from a compact media-player panel. Set a whole-second interval from 1 to 3,600, choose sequential or shuffle playback, and press Play. Use the toolbar buttons to reload the current tab or all tabs in the rotation window. Use **Settings → Rotation window** to switch windows or **Open dashboard** for a larger view with the upcoming queue and full screen.

Install [NexyTab from Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/nexytab/) (Firefox 128 or later).

![NexyTab 6.0 popup in Firefox](docs/popup.png)

## Rotation and memory

- Skip pinned or audible tabs, exclude hostnames and their subdomains, or select a playlist of exact URLs. These choices filter rotation. With fewer than two eligible tabs, playback waits and continues as eligible tabs appear.
- Shuffle previews one rolling order. Each lap visits the eligible tabs once and does not immediately repeat the tab that just played. Opening, closing or moving tabs updates the queue.
- Smart Preloading targets up to `min(available upcoming, max(1, 12 - intervalSeconds))` upcoming tabs, using the main interval. At 1 second, it targets 11 upcoming plus the active tab. At 2 seconds it targets 10 upcoming plus active. At 11 seconds and above, it targets one upcoming plus active. The extension staggers requests and leaves already-awake tabs alone.
- Firefox 161.0 restored a discarded HTTP background tab using `tabs.reload()` without activating it in the local test. `tabs.warmup()` left the discarded tab asleep. Preloading is best effort. Approved requests can still take time to load, Firefox can refuse a tab operation, and a tab that stays discarded loads when selected. A one-second interval is a scheduling target. Firefox can delay background or minimized work.
- **Tab Sleeping is off by default.** While playing with it enabled, NexyTab attempts to discard background tabs in the selected window outside the rolling preload queue. **Sites excluded from Tab Sleeping** protects the listed domains and their subdomains from NexyTab’s discards, independently of the rotation exclusions. Firefox can still manage its own memory. **Unsaved edits and audio can be lost on other tabs**, including skipped, pinned, and audible tabs. Turning Tab Sleeping off stops new discard requests.
- Upgrades preserve the saved rotation interval. Tab Sleeping requires fresh opt-in because its scope expands in 6.0.

## Playback and settings

- Playback continues through website interaction and manual tab navigation. Use the player’s Pause button or its keyboard shortcut to stop rotation.
- Define playlists and exact-URL timing rules in Settings. Per-tab rotation time overrides the main interval. Independent auto-reload rules are staggered and operate in the selected window while rotation is paused. They may wake sleeping tabs.
- Settings offers dark, light, AMOLED, and system themes along with local JSON import, export, and reset. Exported settings can contain URLs you entered.
- Restart recovery is opt-in. It restores a playing session in Firefox’s last focused normal window after startup. It does not resurrect numeric window or tab identifiers from the last browser session. Pausing rotation clears recovery.
- Default keyboard shortcuts are Alt+Shift+P, Alt+Shift+Left, and Alt+Shift+Right. Firefox lets you change them under Manage Extension Shortcuts.

## Privacy

NexyTab runs locally. It has no tracking, activity log, ads, account, or runtime dependencies. Firefox's tabs permission exposes tab URLs and properties for rotation. NexyTab does not request website access or inject scripts into web pages. Preferences and the optional recovery flag use local storage. Temporary queue and scheduling state use session storage.

## Build and test

The extension requires Firefox 128 or later. Use Node.js 22.15 or later for development. Run `npm run lint`, `npm test`, and `npm run package`. The package is an unsigned ZIP in `dist/`. To load source for development, go to `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json`. The CI workflow checks the package and uploads it as a build artifact. Firefox’s distribution channel requires signing for permanent installation.

MIT licensed. See [LICENSE](LICENSE).
