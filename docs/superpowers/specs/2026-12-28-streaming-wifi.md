# Local network streaming design

**December 28, 2026 · Historical specification**

This document records the approved design for the first file streaming implementation. See the [original implementation plan](../plans/2026-12-28-streaming-wifi.md) for the protocol and [the current device guide](../../devices.md#stream-from-the-other-device) for whole-library sharing, exclusions and supported public links.

## Approved interaction

In **My devices → Streaming**, each device chooses which tracks and playlists the paired device can play. The owner can change or revoke the selection. The listener browses the available titles in their own library and decides when to play. Opening the library should neither start playback nor save a download.

On connection, the phone library should offer **All**, **On this phone** and **PC only**. Windows should offer the equivalent filters for the PC and phone. Show where each item comes from. Load video thumbnails and cover art on demand, even before playback starts, within the authorized selection.

Prefer a verified local copy. A shared web link or a matching filename alone cannot establish that two items are copies. When the connection ends, remove remote items from the current view and leave the local library immediately usable.

## Why the design used a selection

A one-time send could copy files or hand off the playback queue. Browsing on demand required a catalog that stayed available between requests. Automatically exposing the entire library would have included media the owner had never selected. The first design therefore required an explicit choice of items or playlists.

## Permissions and playback

Keep **Send** and **Access** independent. Streaming alone grants no permission to copy through Kava, synchronize, write or cast directly from the PC to a TV. Files stay on the source device.

Both apps must be reachable on the same private network. Request byte ranges and buffer them in memory. The receiving device’s decoder determines which formats it can play. Preserve search, audio and video filters, the queue and both mini-players. An interruption or revocation must block further reads. Exclude remote playback details from local media exports.

## Transport

Reuse the existing HTTPS connection, per-device authentication and previously verified PC certificate. The phone initiates requests to the PC even when the PC plays a file from the phone. This design requires no public server, additional internet connection or listening port on the phone.

Scope each remote reference to its device and media version. Store the phone’s selection in its private profile. The phone controls when its files are available and when sharing stops. Leave Chrome and Google Cast unchanged.

## Acceptance tests

Use isolated test profiles and synthetic media. Test audio and video in both directions, seeking, item and playlist selection, duplicate handling, revocation and disconnection. Confirm that playback creates no transfer or imported copy. Keep personal devices out of the test environment.
