# src + commands

`activate` in `src/extension.mjs`: `symlink`, `customActions`, `mathml`, `markdown`, `manager`, `contexts`, `agent`.

| File | Exports / internals |
|---|---|
| `src/imports/api.ts` | default Promise of `vscode` (`createRequire`; webview `acquireVsCodeApi`) |
| `src/imports/utils.ts` | `getSelection`, `replaceSelectionWith` |
| `src/imports/str.ts` | `dummy`, `weak_dummy`, `tryXML`, `stripMathDelimiters`, `escapeML` |
| `src/views/manager.ts` | `ManagerViewProvider`, `manager()`; `scanWorkspaceModules` / `runModuleScan`; `handleWebviewMessage`; persist `vext.managerModulesCacheV2`; project symlinks resolve to workspace-relative realpath (`../name`, `__managerTest`) |
| `src/views/managerActions.ts` | `MANAGER_ACTIONS`, `getManagerUiConfig`, `getFilteredActions`, `resolveTheme` |
| `src/views/webview.ts` | `getWebviewContent`, `getMinimalManagerFallbackHtml` |
| `icons/actions.mjs` | Manager UI client; `postMessage` (`ready`, action ids, `webviewError`) |
| `src/web/webview.mjs` | `CustomSidebarViewProvider`, `webview()` — `vext.gptView` / `vext.gptPanelView` |
| `src/agent/index.mjs` | `agent(context)`; `launchOutcome` and `shouldKillSpawnedPid` in `settings.mjs`; endpoint `src/agent/endpoint.mjs`; frames `src/agent/protocol.mjs`; processing `src/agent/processing.mjs`; rights `src/agent/approval.mjs`; ACP `src/agent/acp.mjs`; models `src/agent/models.mjs`; attachments `src/agent/attachments.mjs`; bus `src/agent/bus.mjs`; completion `src/agent/complete.mjs`; panel `src/agent/panel.mjs` |
| `src/explorer/symlink.ts` | `symlink()`, known-links `vext.symlink.knownLinks`, `__symlinkTest` |
| `src/explorer/customActions.ts` | `customActions()` — `vext.explorer.customAction1..3` |
| `src/editor/markdown.ts` | `vext.htd.*` / `vext.dth.*` |
| `src/editor/mathcopy.ts` | `vext.ltm.*` / `vext.mtl.*` |
| `src/context/states.ts` | `contexts()` — `vext.proxyUndo` / `vext.proxyRedo`, `lineIsEmpty` |

Commands (registrar must match `package.json`):
`vext.symlink{,.pickSources,.abs2rel,.renameRelink}` · `vext.{htd,dth,ltm,mtl}.{paste,convert,copy}` · `vext.explorer.customAction{1,2,3}` · `vext.openManagerPanel` · `vext.proxyUndo` · `vext.proxyRedo` · `vext.agent.{start,stop,reconnect,tools,mcp,sessions,theme}` · `vext.openWebview` (gpt, not in `contributes`).

Do not invent command IDs without updating `contributes`.

Settings of the agent: `vext.agent.{port,token,host,launch,server,command,approve,transport,model,maxTurns}` · `vext.agent.terminal.{history,visibility}` · `vext.agent.panel.{theme,approval}` · `vext.agent.completion.{enabled,debounceMs,model}` · `vext.tempDir`. `vext.agent.host` names the machine of the server when it is not this one: the address and the token then come from the settings (`resolveRemoteEndpoint` of `src/agent/endpoint.mjs`), the record of this machine is not read, and no server is started here.
