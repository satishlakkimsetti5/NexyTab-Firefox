# Changelog

## 6.0.1

- Skip hidden Firefox tabs during rotation.
- Restore rotation and reload schedules from the current tabs, preserve timer resets during overlapping updates, and initialize the rotation window in Settings.
- Add Reload all tabs to the player toolbar beside Reload current tab.

## 6.0.0

- Add whole-second rotation from 1 to 3,600 seconds, explicit window selection, rotation exclusions, and a rolling shuffle queue.
- Stagger Smart Preloading and apply Tab Sleeping outside the awake queue, with a separate list of excluded sites.
- Add session-safe scheduling and opt-in browser restart recovery.
- Remove Auto-pause and website access permissions. Streamline timing-rule lookup and reload scheduling.
- Redesign the player with quick reload and apply the mint tab icon to the toolbar, extension pages, and install assets.
- Add per-tab timing, playlists, themes, settings backup, keyboard shortcuts, and a full-screen dashboard.
- Package Firefox MV3 builds through CI with no runtime dependencies.
