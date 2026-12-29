# Wi-Fi streaming implementation plan

**December 28, 2026 · Historical plan**

This checklist records the first implementation of [file selection and library filters](../specs/2026-12-28-streaming-wifi.md). The interfaces below describe that revision. The [current device guide](../../devices.md#stream-from-the-other-device) and [architecture](../../architecture.md) cover later changes, including whole-library sharing and public links.

## Goal and design

Play selected media from a paired PC or phone in the other device’s library without importing a file. Extend the authenticated Nearby connection with a separate streaming selection on the PC. Android publishes a temporary catalog for that pairing and answers bounded read requests by long polling the PC over the same HTTPS connection.

The Windows x64 client uses Rust, Tauri 2, React and WebView2. Android 10 and later use Kotlin, Jetpack Compose, Media3 and OkHttp.

Use private profiles, scoped IDs, the existing pinned TLS connection and in-memory byte ranges. Keep permissions for copying, playback, synchronization, online links and Cast independent. Use an emulator for Android tests. Update `AGENTS.md` in the same commit as the implementation.

## Review criteria

- Ending a streaming selection must preserve any independent copy grant.
- Revoking access while a read is pending must prevent any subsequent delivery of those bytes.
- One paired phone must never complete another phone’s read.
- Disconnecting must reset a remote-only filter and leave local playback working.
- A matching title, duration or size alone cannot justify hiding an unrelated entry.

## Original interfaces

### PC selection

`nearby_control` accepts `{type:'streaming',peer,selection:{ids,playlistIds,excludedIds?}}` and returns the selection as `peer.streaming`. A selected catalog entry has `streaming:true` and, when playable, `stream:true`. The existing `shared` flag keeps its original meaning. Appearance in the catalog grants neither copy nor Cast permission.

### Phone publication

`GET hello` advertises `phoneStreaming:1`. A phone with a valid paired session sends `POST phone/publish` with the following payload shape.

```text
{session,items:[{id,version,title,creator,kind,format,seconds,size,pcId?,pcVersion?}]}
```

Session, item, request and `pcId` values contain 32 lowercase hexadecimal characters. Versions and `pcVersion` contain 64 hexadecimal characters. The media kind is `audio` or `video`. The original limits were 12,000 entries and 128 GiB per file.

PC references identify only a verified local copy for this pairing. Windows can still match the original after a one-time offer expires, without reinstating any grants.

### Reads and revocation

| Request | Behavior |
| --- | --- |
| `POST phone/wait` with `{session}` | Wait up to six seconds for `{request,id,version,start,end}` or return `{}`. The end offset is inclusive. A read is limited to 2 MiB. |
| `PUT phone/{session}/{request}` | Return the requested bytes as `application/octet-stream` with `Content-Range` and the quoted version in `If-Range`. |
| `POST phone/fail` with `{session,request}` | Report an unsuccessful read. |
| `POST phone/stop` with `{session}` | Revoke the session immediately. |

Successful commands return JSON. Expired sessions receive HTTP 410. The interface carries no file paths or media URLs.

### Cover art

A cover request from `phone/wait` has the shape `{request,id,version,artwork:true}`. Return a JPEG up to 512 KiB and 512 pixels per side with a quoted `If-Range` value. Omit `Content-Range`. Report a failure if the image is unavailable.

Load artwork through an opaque `phone-art-` URI on demand. Discard the in-memory cache when the grant ends. In the other direction, use the existing authenticated PC artwork route for both shared and streaming items.

### Windows player

The Tauri command `nearby_phone_catalog({since: string|null})` returns the following result shape.

```typescript
type PhoneCatalog = {
  revision: string,
  phones: null | Array<{
    peer: string,
    name: string,
    items: Array<{
      id: string,
      title: string,
      creator: string,
      kind: 'audio' | 'video',
      seconds: number,
      size: number,
      format: string,
      artwork: string,
      localId?: string | null
    }>
  }>
}
```

A null `phones` value means the catalog is unchanged. Opaque track IDs start with `preview-phone-`. The `nearby_phone_open({id})` command returns a direct `kavastream` session. Use `online_close` to close it. Poll only while local sharing is running, even when the devices dialog is closed.

## Implementation checklist

### 1. Permissions and reverse transport

- [x] Test `streaming_selection` and `phone_stream` under `src-tauri/src/nearby/`. Check that revoked and cross-phone reads fail and streaming access alone denies copying.
- [x] Implement the contract in `nearby.rs`, `nearby/{catalog,registry,server,phone}.rs`, `online/streams.rs` and `main.rs`. Tie active sessions to the listening service and recheck grants on requests and expiry.
- [x] Run `cargo test --locked --manifest-path src-tauri/Cargo.toml` and the TLS interoperability tests.

### 2. Android as the source

- [x] Start with failing tests for selected files and playlists, byte ranges and file replacement. Add `NearbyPhone*.kt` and an Android instrumentation test. Update `Nearby.kt`, `NearbyTransport.kt`, `NearbyStore.kt`, `NearbyScreen.kt` and the manifest.
- [x] Let the phone owner edit, publish and stop a selection in **Streaming**. Store it privately. Verify file identity and seek using Android file descriptors. Handle disconnection and background operation. Never transmit unselected items.
- [x] Run focused Gradle JVM tests and an emulator-to-PC range test.

### 3. Android as the receiver

- [x] Cover connected, offline, matched and unrelated entries in Kotlin tests. Parse `streaming` in `NearbyCatalog.kt`. Update `Library.kt`, `NearbyBrowse.kt` and playback helpers. Use the remote Media3 source and a temporary queue without creating a Room entry.
- [x] Test all three location filters with search, audio, video, verified local copies, disconnection and the mini-player on a dedicated emulator.

### 4. Windows library and controls

- [x] Test filters, disconnection and queue behavior on a fixture. Add **Streaming** and its entry points under `src/components/nearby/`. Update `src/pages/Library/`, `src/store/`, `src/lib/{hybrid,networkPlayback}.ts`, player controls and translations.
- [x] Connect the Tauri commands and native range reads to temporary entries in the shared player. Exclude remote items from destructive operations and persistent storage. Verify several window sizes, ten languages and native WebView2 playback.

### 5. End-to-end verification and local packaging

- [x] Connect an isolated Android sender to a native Windows player. Check ranges, seeking, revocation, the absence of imports and transfers, and a signed upgrade. Recheck Chrome and Cast integration. Review the full diff and test results.
- [x] Align Windows and Android versions. Update the [device guide](../../devices.md), `AGENTS.md` and release guides. Build and verify local packages and checksums. Commit source only. Publication at this stage required separate approval.
