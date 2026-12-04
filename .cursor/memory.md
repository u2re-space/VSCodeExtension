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
- Panel theme `native` reads the `--vscode-*` variables of the workbench: the panel follows the theme of the editor with no code. `scripts/preview-agent.mjs` renders the panel for a browser screenshot — the panel UI is the one part no unit test can see.
