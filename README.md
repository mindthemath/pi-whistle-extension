# Pi Whistle

Hold **Space** to dictate into [Pi](https://pi.dev). [Cactus Whistle](https://huggingface.co/Cactus-Compute/whistle) runs locally through [Needle](https://huggingface.co/Cactus-Compute/needle3). Words appear in the prompt as you speak; releasing Space inserts the final text as one undoable edit. It never auto-submits.

## Requirements

- macOS, Node.js 22.19+, and Pi (tested with 1.3.0 and 1.8.0).
- FFmpeg on `PATH` with AVFoundation input. **FFmpeg 9.1 is known to work on macOS.** FFmpeg 7.1.1 dropped microphone audio in testing, leading to missing previews and incorrect transcripts. Check with `ffmpeg -version`; if you installed it with Homebrew, update with `brew upgrade ffmpeg` (or `brew install ffmpeg` if it isn't installed).
- A terminal that forwards Kitty keyboard press and release events for printable keys. Tested with Ghostty through Herdr.

## Try or install

Install from npm:

```sh
pi install npm:pi-whistle
```

Or install from GitHub:

```sh
pi install git:github.com/mindthemath/pi-whistle-extension
```

From this checkout, try it without changing Pi's settings:

```sh
pi -e ./extensions/voice/index.ts
```

Or install the local checkout from any directory using its absolute path:

```sh
pi install /absolute/path/to/pi-whistle-extension
```

If you already have a project-local copy of this extension, load only one copy to avoid duplicate `/voice` registrations. To test just Whistle from this checkout without loading your other extensions, run `pi -ne -e ./extensions/voice/index.ts`.

## Use

1. Run `/voice setup` once. It downloads and SHA-256 verifies about 18 MB of pinned public Needle/Whistle assets. It does not open the mic.
2. Run `/voice` to enable voice mode. Hold Space, wait for **Recording…**, and speak. If macOS prompts for microphone permission, approve it and try holding again.
3. Release Space to commit the transcript. Tap Space normally when typing. Press Escape to cancel. Run `/voice` again to turn it off.

Tentative words are dimmed. Preview updates arrive roughly once a second and don't modify your draft. If you reach the recording limit, Whistle stops recording and inserts the text captured so far. The default macOS input is used unless you set `PI_VOICE_AUDIO_DEVICE` to an AVFoundation audio device name or index before starting Pi. The extension won't override an existing custom Pi editor.

## Recording limit

The default is 60 seconds. Run `/voice limit` to check the current value, or `/voice limit 120` to set it for the current extension session. Use a whole number from 1 to 300. The change applies to the next recording, even if voice mode is already enabled. To set the starting value for new sessions and reloads, set `PI_VOICE_MAX_SECONDS` before starting Pi (for example, `PI_VOICE_MAX_SECONDS=120 pi`).

## Settings and vocabulary hints

Run `/voice settings` for a compact Pi-native settings dialog:

- **Recording limit:** 1–300 seconds, also available via `/voice limit`.
- **Vocabulary hints:** one word or phrase per line (up to 100 phrases / 4 KB). Whistle uses real keyword biasing during both preview and final decoding, not text replacement. Use names and technical terms you expect to say; hints are preferences, not guarantees. Clear the field to remove them.
- **Transcription context:** on by default. When a submitted interactive message still contains an inserted dictation clip, Pi receives a short system-prompt hint about speech recognition errors. Your draft and submitted text are unchanged. Typed-only messages get no hint; substantially rewriting or deleting the clip can prevent detection.

Settings apply to the next recording and reset on `/reload` or restart (the limit starts from `PI_VOICE_MAX_SECONDS`, if set). Vocabulary is sent only to the local speech engine; the context hint is sent to your Pi model along with the normal conversation.

## Privacy

Only `/voice setup` needs a network connection. Audio stays in memory on your Mac; no audio files are written or sent anywhere. The final text is a normal Pi draft: if you submit it, Pi handles it like any other prompt. The model and WASM aren't bundled in the package.

## Upstream documentation

This extension uses Cactus Compute's Whistle model and Needle runtime. See the original documentation for model and runtime details:

- [Whistle model card and documentation](https://huggingface.co/Cactus-Compute/whistle)
- [Needle runtime documentation](https://huggingface.co/Cactus-Compute/needle3)
- [Cactus source and documentation](https://github.com/cactus-compute/cactus)

## License

This extension is licensed under the [MIT License](LICENSE). Downloaded Whistle and Needle assets remain subject to their respective upstream licenses; see the documentation linked above.
