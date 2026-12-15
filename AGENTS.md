# OpenGlaido - Developer & Agent Instructions

OpenGlaido is an open-source, cross-platform (macOS, Windows 11, and Linux x64) voice-layer application combining the best features of **Glaido** and **VoiceInk**.

## Tech Stack
* **Framework:** Tauri v2 (`@tauri-apps/cli`, `@tauri-apps/api`, `tauri` crate)
* **Backend:** Rust
  * `cpal` – Low-latency audio capture (CoreAudio on macOS, WASAPI on Windows, ALSA on Linux)
  * `hound` – 16-bit PCM WAV encoding
  * `rodio` – Real-time audio feedback chimes (ascending on start, descending on stop)
  * `reqwest`, `tokio` & `tokio-tungstenite` – Completed-recording STT requests, live OpenAI/ElevenLabs/Microsoft transcription over WebSockets, and LLM formatting
  * `arboard` & `enigo` – Cross-platform clipboard manipulation and virtual key injection (`Cmd+V` on macOS, `Ctrl+V` on Windows and Linux). Linux has no clipboard generation counter, so paste ownership is the clipboard text. API keys on Linux use Secret Service.
  * `whisper-rs` + `llama-cpp-2` (Metal) – Local models, macOS only (`src-tauri/src/models/`). llama.cpp is linked dynamically: `build.rs` stages its dylibs in `src-tauri/libs` for `bundle.macOS.frameworks`; the repo-root `.cargo/config.toml` sets its CMake flags. Building needs CMake.
  * Native STT – A bundled persistent `transcribe.cpp` helper isolates the additional GGML runtime from Whisper and llama.cpp. Build source is pinned and checksum-verified; model weights are optional, verified GGUF downloads. See `native-stt/README.md` and `docs/local-transcription-models.md`.
  * Microsoft local STT – A separate CPU `VibeASR.cpp` helper runs BitNet; a frozen offline Python/PyTorch helper runs full VibeVoice ASR, Streaming 7B and Phi-4 Multimodal on Apple Silicon/macOS 14+. Model groups are pinned, checksum-verified optional downloads. Build the frozen runtime with uv; users need no Python/server setup. See `docs/microsoft-transcription-models.md`.
  * `rusqlite` – Embedded SQLite database for local history, audio clips, dictionary, and snippets
  * `tauri-plugin-global-shortcut` – Hotkey fallback on platforms without a native listener
  * System tray integration via Tauri 2 TrayIconBuilder
* **Frontend:** React 19 + TypeScript + Tailwind CSS v4 + Vite
  * Floating HUD overlay window (`/#hud`) for non-activating recording state with live waveform animation
  * Settings & activity dashboard for custom voice models, formatting rules, commands, snippets, and dictionary
  * Command window overlay (`/#command`) for command answers and tool approvals

## Implemented Feature Set
1. **Hotkeys:** Native macOS keyboard listener (`src-tauri/src/hotkeys/`, CGEventTap, needs Accessibility) with Glaido-style bindings: hold-to-talk (default `fn`) and hands-free (default `fn+Space`), modifier-only and left/right-specific keys, Esc to cancel, optional Enter to stop, plus Commands hotkeys (default Right ⌥ / Right ⌥+Space). Windows uses a low-level keyboard hook (`hotkeys/win.rs`, no permission needed) with Glaido's Windows defaults: hold Ctrl+Win to dictate, tap Ctrl+Win+Shift for hands-free, and Left Ctrl + Left Alt (+ Shift) for Commands, side-specific so AltGr still types; Ctrl+Alt with a key is refused (AltGr). It presses an unassigned key after a Win/Alt hotkey so Start and menu bars don't open, and the app registers no raw keyboard input (`device_event_filter`), which would make Windows skip the hook while an OpenGlaido window has focus. Linux uses `tauri-plugin-global-shortcut` (X11 key combos; Wayland shortcuts and dictation-bar placement are not supported). A shortcut another app owns stays assigned but inactive and shows as a hotkey warning on Home and in Settings › Hotkeys. Bindings are recorded in Settings › Hotkeys and re-registered on save.
2. **Dictation bar:** Appears while recording: ten bars driven by one auto-gained mic level (`audio.rs` `Loudness`), still at warm-up, a slow ripple in pauses, independent per-bar motion while speaking (`hud-state.ts` `barHeight`). Processing keeps the icon and sweeps a shimmer over rest-height dots until transcription, formatting and delivery finish. Commands show double chevrons; hands-free recordings and pending processing show an × to cancel; processing cancellation keeps audio in History for Retry (macOS: the hotkey tap catches the click, so the bar never takes clicks or focus). Recording takes priority over earlier pending responses. Cancelled recordings and no-speech results close quietly; only model failures show bar warnings, while other operational issues stay in the main window. Bottom/Raised/High position; never takes focus.
   Menu bar menu matches Glaido: Microphone ▸ (System Default + input devices), Show OpenGlaido, Quit.
   Chosen microphones are all remembered (`input_devices`, preferred first); recording uses the first connected one, so a microphone picked before comes back when it reconnects (another desk, a KVM switch) even if another was picked meanwhile. Picking one ranks it just above the one in use; System Default forgets them all.
3. **Models (Settings › Model):** Transcription runs on this Mac (a downloaded Whisper, Parakeet Ultra, ARK-ASR, Qwen3-ASR, Cohere Transcribe, or Voxtral Realtime model; the additional native models require macOS 12+ and run after recording stops) or with a cloud provider. New installs default to ElevenLabs Scribe v3 (`scribe_v3`) for transcription and OpenAI `gpt-6-luna` for formatting. OpenAI offers GPT Transcribe (after recording) and GPT Live Transcribe (streams while recording, pastes the final transcript on stop); ElevenLabs offers Scribe v3 and Scribe v3 Live (with Scribe v2 compatibility) with the same timing choices. ElevenLabs dictionary hints use its paid keyterms feature (up to 50 short hints live or 100 after recording); local replacements still apply. The separate language model is Off, on this Mac (a downloaded GGUF model; commands then get no tools) or cloud. Other presets include Groq, OpenRouter, Mistral (Voxtral 3), Gemini, Ollama, and LM Studio, alongside custom OpenAI-compatible endpoints. API keys live in the OS keychain.
   Microsoft offers MAI Transcribe 2.5 (after recording; `mai-transcribe-2` remains supported) and MAI Transcribe 2 Streaming (live preview) through Azure, plus local VibeVoice ASR BitNet, VibeVoice ASR, VibeVoice ASR Streaming 7B and Phi-4 Multimodal. The streaming local model feeds audio incrementally; all modes paste only the final transcript, preserve LLM-Off and support cancellation/History Retry. Azure requires a resource URL/key and a live deployment name; cloud authentication is configured by the user in Settings.
4. **Formatting (Glaido model):** *All apps* style (Standard / Casual / Lowercase, Raw text, custom prompt ≤ 500 chars), the built-in *Email* rule (Gmail, Outlook) and custom rules per app or website, resolved from the frontmost app / browser URL at dictation start.
   Dictation continues across focus changes and inserts into the field focused when delivery finishes. Settings › Dictation › Behavior offers “Cancel when focus changes”, off by default; enabling it cancels the current dictation when its native window/control focus changes. Formatting context stays tied to recording start; Commands keep their captured selection/target. Focus checks are bounded native queries (macOS Accessibility, Windows HWND controls); unavailable identities are inconclusive, and Windows virtual browser fields without distinct HWNDs cannot be distinguished.
5. **Commands:** Spoken instructions answered in a floating command window (streamed markdown, selection as context, refine, Enter to paste, ⌘C to copy, background runs with notifications), 8 built-in commands (web search, read a page, YouTube, deep research, math & dates, files & apps, history search, docs search) and custom tools as local MCP servers (`mcp.json`, import folder, new-server scaffold, per-tool approval). Voice activation: start a dictation with "Glaido, …".
6. **Snippets & Dictionary:** Spoken triggers expand to canned text; vocabulary and replacements bias and correct transcripts.
7. **History:** Audio kept in `audio/<id>.wav`, target app icon + name per row, playback, retry that replaces the transcript, failed transcriptions kept with Retry, command answers with sources, ⌘K palette search.
8. **App:** Dark / Light / System theme, 14 UI languages (`src/i18n.ts`, `src/locales/*.json`, checked by `bun run check:locales`), launch at login, menu bar / Dock toggles, mute background while recording, noise reduction and silence detection before upload.
9. **Updates:** Tauri-signed updates from GitHub Releases, checked in the background or in Settings › General. Installation waits for recording, transcription, commands, paste, settings saves, and model downloads to finish and for app windows to close. Development builds cannot install updates. Releases are built, signed, and notarized locally, then uploaded as GitHub drafts; see `docs/releases.md`. No release builds or signing credentials belong in GitHub Actions.
10. **Changelog:** Settings › General shows bundled release history for the installed version and earlier versions, with localized labels and dates. Draft changes and entries newer than the installed version are never shown, including in local and development builds. The root `changelog.json` also supplies updater and GitHub release notes.
11. **Workflow Insights (Beta):** Separate opt-in under General › Beta; local immutable recording/settings/timing evidence, explicit spoken and desired-output references in History, saved-audio comparisons and optional three OpenAI-compatible text judges. Cloud analysis requires separate consent and explicit actions; no automatic uploads or setting changes. macOS offers a separate off-by-default "Detect edits after paste" opt-in: bounded reads of the destination textbox track only the verified pasted passage and retain unconfirmed edit suggestions. Full field snapshots stay in RAM, secure/unsupported fields are ignored, and focus/new dictation/consent/Clear/deletion stop observation. Confirmation creates only a desired-output reference. Background analysis yields to dictation/Retry/Commands; clear and recording deletion invalidate in-flight results. Unknown recordings and judge votes are not confirmed accuracy. See `docs/workflow-insights/PRODUCT.md` and `TECH.md`.

## Changelog

- Add a concise, user-facing bullet to `changelog.json` under `unreleased` for each feature or behavior fix. Internal refactoring and test-only changes need no entry.
- Keep published entries intact except for factual corrections. Changes after a published version belong under Unreleased, even when a local app build still uses that version number.
- Keep `unreleased` for internal release authoring only. Never render drafts or notes for versions newer than the installed app in the changelog viewer, including in local and development builds.
- Before a release, move all draft changes into a dated entry matching the new package, Cargo, and Tauri version, then clear `unreleased`.
- Run `bun run check:changelog`; official release check/build/upload also require a cleared draft. Frontend builds validate the changelog automatically. See `docs/changelog.md` for the shared data and authoring rules.

## Getting Started

### Development
```bash
bun install
bun run tauri dev
```

### Build
```bash
bun run tauri build
```
