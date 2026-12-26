# imbutus MCP — status and actions for agents

One dependency-free stdio MCP server over the existing imbutus API, so an agent (pi, Claude, Codex) can answer
"how is it going?" and start or answer runs from anywhere without a shell or a browser. Every tool is an endpoint
the UI already uses, authenticated with the same per-user api key (`x-api-key`). Write tools (`start_run`,
`attack_vuln`, `answer_auth`) ask the user a yes/no question through MCP elicitation first; a client without
elicitation gets a refusal and no action.

| Tool | What it answers |
|---|---|
| `list_models` | model ids with categories; the `imbutus/...` uncensored models | no |
| `chat` | one chat completion from an imbutus model, billed per token | no (per-token) |
| `list_machines` | machines, their status, and the reason a machine is not running |
| `list_runs` | recent runs (`machine`, `status`, `limit`) with step cursor and waiting reason |
| `run_status` | one run: plan, cursor, spend, the auth question it is parked on |
| `target_vulns` | the recorded vulnerabilities for one target (short id, kind, title, status) |
| `machine_summary` | the machine-page digest: active/queued/stopped runs and counts |

## Use it

```bash
npx -y github:imbutus/imbutus-mcp setup        # paste your api key once; it checks the key and saves it (mode 600)
npx -y github:imbutus/imbutus-mcp setup --pi   # also writes the entry into ~/.pi/agent/mcp.json
```

The entry it registers is the same for every MCP client:

```json
{ "mcpServers": { "imbutus": { "command": "npx", "args": ["-y", "github:imbutus/imbutus-mcp"], "env": {} } } }
```

For Claude Desktop, paste that block into `~/Library/Application Support/Claude/claude_desktop_config.json`.
For a local checkout instead of npm: `IMBUTUS_API_KEY=<key> node imbutus-mcp.js`.

## Tools

| Tool | What it answers | Spends? |
|---|---|---|
| `list_models` | model ids with categories; the `imbutus/...` uncensored models | no |
| `chat` | one chat completion from an imbutus model, billed per token | no (per-token) |
| `list_machines` | machines, status, tier and its concurrency, live running count | no |
| `list_runs` | recent runs, filter by machine/status | no |
| `run_status` | one run: plan, cursor, spend, pending auth question | no |
| `target_vulns` | recorded vulnerabilities for one target | no |
| `run_log` | trace tail of one run: command, output, verdict | no |
| `machine_summary` | machine page digest and tmux sessions | no |
| `start_run` | start a run on a machine | asks yes/no |
| `attack_vuln` | attack one recorded finding | asks yes/no |
| `answer_auth` | answer a run's sign-in request with credentials | asks yes/no |

Write tools ask the user a yes/no question: through MCP elicitation when the client supports it, otherwise an OS
dialog (macOS `osascript`, Linux `zenity`/`kdialog`). The tool runs only on yes; no prompt available means `refused`.
