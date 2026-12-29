# Wi-Fi streaming implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal** — Play explicitly selected phone and PC media on the other device from the library, without importing a file.

**Architecture** — Extend the authenticated Nearby connection. The PC grants a separate streaming selection. Android publishes a scoped ephemeral catalogue and answers bounded reads by long polling the PC over the same HTTPS connection.

**Tech stack** — Rust and Tauri 2, React with WebView2, Kotlin, Jetpack Compose, Media3 and OkHttp.

**Spec** — [Selected libraries and filters](../specs/2026-12-28-streaming-wifi.md)

## Global constraints

Use private profiles, scoped IDs, HTTP over existing pinned TLS and in-memory byte ranges only. Keep copies, playback, synchronization, online links and Cast grants independent. No real device operations. Keep AGENTS.md current in the integrated commit. Windows x64 and Android 10+.

## Review focus

- An unrelated copy grant must survive ending a streaming selection.
- Removal during a pending read cannot return bytes after revocation.
- Two paired phones cannot complete one another’s reads.
- A remote-only filter must reset on disconnect without breaking local playback.
- Same title, length or size cannot justify suppressing an unrelated entry.

## Interfaces shared across tasks

- PC controls in `nearby_control` accept `{type:'streaming',peer,selection:{ids,playlistIds,excludedIds?}}`. The same selection is returned as `peer.streaming`. A catalogue card selected in this section has `streaming:true` and, if playable, `stream:true`. Its original `shared` flag retains its meaning. Its presence alone is insufficient for a copy or a Cast grant.
- `GET hello` includes `phoneStreaming:1`. A phone with a valid paired session may `POST phone/publish` with `{session,items:[{id,version,title,creator,kind,format,seconds,size,pcId?,pcVersion?}]}`. Session, item, request and pcId are lowercase 32-hex strings, version and pcVersion 64-hex. Kind is audio or video. PC references only identify a verified local copy for this pairing. Match the original on Windows even after a one-off offer expires, without restoring any grants. Maximum 12,000 entries, 128 GiB per file.
- `POST phone/wait` with `{session}` holds up to 6 s for `{request,id,version,start,end}` or returns `{}`. End is inclusive, maximum 2 MiB. Reply via `PUT phone/{session}/{request}` with octet-stream, Content-Range and quoted If-Range version, or `POST phone/fail` with `{session,request}`. `POST phone/stop` with `{session}` revokes immediately. Successful commands return JSON. Expired sessions get HTTP 410. No file paths or media URLs on this interface.
- Cover requests from `phone/wait` have `{request,id,version,artwork:true}` instead of byte offsets. Return a JPEG (up to 512 KiB, 512 pixels per side) with quoted If-Range, no Content-Range, or report a failure. Fetch from an opaque `phone-art-` URI on demand. Retire the memory cache with its grant. For the reverse direction use the existing authenticated PC artwork route for streaming as well as shared items.
- Tauri command `nearby_phone_catalog({since: string|null})` returns `{revision:string, phones: null | Array<{peer:string,name:string,items:Array<{id:string,title:string,creator:string,kind:'audio'|'video',seconds:number,size:number,format:string,artwork:string,localId?:string|null}>}>}`. Null phones means unchanged. Opaque track IDs start with `preview-phone-`. `nearby_phone_open({id})` returns the existing direct session shape for `kavastream`. `online_close` closes it. Poll only for a running local share, including when the devices dialog is closed.

### Task 1 — Grants and reverse transport

- [x] Test `streaming_selection` and `phone_stream` in `src-tauri/src/nearby/` with Rust. Verify a revoked or cross-phone range fails and stream-only access denies copy.
- [x] Implement `nearby.rs`, `nearby/{catalog,registry,server,phone}.rs`, `online/streams.rs` and `main.rs` to expose the above contract. Tie active sessions to the listening service. Recheck grants on requests and expiry.
- [x] Run `cargo test --locked --manifest-path src-tauri/Cargo.toml` and the TLS interoperability lab.

### Task 2 — Android phone as source

- [x] Write failing tests for selected files and playlists, ranges and replacement. Add `NearbyPhone*.kt`, update `Nearby.kt`, `NearbyTransport.kt`, `NearbyStore.kt`, `NearbyScreen.kt`, the manifest and a separate Android instrumentation test.
- [x] Provide an editable Streaming page, explicit publication and stop from the phone. Persist selection privately. Check content identity and seek via Android descriptors. Handle disconnection and app background. Never transmit an unselected item.
- [x] Run scoped Gradle JVM tests and an emulator-to-PC range test.

### Task 3 — Android library as receiver

- [x] Pin connected, offline, matched and unrelated rows in Kotlin tests. Parse `streaming` in `NearbyCatalog.kt`. Update `Library.kt`, `NearbyBrowse.kt` and playback helpers. Use the existing remote Media3 source and temporary queue, never create a Room item.
- [x] Verify the three location choices with search, audio, video, verified local copies, disconnection and the mini-player on a dedicated emulator.

### Task 4 — Windows library and controls

- [x] Exercise filters, disconnection and queue behavior on a fixture before implementation. Add the Streaming page and entry points under `src/components/nearby/`. Update `src/pages/Library/`, `src/store/`, `src/lib/{hybrid,networkPlayback}.ts`, player UI and locales.
- [x] Use the IPC above, native file ranges and temporary rows in the shared player. Exclude remote items from destructive operations and persistence. Verify the UI at multiple sizes and in ten languages, plus a native WebView2 run.

### Task 5 — End-to-end verification and local delivery

- [x] Combine an isolated Android sender and a native Windows player. Check byte ranges, seek, withdrawal, no imports or transfers and a signed upgrade. Recheck current Chrome and Cast integration. Review the full diff and all tests.
- [x] Align Windows and Android versions, update `docs/appareils.md`, `AGENTS.md` and release guides. Build and verify local packages and checksums. Commit source only. Publishing requires separate approval.
