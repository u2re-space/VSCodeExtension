# Search map

Do not start with repo-wide Grep. Open one row, then search inside that file.

| Need | File |
|---|---|
| Activation | `src/extension.mjs` |
| Manager scan / cache / messages | `src/views/manager.ts` |
| Action catalog / theme | `src/views/managerActions.ts` |
| Manager HTML + CSP | `src/views/webview.ts` |
| Manager webview client | `icons/actions.mjs` |
| The projects behind a link | `src/views/manager.ts` (`findModulesBehindLinks`, `moduleRelFromUri`) |
| GPTunnel views | `src/web/webview.mjs` |
| Agent WebSocket / completion | `src/agent/index.mjs` |
| Bus frames / tool catalog | `src/agent/protocol.mjs` |
| Tools of the editor | `src/agent/processing.mjs` |
| Rights of the held tools | `src/agent/approval.mjs` |
| ACP transport (optional) | `src/agent/acp.mjs` (`startAgent`, `shellCommand`) |
| Models of the house | `src/agent/models.mjs` |
| Attachments of a question | `src/agent/attachments.mjs`, `src/agent/inputs.mjs` |
| Markdown of the answer | `src/agent/markdown.mjs` |
| Memory of the panel | `src/agent/store.mjs` |
| Agent panel HTML / client | `src/agent/html.mjs`, `icons/agent.mjs` |
| Modes of the work / budget of the turns | `src/agent/html.mjs` (`MODES`), `src/agent/protocol.mjs` (`startFrame`) |
| Panel styles / themes | `icons/webview.css` |
| Panel preview harness | `scripts/preview-agent.mjs` |
| The check of the scroll of the panel | `scripts/check-panel-scroll.mjs` (the same harness as `scripts/check-panel-layout.mjs`) |
| Symlink / relink | `src/explorer/symlink.ts` |
| The real name of a path (RAM disk, share) | `src/fs/realpath.ts` |
| The temp of the house (the RAM disk) | `src/fs/ramdisk.ts` |
| WordPress of the house | `src/views/wordpress.ts` (the extension), `submodules/u2ai-webdev/src/generate/wordpress.js` (the kinds) |
| A server on another machine / SSH hosts | `src/agent/endpoint.mjs` (`vext.agent.host`, `resolveRemoteEndpoint`), `submodules/u2ai-server/src/agent/remote.js` (hosts, tunnels, mounts), `submodules/u2ai-shared/src/remote/index.js` (the SSH layer) |
| Plan and progress of the agent run | `submodules/u2ai-server/src/agent/plan.js`, `submodules/u2ai-server/src/server/agent.js` (`enablePlan`, `preparePlanPhase`, `checkPlanBudget`), `icons/agent.mjs` (`planCard`) |
| Reasoning on the gateway / chat route | `submodules/u2ai-shared/src/openai/client.js` (`preferChat`), `submodules/u2ai-shared/src/model/profiles.js`, `submodules/u2ai-shared/src/openai/chat.js` |
| The agent of the terminal (`ai-serve agent` without a task) | `submodules/u2ai-server/src/cli/agent-session.js` (waits for the operator; a task is a run through the hub); the shell is `submodules/u2ai-shared/src/tui/app.js` |
| The check of a file before it is written | `src/agent/code-check.mjs` (the copy of the extension), `submodules/u2ai-shared/src/code/code-check.js` (the rules), `submodules/u2ai-server/src/tools/filesystem.js` (`writeTextFile`, `force`) |
| Custom explorer actions | `src/explorer/customActions.ts` |
| HTML ↔ Markdown | `src/editor/markdown.ts` |
| MathML ↔ LaTeX | `src/editor/mathcopy.ts` |
| Line/undo context | `src/context/states.ts` |
| `vscode` loader | `src/imports/api.ts` |
| Selection helpers | `src/imports/utils.ts` |
| HTML/XML escape | `src/imports/str.ts` |
| Commands / menus / settings | `package.json` → `contributes` |
| Bundle | `esbuild.js` → `dist/extension.mjs` |
| Tests | `test/extension.test.js`, `test/symlink.test.js` |
| Host extension cache | `scripts/clean-extension-cache.mjs` |

Aliases: scan/modules → `manager.ts`; GPT → `src/web/webview.mjs`; junction → `symlink.ts`; katex → `mathcopy.ts`; turndown → `markdown.ts`; undo → `states.ts`; bus → `agent/protocol.mjs`; completion → `agent/complete.mjs`; realpath → `src/fs/realpath.ts`; ramdisk/temp → `src/fs/ramdisk.ts`; remote/ssh → `submodules/u2ai-shared/src/remote/index.js`; pm2 → `submodules/u2ai-server/src/cli/pm2.js`.

Exports, commands, persist keys: `.cursor/maps/src.md`.
