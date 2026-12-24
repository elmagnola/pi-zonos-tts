# pi-zonos3-tts

A native Pi extension that speaks agent responses through an existing local
[ZONOS3-Mini](https://huggingface.co/Zyphra/ZONOS3-Mini) installation.

It talks to a ZONOS3 HTTP server, optionally falls back to a ZONOS3 CLI
launcher, and pipes the resulting WAV into a desktop audio player. No TTS
engine, model, Python stack, or npm dependency is installed by the extension.

## Requirements

- Pi 1.10+ (`pi` / `pi-bolt`).
- A ZONOS3-Mini runtime you already run: an HTTP server (default
  `http://127.0.0.1:1919`) and/or a CLI launcher. The extension never starts,
  installs, or reconfigures either one.
- An audio player that reads WAV from stdin. The default is `pw-play` on
  PipeWire.

## Install

As a Pi package from git:

```bash
pi install git:github.com/OWNER/pi-zonos3-tts
```

Or from a local clone, or as a copied folder:

```bash
pi install ./pi-zonos3-tts

# ...or, without the package manager:
mkdir -p ~/.pi/agent/extensions
cp -a pi-zonos3-tts ~/.pi/agent/extensions/
```

Then create a configuration file. The built-in defaults start disabled, so the
first `/tts on` (or any `/tts set`) writes a config and enables speech. To start
from the fully documented example instead, copy it from the repo or package
directory:

```bash
cp examples/settings.json ~/.pi/agent/pi-zonos3-tts.json
chmod 600 ~/.pi/agent/pi-zonos3-tts.json
```

If `PI_CODING_AGENT_DIR` is set, place `pi-zonos3-tts.json` in that directory
instead. Restart Pi or run `/reload`, then:

```text
/tts status
/tts voice              # pick a speaker from your server
/tts test
```

`examples/settings.json` ships with `voice.speakerId` and `cli.path` empty:

- **Empty `voice.speakerId`** means the ZONOS3 server's own default speaker is
  used. Speaker IDs are generated per installation, so pick yours once with
  `/tts voice <name>`; the choice is saved to your config.
- **Empty `cli.path`** disables the CLI fallback. Set it to your launcher
  (a name on `PATH` or an absolute path) to enable it:

  ```text
  /tts set cli.path zonos3
  /tts set cli.args ["--backend","gpu"]
  ```

  Or point `PI_ZONOS3_TTS_CLI` at it for a single session.

## Behavior

- Uses the ZONOS3 HTTP server at `http://127.0.0.1:1919` when healthy, and
  falls back to the CLI launcher only for transport failures; HTTP 400/422
  validation errors are never retried through the CLI.
- Waits for Pi's `agent_settled` event and speaks only the final assistant text
  block by default.
- Excludes reasoning, tool calls, tool results, and session history
  structurally.
- Supports `final-block`, `final-message`, `since-last-tool`, and `all-text`
  modes; `all-text` speaks each response block as it completes while the agent
  keeps generating tokens.
- Provides a Pi-local toggle shortcut and persistent `/tts` commands.
- Speaks `ask_question` prompts aloud while the choices are on screen; options
  and answers stay silent.
- Cleans markdown and symbol noise into speakable prose, pauses audibly between
  headings and paragraphs, closes unpunctuated chunk tails, and pads WAVs with a
  short silence buffer to avoid clipped endings.
- Interrupts stale synthesis/playback by default; queue, disable, new-run, and
  abort policies are configurable.

## Daily use

- **Toggle speech:** `ctrl+shift+y` while Pi is focused, `/tts toggle`,
  `/tts on`, or `/tts off`.
- **Stop current audio:** `/tts stop`.
- **Check server/transport/voice/errors:** `/tts status`.
- **Choose response behavior:** `/tts mode final-block` (or another mode).
- **Choose speaker:** `/tts voice Sakura` or `/tts voice` for a selector.
- **Change a Zonos option:** `/tts set zonos.speakingRate 18`.
- **Change an HTTP-only option:** `/tts set http.request.temperature 0.8`.
- **Change the shortcut:** `/tts hotkey ctrl+shift+y`, then `/reload`.

Mode changes apply to the next agent run. Shortcut changes require `/reload`;
other command changes apply immediately.

See **[USAGE.md](USAGE.md)** for the complete command and configuration
reference, environment overrides, verification steps, and limitations.

## Development

Runtime code needs no install: the automated tests and live synthesis use only
Node built-ins and Pi-provided type imports.

```bash
npm test                  # 38 focused unit/controller/transport tests
npm run test:live -- http # real synthesis against your server
npm run test:live -- cli  # real synthesis through your launcher
```

Strict typechecking needs the development dependencies:

```bash
npm install
npm run typecheck
```

Live WAVs are written to `.test-tmp/live/`. Listen to them with your player of
choice, for example `pw-play .test-tmp/live/implementation-http.wav`.

## References

- ZONOS3-Mini model card: <https://huggingface.co/Zyphra/ZONOS3-Mini>
- Pi extensions: <https://pi.dev/docs/latest/extensions>
- Pi packages: <https://pi.dev/docs/latest/packages>
