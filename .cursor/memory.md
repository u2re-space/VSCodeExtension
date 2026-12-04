# Durable facts

Read only when the task needs prior decisions. Append a line only if a later chat would miss it. Cap ~40 lines. Do not duplicate `.cursor/maps/`.

- This tree is `U2RE-toolset` (`u2re-dev`, `vext.*`). `modules/` is a test stub — no fest sources here.
- fest (other repos only): [fest-live](https://github.com/fest-live) · npm `@fest-lib/{core,dom,object,lure,icon,image,uniform,veela,fl-ui}`. Public GH: `core.ts`, `dom.ts`, `object.ts`, `lur.e`, `icon.ts`, `image.ts`, `uniform.ts`, `img-code.mjs`.
- Runtime `vscode`: `src/imports/api.ts`. Types: `import type * as vscode from "vscode"`.
- New command / menu / setting: `package.json` `contributes` **and** a registrar in `src/`.
- Manager cache key `vext.managerModulesCacheV2`. `vext.managerView.fileWatch` defaults off (broad watchers fight agents).
- Scan order: manifests → quick probe (`modules/projects`, `modules`, `apps`, `packages`, `externals`) → `package.json` find. Extra paths: `vext.managerView.extraModules`.
- Manager cache is per workspace URI; scanning/filtering must use `workspace.fs` and URI-relative paths (no Node `fs`/`asRelativePath`) to work on Linux and `vscode-remote:`.
- Known symlink pairs: `vext.symlink.knownLinks` on `globalState`.
- GPT webview is offline-first (host CSP / X-Frame-Options).
- Convert prefixes: `htd` HTML→MD, `dth` MD→HTML, `ltm` LaTeX→MathML, `mtl` MathML→LaTeX.
- Universal-AI processing: on bus `ready`, claim running client runs; every `start` sends `processing` for the eight tools. `tool.request` uses `vscode.workspace.fs`, open editors, and the integrated terminal.
- Server `0.3.0` (`submodules/u2ai-server`): bus protocol `0.4`. The **model calls the package's tool names** — claim `replace_in_file`/`copy_path`, not `replace_text` only. The server trusts the holder of a tool and never asks the user: **the editor must ask** (`src/agent/approval.mjs`). The completion bridge takes the **whole file** plus the true cursor and windows it itself — do not pre-window, and do not trim the answer twice. The `start` frame has a **closed** field list: `model` is refused, `mode` does not exist.
- Server 0.3.0 events are `tool.call.start` / `tool.args.done` / `tool.call.done` (the old `tool.exec.*` is legacy). The server binary is `ai-serve serve --headless` (the TUI shell draws a dashboard in a terminal).
- **The model of the completion is separate from the model of the agent** (`completion.model` in `~/.ai-serve/config.json`). A `null` there means "the model of the agent", NOT "unset" — it overrides the default. The frame of the completion may name the model (`frame.model`), and the server prefers it.
- The gateway `gptunnel.ru` refuses `request.reasoning` on `/v1/responses` (400) and serves only `gpt-6-*`; `proxyapi` was out of credit (402); `sprutdock` had an invalid key (401). The Responses route of the server now drops a field a gateway refuses by name and repeats the call once — the chat route already did.
- Panel theme `native` reads the `--vscode-*` variables of the workbench: the panel follows the theme of the editor with no code. `scripts/preview-agent.mjs` renders the panel for a browser screenshot — the panel UI is the one part no unit test can see.
- The panel shows the models of the house: the editor reads them from the MCP route `ai-serve://config`, so the list is never out of date. The `start` frame may name the model (`frame.model`) and carry the attachments (`frame.images`, `frame.files`); the **bytes** decide the type of an attachment (a picture is an image part, an SVG is text, a binary is a note).
- The script of the panel is a **bundle**: `dist/agent-panel.mjs` (esbuild, `platform: browser`). The `src/` tree is not shipped, so the import of `icons/agent.mjs` into `src/agent/inputs.mjs` has to be bundled.
- `DataTransfer.items` is **array-like, not an array** — `Array.isArray` says no about it. The reader must use `Array.from`, or the drop and the paste read nothing. `src/agent/inputs.mjs` is universal (no Node.js, no browser) so the page and the host agree.
- **A wait is a timer, never a microtask.** `queueMicrotask` fires before the work starts: the wait of the exit of a command and the wait of the integration of the shell were microtasks, so every command looked like it had timed out. The tests of the terminal must end the command in a **macrotask** (`setTimeout`) — a microtask in the test hides the bug.
- The height of the page of the panel is pinned: the shared styles let the page grow with the content (`min-block-size` of the html, `block-size: max-content` of the body), and then the whole page scrolls and the conversation never does. `html:has(body.agent-body)` pins the chain — the conversation scrolls, the page does not. `scripts/check-panel-layout.mjs` measures it in a real browser.
- **Nothing in the column of the conversation may shrink.** A flex column squeezes its children when the content does not fit, and the card of a tool becomes a line — the pile of stripes. `.agent-log > * { flex: 0 0 auto; }` keeps the height of every part, and the column scrolls.
- The answer of the agent is **markdown** (`src/agent/markdown.mjs`, the parser is `marked` and it is bundled into the panel). The text of the model is not trusted: the HTML is cleaned before it lands in the page — a script, an event of a handler and a `javascript:` link do not survive it. The answer comes in pieces, so the whole is rendered only when `text.done` arrives.
- The terminal of the agent is **visible**: a hidden terminal breaks the integration of the shell.
