# pi-auto

A [pi](https://github.com/earendil-works/pi) extension with both Auto models in one package.

- **`github-copilot/auto`** — GitHub Copilot's Auto model routing on the built-in `github-copilot` provider (from
  [asp345/pi-copilot-auto](https://github.com/asp345/pi-copilot-auto)).
- **`auto/auto`** — a local two-tier router: a cheap flash model and a strong pro model, switched by thinking level
  and a difficulty classifier.

## Install

```sh
pi install git:github.com/tscuite/pi-auto
```

Or for a one-off test without changing settings:

```sh
pi -e .
```

Restart pi after installation, open `/model`, and select `github-copilot/auto` or `auto/auto`.

## github-copilot/auto

Wraps pi's built-in `github-copilot` provider and adds:

- `github-copilot/auto`, which asks Copilot to select a model for each user turn.
- `github-copilot/auto-<model-id>` entries for models in the account's Auto pool. These entries keep the Auto session
  protocol while forcing a specific pool model.
- Automatic forwarding to the selected model's native API format, including Anthropic Messages, OpenAI Responses, and
  OpenAI Completions.

Requirements: pi 0.82.0 or later, a GitHub account with an active Copilot plan, and pi's built-in
`github-copilot` authentication (`/login`).

The extension creates a Copilot model session, sends the latest user prompt to Copilot's intent endpoint, and streams
the request through the provider implementation matching the selected model. Session tokens are cached by pi session
and refreshed before expiration. The Auto session and intent endpoints are GitHub Copilot implementation details and
may change without notice.

## auto/auto

`auto/auto` (provider `auto`, model `auto`) lists as one virtual model and dispatches to the model pair configured in
`ROUTERS` in [src/router-core.ts](src/router-core.ts). The default pair is
`minimax-cn/DeepSeek-Flash` (flash) and `minimax-cn/MiniMax-M4` (pro); point it at other models by editing
`ROUTERS`.

Thinking levels are the router's own: `low` / `off` / `minimal` pin flash, `high` pins pro, and every other level
(`medium`, `max`, …) lets a classifier rate the latest user message. Classifier failures fall back to pro (fail
strong, never silently cheap). The classifier is `knowline/clef-flash` by default and must exist as a `classifier`
model in your model catalog; `PI_ROUTER_CLASSIFIER=jev-1.13-free` selects `opencode/jev-1.13-free` instead.
`PI_ROUTER_DEBUG=1` logs routing decisions to stderr.

Other rules:

- Tool follow-ups and retries stick to the model that handled the turn (prompt cache + thinking signature).
- Once a turn goes pro, later auto turns stay pro on that session branch; an explicit `low` pin resets it.
- A turn whose latest user message has an image pins flash for that turn only (the pro tier is text-only).
- Compaction summaries and other `direct` requests run on flash.
- The latest user message is redacted (`src/redact.ts`, using `~/.agents/redact.env`) before it is sent to the
  classifier.

The footer status dot shows the current tier: green = flash, orange = pro, blinking = classifying, hollow grey = the
classifier failed (dispatched pro), dim dot = a non-auto model is selected.

## Development

```sh
npm ci
npm run audit
npm run check
npm run pack:check
pi -e .
```

`npm run check` verifies formatting, lint, types, unit tests (`npm run test`, pure routing logic in
`tests/router.test.mjs`), and extension loading. The package has no runtime dependencies. Its two optional peer
dependencies document the APIs supplied by pi, while development dependencies provide local checks. The package ships
its TypeScript source directly because pi loads TypeScript extensions without a build step.

## License

MIT
