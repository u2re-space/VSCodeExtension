# U2RE VSEXT

**Features (components):**

- [**MathML**](https://en.wikipedia.org/wiki/MathML) vs. [**KaTeX**](https://katex.org/docs/supported) operations.
- HTML vs. Markdown operations.
- Project management panel (quick actions).
- Symbolic link tools and utilities.
- Custom actions support (up to 3 in context menu).
- Agent panel: the AI agent of `@u2ai/server` or of the monolith `ai`, with the live
  actions, the ghost-text completion and the tools of the workspace.
- Two transports for the agent: the bus of the server and the Agent Client Protocol.
- The tools of the editor as the tools of other AI systems, over the Model Context
  Protocol.
- Our U2RE projects better and simpler managment.
  - Press `X` to win!
  - Press `F` to pay respects!
- Configuratable themes (native, OLED, dark and light) — `native` takes the colours of
  the theme of the editor itself.

It's all known features, which I can currently to meet.

---

## U2AI-deprecation of 0.2.xx

Due transition to "Amen Lake" generation...
- <https://github.com/u2ai>

### **Insert version 0.3.xx** <br>
#### **Side ??**

```
npm install -g @u2ai/image
npm install -g @u2ai/serve
npm install -g @u2ai/subagent
npm install -g @u2ai/measure
npm install -g @u2ai/decompose
npm install -g @u2ai/webdev
```

*Coming soon...*

### Forget about `ai` CLI command!

- <https://github.com/u2ai>

---

## The Manager View

The Manager View lives in the side bar (`Manager View`). It finds the projects of the
workspace — the folders with a manifest of their own — and lets the user act on them:
open them, run the commands of the catalog in them, and so on.

### The projects behind a link

The house keeps its projects **beside** the workspace: `C:\Projects\submodules` holds
them, and the workspace links to it with `submodules -> ..\submodules`. The Manager View
shows them, and three things about them needed care:

| | |
|---|---|
| The search of the editor does not go into a folder that is a symbolic link | The scan of the panel reads the links of the root of the workspace and searches **with the link as the root** — the projects behind it are found that way. |
| The paths of the editor differ in the case of the letters | The editor writes the path of the workspace with the case of the drive it was opened with (`C:/…`), and the search writes the file it found with the case of the disk (`c:/…`). The comparison of the paths is case-insensitive on Windows — otherwise the relative path is a way out of the workspace, and every module behind a link is lost. |
| The original of a project behind a link is outside of the workspace | The row of the panel names the path **inside** the workspace (`./submodules/u2ai-server`), not the path of the original (`../submodules/u2ai-server`) — the second one is a path the user cannot open. The commands of the row still run in the real project. |

---

## The agent panel

The panel of the agent lives in the side bar (`Universal AI`). It starts a run on the bus
of the agent server, shows the life of the run — the text, the reasoning, the tools — and
lets the user answer the questions of the server and approve the tools it wants to run.

| Command | What it does |
|---|---|
| `Universal AI: Start agent` | Connects to the agent server and starts the bus. |
| `Universal AI: Stop agent` | Stops the current run. |
| `Universal AI: Reconnect agent` | Reconnects to the server. |
| `Universal AI: Tools of the agent server` | Shows the tools of the server and calls one of them. |
| `Universal AI: Copy the MCP configuration of the editor` | Puts the MCP configuration of the editor into the clipboard. |
| `Universal AI: Sessions of the agent` | Shows the sessions of the agent (the transport of the ACP). |
| `Universal AI: Toggle the theme of the agent panel` | Switches the scheme of the panel: `native`, `dark`, `light`, `oled`. |

### The two transports

The panel speaks one vocabulary, and the transport turns it into the one of its protocol.

| | The bus (`vext.agent.transport: bus`) | The ACP (`vext.agent.transport: acp`) |
|---|---|---|
| The tools of the editor | The editor holds them (`processing.claim`) and the server calls them back — the commands run in the terminal of the editor, and the model sees the unsaved buffers. | The editor gives the file system (`fs/read_text_file`), and the terminal runs in the process of the server. |
| The modes of the work | The commands `ask`, `run`, `chat`. | The modes of the server: `code`, `auto`, `ask`, `plan`, `chat`. |
| The plan of the work | — | The server publishes it. |
| The history | The run dies with the socket. | The session comes back from the disk (`session/load`). |

The bus is the default: it is the way of the house, and it keeps the terminal and the
buffers of the editor. The ACP is the standard protocol — the agent is a child process of
the editor, and any editor that knows the protocol may speak to the same agent.

#### The program of the agent starts through the shell

The ACP transport is the one place of the tree where the agent is a **child process**,
and the standard library of Node does not know the programs of npm: `ai-serve` is a
**shim** — `ai-serve.cmd` for the command line and `ai-serve.ps1` for PowerShell — and
`spawn('ai-serve')` fails with `ENOENT` on Windows.

So the agent starts through the shell of the machine, and the shell is given the command
in the form it understands: the name of the program, or the quoted path when the user
pointed `vext.agent.command` at a file. The quotes matter — a path with spaces in it is
cut by the shell at the first space, and the agent never starts.

The bus does not need any of it: the server starts through the terminal of the editor
(`ShellExecution`), and the terminal knows the shims.

The ACP refuses to start while a bus server is running — the record of the running
server is in the home of the house, and the agent of the protocol takes it. So the two
transports do not live at the same time on the same machine.

The extension talks to two servers and knows both of them:

| Server | Home | Protocol |
|---|---|---|
| `ai-serve serve` (the package `@u2ai/server`) | `~/.ai-serve` (`AI_SERVE_HOME`) | `ai-serve` `0.4` |
| `ai serve` (the monolith) | `~/.ai-agent` (`AI_AGENT_HOME`) | `ai-serve` `0.2` |

The address of the server comes from the file `serve.json` of the home directory. The
first home with a live record wins: `AI_SERVE_HOME` and `~/.ai-serve` come first,
`AI_AGENT_HOME` and `~/.ai-agent` after. The record names the parts of the server — the
bus, the HTTP part, the route of the completion and the endpoint of MCP:

```json
{
  "pid": 12345,
  "url": "ws://127.0.0.1:8765",
  "token": "<64 hex characters>",
  "httpURL": "http://127.0.0.1:8765",
  "complete": "http://127.0.0.1:8765/v1/complete",
  "structure": "http://127.0.0.1:8765/v1/structure",
  "completeWs": "ws://127.0.0.1:8765/v1/complete",
  "mcp": "http://127.0.0.1:8765/mcp",
  "protocol": "0.4"
}
```

A server of the version `0.2` does not know the frame `tools.register`: the extension
takes the refusal of the server and goes on working — the tools of the editor are simply
not published to that server.

### The modes of the work and the budget of the turns

The modes of the picker are the modes of the server — the same names the Agent Client
Protocol of the server uses (`SERVER_MODES` of `acp/profile-server.js`):

| Mode | The command of the bus | The budget of the turns |
|---|---|---|
| `ask` (Спросить) | `ask` | 8 |
| `plan` (План) | `ask` | 12 |
| `code` (Код) | `run` | 120 |
| `auto` (Авто) | `run` | 120 |
| `chat` (Болтовня) | `chat` | 4 |

A turn is one question of the model to the API. The work of the project needs many of
them — the model reads a file, writes another, runs the tests and reads the log of them
— so the budget of the work is much bigger than the budget of a question. The house has
one flat budget for every run (`limits.maxTurns`, 24 by default), so the panel names the
budget of the mode in the frame of the run (`maxTurns`) and the server takes it.

The budget is a **budget of the turns**, not a budget of the time: a long command still
runs as long as it needs, and the run still stops when the model is done.

The setting `vext.agent.maxTurns` is the budget of the turns itself: the user knows his
project better than the house does. The setting of `0` leaves the budget of the mode as
it is, and `120` gives the work of the project a hundred and twenty turns (the ceiling
of the server is 200).

#### The work continues from where it stopped

A run that stopped at the limit of the turns **keeps its conversation** — the words of
the user, the answers of the model and the calls of the tools. So the question that
continues the work continues the run, and the model sees what it has already done:

| | |
|---|---|
| The first run | reads the file, hits the limit |
| «Продолжи» | answers from the conversation — **without reading the file again** |

The editor reads the intent of the question (`продолжи`, `давай дальше`, `continue`) and
names the run to continue. A new work — «сделай меню-боковушку» — is not a
continuation: it starts a new run.

### The connection drops

The connection of the editor may drop while the work of the agent is going on — a sleep
of the machine, a network that blinked. The run is **not** killed: it waits for the
client, the server keeps it, and the client takes it back when it comes back. So the
work of many minutes is not lost — it continues from the point where it stopped.

The panel says that the run waits (`нет связи — прогон ждёт`).

### The shell of the commands

The model writes the commands of the shell it knows — and it does not know the shell of
the user. So the catalog of the tools names the **real** shell of the machine, and the
model writes the syntax of it:

> The shell of this machine is **powershell**: the command must be the command of that
> shell.

Without it the command of another shell fails (`out-file: Could not find a part of the
path 'C:\dev\null'`), and the model tries again and again.

### The question of the rights

The server of the 0.3.0 trusts the holder of a tool: it asks the user only when the
**server** runs the tool itself. So the editor asks — and the card of the panel waits
for the answer.

The card is only visible when the panel is open, so the question has a **deadline** (90
seconds) and the question goes to the editor as well: the user gets a notification with
the buttons of it. The deadline is shorter than the wait of the server for the holder of
a tool (120 seconds), so the answer of the editor always reaches the server while the
server still knows the id of the request. The wait is **renewable**: while a held tool
runs, the editor sends `tool.progress` every 30 seconds and the server starts its timer
again — a command of minutes (a deploy, a build) is not cut off at the first threshold.
A late answer for a request that is already settled is ignored by the server instead of
being refused ("The requestId is unknown."): a long command that finishes after the wait
was over, or a card clicked after the run ended, is a normal race and not a failure of
the connection. A card of the editor's own gate lives on its own ids (`vext-…`) and is
never sent to the bus once its question is gone.

The questions die with the run: when the run is over, the server forgets the ids of its
requests after a short while, and an answer for a request that is not there is ignored.

### The terminal of the agent

The commands of the agent run in the terminal of the editor, and the terminal is
**shown** by default: a terminal that runs in the background without appearing in the
panel looks like a terminal that does nothing at all.

| Setting | Default | What it does |
|---|---|---|
| `vext.agent.terminal.visibility` | `show` | `show` keeps the terminal in the panel, `hide` runs the commands in the background, and `close` shows the terminal for the time of the command and closes it after. |

The **shell** of the commands is the default of the machine of the user — and the model
is told which one it is. The model writes the commands of the shell it knows, and the
commands of another shell fail: the model saw the error, read another file, and then
another — the run went in circles until the budget of the turns was gone.

### The memory of the files

The editor keeps the **memory of the files it has read**: the second reading of a file
is answered from the memory, with the note that the file has not changed. The model
reads the same file again and again — the context of the run grows, and the model loses
the thread of what it has seen. The memory dies with the run, and the writing of a file
makes it stale.

### The keys of the house and the server the extension starts

The server that the extension starts is a **child of the editor**, and the keys of the
house live in the environment of the machine: `ROUTERAI_API_KEY` names the key of the
gateway, and the config of the house names it as the key of its backend:

```json
{ "backends": [{ "baseURL": "https://routerai.ru/api/v1", "env": "ROUTERAI_API_KEY" }] }
```

So the environment of the server is the environment of the machine — the base of it, not
a replacement of it. The settings of the editor (`vext.agent.openaiBaseUrl` and
`vext.agent.openaiApiKey`) are put into it, so the answer of the user wins over the
environment.

When the base of the environment was empty, the server found no key for the gateway of
the house, took the next backend, and answered with `401` — and the model, which got
nothing but errors, kept asking until the budget of the turns was gone.

The token of the bus is the other half of it: the port of the setting may point at
**another** server, and the token of the record belongs to the server of the record. So
the token and the address come from the same place — or the server answers
`Неверный токен.`

### The temp of the house and the RAM disk

The work of a run must not wait for the disk, and it must not spoil the SSD either. So
the temp of the house is the **real RAM disk** of the machine — `R:\Temp` — when the
machine has one, and the temp of the system when it has not.

The editor puts `TEMP` and `TMP` into every child of it: the server of the bus
(`ai-serve`), the agent of the ACP, the program of the stdio server of MCP, and the
terminals of the editor — the terminal of the agent, the terminal of the manager and the
terminals of the actions of the explorer. The setting `vext.tempDir` names the folder
when the machine has no RAM disk, or when the user wants another one; the folder is used
as it is named, and it must exist.

The RAM disk brings a second trouble with it: the native `realpath` of Node.js asks the
driver of the volume for the identity of the file, and a RAM disk does not know the files
of the volume the way NTFS knows them — it answers `EISDIR` about a file that is plainly
there. The house has one helper for it (`src/fs/realpath.ts`): the native one answers
first, the walk of Node.js answers for the volume, and the path as it is written is the
last word. The manager and the links of the explorer use it — a second copy of the
helper is forbidden.

### The models and the attachments

The panel shows two pickers — the model of the agent and the model of the completion —
and the list of them comes from the **server**: the editor reads the configuration of the
house over the MCP route (`ai-serve://config`), so the list is never out of date. The
groups (`group:small`) and the families (`family:gemini`) are the shortcuts: the server
picks the member of them that fits the work.

The setting holds the **default** of the choice; the panel changes it for the next
question without touching the settings.

### The markdown of the answer

The answer of the agent is a **document**: the headings, the lists, the tables and the
code are the way it thinks. So the text of the answer goes through the markdown parser
and lands in the page as the elements of it — with the look of the editor: the code is a
block of its own, the quotes are a line on the side, and the tables have the borders of
the theme.

The answer comes in pieces, and the markdown of a piece is not the markdown of the whole:
a list that is cut in the middle is not a list. So the pieces are shown as they come, and
the whole of the answer is rendered once when it is over (`text.done`).

The **text of the model is not trusted**: the HTML of it is cleaned before it goes into
the page. A script, an event of a handler and a `javascript:` link do not survive it.

The files of a question come three ways:

| | how |
|---|---|
| the **dialog** | the paperclip opens the native dialog of the editor — any file of the disk |
| the **drop** | a file dragged into the panel |
| the **paste** | the clipboard: a picture, a file, a **data URL** (`data:image/png;base64,…`) or the **bare base64** of a picture |

The drop and the paste happen in the page of the panel, so the page owns the bytes — the
editor does not see them.

Their type is decided by the **bytes**, not by the name of the file:

| | what it is | what the model gets |
|---|---|---|
| a picture | PNG, JPEG, WebP, GIF | the image itself — the model sees it |
| a text | SVG, HTML, JSON, any text | the document, in its own block of text |
| a file | everything else | a note: the name, the type and the size |

The **SVG is a text**: it is XML, and a model cannot draw from an SVG given as an image —
it has no raster there. The document itself is what the model needs.

A picture has a **preview**: the plate of it is a fixed square, the picture fills it
(`object-fit: cover`) and keeps its middle (`object-position: center`) — so the row of the
attachments does not jump when a picture of another size comes.

### The terminal and the rights of the tools

The editor holds the tool `run_command` for itself: the model asks for it, and the
editor runs it in the **terminal of the editor** — the commands are visible, and the
output of them comes back to the model.

The terminal is not hidden: a hidden terminal breaks the integration of the shell, and
the `executeCommand` of it needs a shell that is really running.

They stay **out of the history of the system**: the terminal of the agent is transient,
the shell is taught to keep the lines that start with a space out of the history, and
every command of the agent goes into the terminal with that space in front of it.

| Setting | Default | What it does |
|---|---|---|
| `vext.agent.terminal.history` | `suppress` | `suppress` keeps the commands of the agent out of the history of the system, `persist` writes them there as any other command. |

The rights of the tools are asked by the editor: the server of the 0.3.0 asks the user
only when the **server** runs the tool, and a client that holds a tool runs it itself.

| Setting | Default | What it does |
|---|---|---|
| `vext.agent.panel.approval` | `ask` | The rights of the tools the editor holds: `ask` asks about every writing tool and every command, `write` lets the commands go, `all` lets everything go. |

The reading tools never ask: the files of the workspace are read freely.

### The memory of the panel

The panel of the agent is a conversation, and a conversation that is lost when the editor
closes is a conversation that never happened. So the panel keeps two things in the state
of the extension (`globalState` of the host — it survives the restart of the editor, and
it works on a remote machine too):

- the **dialogs** of the past — the questions of the user, the answers of the agent and
  the cards of the tools between them. The button of the clock in the header opens the
  list of them, and a click brings a dialog back into the conversation;
- the **quick settings** — the model, the mode of the work and the scheme of the panel.
  The choice of the user of the last time is the choice of this time.

The dialogs are bounded: the panel keeps the last thirty of them.

### The flat file system

The file system of a run is **flat**: the memory first, the disk after. The idea is the
one of a hand on the keyboard — the code that the work needs is in the memory, and the
rest is marked as "still on the disk".

Before the run, the **preload** reads the project into the memory: the manifests of it,
the source of it and the docs go first (the order of the preload is the order of the
value), and the noisy folders — the build, the dependencies — are walked past. The files
that do not fit stay on the disk, and they are marked.

Every path carries a **note**: `ram` or `disk`. The tools of the editor answer from the
memory, so the work of the run does not wait for the disk; and the program of Code Mode
asks for the note (`fs.note`) and for the card of the preload (`fs.card`) — so it sees
the code of the memory on the palm of its hand, and the rest of the project is marked
as "still on the disk".

The memory dies with the run, and the writing of a file makes it stale.


---

## The settings

| Setting | Default | What it does |
|---|---|---|
| `vext.tempDir` | empty | The temp of the house: the folder of the temporary files of the processes of the editor. Empty takes the **real RAM disk** of the machine (`R:\Temp`) when it is there, and the temp of the system otherwise. |
| `vext.agent.server` | `auto` | The server to start: `auto` tries `ai-serve` and then `ai`, `ai-serve` starts only the package, `ai` only the monolith. |
| `vext.agent.command` | empty | The program to start. Empty takes the program of `vext.agent.server`. |
| `vext.agent.port` | `0` | The port of the bus. `0` takes the port of `serve.json`. |
| `vext.agent.token` | empty | The token of a server that already runs. Empty takes the token of `serve.json`. |
| `vext.agent.launch` | `false` | Start the agent server when no live `serve.json` is found. |
| `vext.agent.approve` | `ask` | The level of the approval sent with every run: `ask`, `read`, `write`, `all`. |
| `vext.agent.transport` | `bus` | The transport of the panel: the bus of the server or the Agent Client Protocol. |
| `vext.agent.panel.theme` | `native` | The scheme of the panel: `native` takes the colours of the theme of the editor, the other three are fixed schemes. |
| `vext.agent.panel.approval` | `ask` | The rights of the tools the editor holds for the agent. |
| `vext.agent.openaiBaseUrl` | empty | `OPENAI_BASE_URL` for a server this extension starts. |
| `vext.agent.openaiApiKey` | empty | `OPENAI_API_KEY` for a server this extension starts. |
| `vext.agent.completion.enabled` | `true` | The ghost text of the completion. |
| `vext.agent.completion.debounceMs` | `350` | The wait after the last edit before the request of the completion. |
| `vext.agent.maxTurns` | `0` | The budget of the turns of a run. A turn is one question of the model to the API. The budget of the mode is the one of the house (`ask` — 8, `plan` — 12, `code` and `auto` — 40, `chat` — 4); this setting replaces it, so the work of a big project gets more room. `0` leaves the budget of the mode as it is, `120` gives the work a hundred and twenty turns. The ceiling of the server is 200. |
| `vext.agent.model` | empty | The model of the agent. Empty takes the model of the house (`model` in the config of the server). Any other name works — the server refuses the models it does not know. |
| `vext.agent.completion.model` | `deepseek/deepseek-v4.1-flash` | The model of the ghost text. It is **separate** from the model of the agent: the completion is a small action, the agent does the work. Any name works — the server refuses the models it does not know. A group (`group:small`) or a family (`family:gemini`) lets the server pick the member that fits the work. |

The model of the agent is the setting of the server (`model` in `~/.ai-serve/config.json`),
and the model of the completion is `completion.model` of the same file. The two are
separate on purpose: the agent reads the project and writes the files, the completion
answers the caret.

The default model of the server is `minimax/minimax-m3.1-flash`; the server falls back to
`moonshotai/kimi-k3` and `openai/gpt-5.1` when the model of the run is not free.

Among the models of the agent there is `deepseek/deepseek-v4.1-flash-1214` — the DeepSeek V4.1
Flash of the 14th of December 2026, the snapshot whose card names the coding agents. Pick it in
the picker of the panel for one run, or name it in `vext.agent.model`. It takes the reasoning
off without a refusal, so the ghost text may name it too (`vext.agent.completion.model`) — it
is the cheaper of the two DeepSeek. The two names differ by the date, and they are two models:
`deepseek/deepseek-v4.1-flash` stays the model of the ghost text by default.

The ghost text comes over the WebSocket of the bus. When the bus does not answer the
request, the extension takes the HTTP route `/v1/complete` of the same server.

The frame of the completion carries the **whole** document, the true place of the caret
and the model of the completion: the bridge of the server cuts the window around the
caret itself, and the answer of the server is already the text to insert — the fence and
the echo of the buffer are gone.

---

## The tools of the editor

Only the editor has the access to the API of the editor, so only the editor can run the
tools of the workspace: the files, the search, the terminal. The extension publishes them
to the bus of the server with the frame `tools.register`, and the server calls them back
with the frame `tool.call`.

The names of the tools carry the name of the client, so two clients may have a tool with
the same name: the tool `read_file` of the client `vscode` is `vscode__read_file`. The
catalog of the editor is the same list as the tools it really runs — the test of the
repository compares them.

| Tool | What it does |
|---|---|
| `list_files` | The files and the directories of a path of the workspace. |
| `read_file` | A text file of the workspace, with the numbered lines. |
| `search_files` | The files that hold a string or a regular expression — or the paths of the files, when `inContent` is false. |
| `write_file` | Write a file of the workspace. |
| `replace_in_file` | Replace a fragment of a file. |
| `delete_file` | Delete a file of the workspace. |
| `copy_path` | Copy a file or a tree of the workspace. |
| `run_command` | One command of the workspace. |
| `run_script` | A script file of the workspace. |

The names are the names of the catalog of the server: the model asks for
`replace_in_file`, and the editor holds exactly that name. The old name `replace_text`
of the monolith of the version `0.2` is still accepted — the server maps it to the name
of the catalog, and the editor does the same.

There are two ways for another AI system to take them.

### The MCP server of the package

The MCP server of `@u2ai/server` shows the tools of the clients of the bus in the same
list as its own tools. The client of MCP asks the server for the list and calls a tool of
the editor by the name with the prefix: `vscode__read_file`.

### The stdio server of the editor

The extension ships a program of its own: `dist/agent-mcp.mjs`. It speaks the Model
Context Protocol over the standard input and the standard output — JSON-RPC 2.0 without an
SDK — and it serves the tools of the editor. The path of the program goes into the
configuration of a client of MCP:

```json
{
  "mcpServers": {
    "vscode": {
      "command": "C:\\Program Files\\Microsoft VS Code\\Code.exe",
      "args": ["C:\\Users\\you\\.vscode\\extensions\\u2re-dev.u2re-toolset\\dist\\agent-mcp.mjs"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

The binary of the host of the extension is Electron, not Node.js, so the environment of
the program says `ELECTRON_RUN_AS_NODE: "1"` — with it the same binary runs the script as
Node.js. A real `node` in the path needs no flag.

The command `Universal AI: Copy the MCP configuration of the editor` writes exactly this
configuration, with the real path of the program and the homes of the server, into the
clipboard.

The program finds the server through the record `serve.json` of the homes of the server:
`AI_SERVE_HOME`/`~/.ai-serve` first, `AI_AGENT_HOME`/`~/.ai-agent` after. It asks the MCP
server of the agent for the tools of the editor and calls them through it. The names lose
the prefix of the client on the way out and get it back on the way in: the client of MCP
sees `read_file` and not `vscode__read_file`.

The program writes nothing to the standard output except the answers of the protocol: a
note about a failure goes to the standard error, so the channel of the protocol stays
clean.

---

## The development

```bash
npm install
npm run compile        # the bundles: dist/extension.mjs and dist/agent-mcp.mjs
npm test               # the tests of vscode-test
npm run check-types    # tsc --noEmit
npm run check-webview  # the scripts of the webviews parse
npm run lint
```

The bundle of the agent server is a program of its own: it must not take the API of the
editor, because the program lives outside of the editor.

### The checks of the agent

The frames of the extension must be the frames of the server, and no unit test can prove
it: the server is a process, and the tests of the extension never start it. So there are
checks that do it, and they need a running server:

```bash
# the server, in its own terminal
cd submodules/u2ai-server && node bin/ai-serve.js serve --headless --port 8765

# the greeting, the tools of the editor and the run against the real server
node scripts/check-server.mjs ws://127.0.0.1:8765 <token>
# the frame of the completion against the real bridge
node scripts/check-complete.mjs ws://127.0.0.1:8765 <token>
# the model of the frame reaches the bridge
node scripts/check-completion-model.mjs ws://127.0.0.1:8765 <token>
# the catalog of the models, as the panel reads it
node scripts/check-models.mjs ws://127.0.0.1:8765 <token>
# the model and the attachment of a run
node scripts/check-model-attachments.mjs ws://127.0.0.1:8765 <token>
# the budget of the turns reaches the loop of the model
node scripts/check-max-turns.mjs ws://127.0.0.1:8765 <token>
# the handshake of the ACP — the agent starts as a child process
node scripts/check-acp.mjs
# the command of the model goes through the terminal of the editor
node scripts/check-terminal.mjs ws://127.0.0.1:8765 <token>
# the drop and the paste of the panel, in a real browser
node scripts/check-panel-input.mjs
# the layout of the panel, in a real browser
node scripts/check-panel-layout.mjs
# the markdown of the answer, and the safety of the page
node scripts/check-markdown.mjs
```

The last three need a browser: the drop, the paste, the layout and the markdown happen in
the page of the panel, and no unit test can show them.

The token is the one of the file `serve.json` of the home of the server.

### The preview of the panel

The panel of the agent is the one part of the extension that no test can see. The preview
renders it with the data of a run, so the UI can be looked at and compared:

```bash
node scripts/preview-agent.mjs native   # native | light | dark | oled
# artifacts/preview-agent-native.html
```
