# Install imbutus-mcp

imbutus-mcp is an MCP server for imbutus.com: it lists machines and runs, reads findings and logs, lists models, sends one chat message, and starts a run (with a yes/no confirmation).

## 1. Get an API key

The user creates an account at https://imbutus.com and copies the API key from their profile page.

## 2. Save and check the key

```bash
npx -y imbutus-mcp setup
```

It asks for the API key, checks it against the API, and saves it to `~/.config/imbutus-mcp/config.json` (mode 600).
Non-interactive form: `IMBUTUS_API_KEY=<key> npx -y imbutus-mcp setup`.

## 3. Add the MCP server

Add this entry to the MCP client config (`cline_mcp_settings.json`, `~/.pi/agent/mcp.json`, or `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "imbutus": {
      "command": "npx",
      "args": ["-y", "imbutus-mcp"],
      "env": {}
    }
  }
}
```

No key in the env is needed when step 2 was done; otherwise set `"env": { "IMBUTUS_API_KEY": "<key>" }`.

## 4. Check

Ask the agent to call `list_models` or `list_machines`. Write tools (`start_run`, `attack_vuln`, `answer_auth`) show a yes/no dialog through MCP elicitation or an OS dialog, and run only on yes.
