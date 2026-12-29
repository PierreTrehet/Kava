# Windows interface review

This historical review covers the React interface rendered in Edge on December 21–22, 2026 (UTC) for the 0.2.0 release. It used the `codex/kava-maintenance` branch. Native installation checks are recorded separately in the [engineering review](docs/product-review.md). For newer views, see [the current Windows library](docs/images/en/windows.png) and [player](docs/images/en/player.png).

[Transfers](docs/images/en/downloads.png) · [Expert selection](docs/images/en/expert.png) · [Library](docs/images/en/library.png) · [Collapsed sidebar](docs/images/en/compact.png) · [Now playing](docs/images/en/now-playing.png) · [Video](docs/images/en/video.png) · [Media picker](docs/images/en/picker.png) · [Conversion](docs/images/en/conversion.png)

## Compact layout

The local design and interactive comparison covered 17 before-and-after pairs at matching dimensions. Working files stayed outside Git. The second pass addressed density, wordmark contrast, window sizing and control availability.

The measurements below use the same content, a French locale in Edge, a 1487 × 1058 viewport and 100% scaling. Both layouts included the 26 px demo banner. The linked English examples illustrate the interface. They are separate from the measurement captures.

| Element | Earlier layout | Compact layout |
| --- | --- | --- |
| Expanded navigation | 297 px | 242 px, original logo with CSS contrast adjustment |
| Collapsed navigation | 80 px | 65 px, creation actions still available |
| Link field | 1125 × 58 px | 613 × 40 px, batch and catalog actions on the same row |
| Recent items | 5 covers at 213 px | 7 covers at 157 px with the next row visible |
| Card selection | 30 px | 18 px mark inside a 34 px target |
| Persistent player | 126 px high, 56 px play button | 86 px high, 42 px play button |

![Library in the earlier English demo with cover art, resume cards and player](docs/images/en/library.png)

The original leaf and wordmark SVGs were preserved. The layout used the cream background, forest green navigation, Manrope type, yellow playback controls and hibiscus artwork. Covers and video frames kept their aspect ratios. See the [sample credits](docs/product-review.md#source-tests).

## Scenarios and regression criteria

| Area | Acceptance check | Evidence or reproduction |
| --- | --- | --- |
| Source catalog | Each of four counters filters the catalog. Local successes have their own filter. A profile and an individual post from the same service can have different status. Valid observations survive reopening. | `scripts/platforms-ui.mjs` |
| Transfers | A row opens details and its menu shows actions. Queue and details agree on failures and attempts. Batch input identifies lines to fix. | Transfer menu, details, completed state and batch screenshots |
| Organization | A playlist can be populated at creation. Folder creation shows paths by media type. Keyboard and cancellation work. | `scripts/library-smoke.mjs` |
| Playback | The current item remains visible in the queue. The preview player moves, resizes and can appear when the window shrinks. Conversion and selection remain usable while playback continues. | `scripts/mini-player.test.mjs`, `scripts/conversion-ui.mjs` |
| Conversion picker | Accent-insensitive search combines with playlist, folder, source and type. Counts update, empty results reset in one action, and keyboard navigation reaches rows outside the viewport. | `scripts/conversion-ui.mjs` |
| Conversion editor | Changing media restores selection filters. Audio extraction opens track and bitrate choices. Silent files cannot start extraction. The player opens the actual output. | `scripts/conversion-ui.mjs` |
| Selection menus | Check cream surfaces, green selection state, long text and keyboard access. The first Escape closes only the open menu. Custom menus depend on browser support. | `scripts/ui-smoke.mjs` |
| Languages | Test labels, dialogs, controls and reading direction on 13 views per language in all ten languages. | `scripts/languages-ui.mjs` |

## Findings

| Priority | Initial problem | Resolution and evidence |
| --- | --- | --- |
| P1 | A failed transfer also appeared as completed. Details obscured conversion failures. | Split states, actionable error messages and independent removal. Filter tests and `download-error.png`. |
| P1 | Focus was lost after restarting a video from zero and Escape no longer closed it. | Restore focus, keep shortcuts non-modal and test after restart in `scripts/video-smoke.mjs`. |
| P2 | The grid sometimes had an extra column and labels touched the player. | Base columns on usable width. Adapt spacing to height. Check 1280 and 1440 px views. |
| P2 | The list header was offset by a scrollbar and checkboxes lingered after a click. | Align scroll containers and distinguish keyboard focus from pointer selection. Compare list, compact and selected rows. |
| P2 | Resume cards had unsuitable proportions. Some source labels were missing or duplicated. Nearly square covers showed bars. | Adjust aspect ratios by mode, use square covers and derive the source from provider and host. Check both navigation widths. |
| P2 | The hibiscus was clipped, the empty player label was truncated and narrow navigation left the page interactive. | Adjust illustration placement, shorten the label, make the background inert and support Escape. Check 420 and 690 px overlays. |
| P2 | On small windows playback controls overlapped and Pause fell below the first visible transfer. | Use a responsive footer and filter selector. Keep a named action on the first row and assert its bottom edge stays above the player. |
| P2 | Group actions wrapped and settings switches changed proportions at intermediate widths. | Let search shrink and keep switches at their intended size. Check 1120 px views. |
| P2 | A manual installer prompt could appear after another update was staged for exit. | Give the exit instruction precedence and exercise the toggle in `scripts/settings-ui.mjs`. |
| P2 | At 1280 × 720 the hibiscus reduced contrast behind Settings. | Darken the green backing behind the command and check the short-height view. |

## Tested coverage

- Expanded, collapsed, resized and restored navigation, including keyboard and double-click behavior.
- Library, favorites, playlists, folders, filters, selection, path confirmation and cancellation. Search, view changes and resume with 5,000 items.
- Standard and expert transfers, batches, duplicates, remote playlist choices and transfer states.
- Real fixture playback, audio tracks, queue reordering, resume, pause, captions, shortcuts, picture-in-picture and full screen.
- Audio and video conversion settings, output paths and history. Ten languages including right-to-left layouts. Simulated update download, verification, rejection, cancellation and progress-window dismissal while work continued.

The review examined 70 captures and local geometry data at 420 × 600, 690 × 620, 780 × 670, 1024 × 660, 1120 × 740, 1280 × 720, 1280 × 800, 1440 × 900, 1487 × 1058 and 1920 × 1024. The recorded paths showed no page overflow, persistent controls outside the viewport, JavaScript exceptions or console errors.

## Scope of the result

The Edge scenarios passed. File operations, window calls and app updates used simulated Tauri commands. Native WebView2 behavior, the Recycle Bin, monitor changes and signed upgrades require separate checks. The captures used 100% scaling. Repeat visual checks at 125% and 150% on Windows when testing those configurations.
