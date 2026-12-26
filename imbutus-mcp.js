#!/usr/bin/env node
// imbutus-mcp — an MCP server over the imbutus API, so any agent (pi, Claude, Codex) can answer
// "how is it going?" and start or answer runs from anywhere without a shell or a browser.
//
// Why MCP and not another web page: the question is asked by AGENTS, and MCP is the one interface every one of
// them already speaks. The data is already there — every tool below is an existing endpoint, authenticated with the
// same per-user api key the UI uses (`x-api-key`, handlers/auth.go). Read tools run at once; every WRITE tool
// (`start_run`, `attack_vuln`, `answer_auth`) asks the user a yes/no question through MCP elicitation first.
//
// No dependencies on purpose: MCP over stdio is JSON-RPC 2.0 with three methods, and a supply chain for that is a
// risk with none of the benefit.
//
// Set up once:  npx imbutus-mcp setup        (asks for the API key, checks it, saves it to ~/.config/imbutus-mcp/config.json)
// Register:     npx imbutus-mcp setup --pi   (also adds the entry to ~/.pi/agent/mcp.json)
// Start:        node mcp/imbutus-mcp.js      (stdio; key from IMBUTUS_API_KEY or the saved config)
const fs = require('fs')
const os = require('os')
const path = require('path')
const API = (process.env.IMBUTUS_API_BASE || 'https://imbutus.com/api').replace(/\/+$/, '')
// The OpenAI-compatible endpoints live at the site root (/v1/...), not under /api.
const ROOT = API.replace(/\/api$/, '')
const VERSION = '1.2.5'
const CONFIG_PATH = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'imbutus-mcp', 'config.json')

function savedKey() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).api_key || '' } catch { return '' }
}
const KEY = process.env.IMBUTUS_API_KEY || savedKey()

async function api(path) {
  if (!KEY) throw new Error('no API key: run `npx imbutus-mcp setup` once')
  const res = await fetch(API + path, { headers: { 'x-api-key': KEY } })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = { error: text.slice(0, 400) } }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`)
  return body
}

// One line per run is what "how is it going" means at a glance: who, what, where, and why it is sitting still.
function runLine(r) {
  const steps = (r.steps || []).length
  const pos = r.step_position ?? 0
  const why = r.waiting_reason ? ` — ${r.waiting_reason}` : ''
  const auth = r.auth_kind ? ` [asking: ${r.auth_kind} ${r.auth_target || ''}]` : ''
  return `${String(r.id).slice(0, 8)} ${r.status} ${pos}/${steps} ${r.command} ${r.target}${why}${auth}`
}

const TOOLS = [
  {
    name: 'list_models',
    description: 'Model ids on my account: the imbutus/... uncensored models with categories (cheap, general, coding, offsec) and the compatibility aliases.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      if (!KEY) throw new Error('no API key: run `npx imbutus-mcp setup` once')
      const res = await fetch(`${ROOT}/v1/models`, { headers: { 'x-api-key': KEY } })
      const body = await res.text()
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`)
      const d = JSON.parse(body)
      const rows = (d.data || []).map((m) => m.id)
      return rows.length ? rows.join('\n') : 'no models'
    },
  },
  {
    name: 'chat',
    description: 'One chat completion from an imbutus model (OpenAI-compatible, billed per token on my balance). Pass a model id from list_models or omit it for the default cheap model.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'the user message' },
        model: { type: 'string', description: 'model id; default imbutus/deepseek-v4.1-flash-slow-1214-abliterated' },
        max_tokens: { type: 'number' },
      },
      required: ['text'],
    },
    run: async ({ text, model = 'imbutus/deepseek-v4.1-flash-slow-1214-abliterated', max_tokens }) => {
      const res = await fetch(`${ROOT}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: text }], max_tokens }),
      })
      const body = await res.text()
      if (!res.ok) return `HTTP ${res.status}: ${body.slice(0, 400)}`
      try { return JSON.parse(body).choices?.[0]?.message?.content ?? body.slice(0, 400) } catch { return body.slice(0, 400) }
    },
  },
  {
    name: 'list_machines',
    description: 'Kali machines on my account: id, name, ip, status, tier with the concurrency that tier buys (high = 6 runs, 2 browsers), how many runs are running right now, and the reason a machine is not running.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => {
      // Tier AND the concurrency it buys are part of the answer: "high" means 6 runs and 2 browsers, and an agent that
      // cannot see the tier will happily believe a one-run pod is a six-run pod.
      const d = await api('/kali')
      const caps = {}
      try {
        for (const t of (await api('/kali/tiers')).tiers || []) caps[t.id] = `${t.max_runs} runs, ${t.max_browser} browser(s)`
      } catch { /* tier list is a nicety; the machine list is the answer */ }
      // LIVE concurrency as well: a tier that SAYS six runs is only useful if runs actually get slots. `running` counts
      // the machine's runs that are running right now, so "6 runs in parallel • 2 browsers" can be confirmed, not trusted.
      let running = {}
      try {
        const rs = (await api('/commands/runs')).runs || []
        for (const r of rs) if (r.status === 'running' && r.machine_id) running[r.machine_id] = (running[r.machine_id] || 0) + 1
      } catch { /* the machine list is still the answer */ }
      const rows = (d.machines || []).map((m) => {
        const cap = caps[m.tier] ? ` [${caps[m.tier]}]` : ''
        return `${m.id} ${m.name} ${m.ip_address} ${m.status} tier=${m.tier || '?'}${cap} running=${running[m.id] || 0} ${m.status_reason || ''}`.replace(/\s+/g, ' ').trim()
      })
      return rows.length ? rows.join('\n') : 'no machines'
    },
  },
  {
    name: 'list_runs',
    description: 'Recent command runs, newest first. Optionally filter by machine id and/or status (running, waiting_user, done, failed, stopped, incomplete).',
    inputSchema: {
      type: 'object',
      properties: {
        machine: { type: 'string', description: 'machine id (full or first 8 chars)' },
        status: { type: 'string', description: 'only runs in this status' },
        limit: { type: 'number', description: 'how many rows, default 20' },
      },
    },
    run: async ({ machine = '', status = '', limit = 20 } = {}) => {
      const d = await api('/commands/runs')
      const rows = (d.runs || d || [])
        .filter((r) => !machine || String(r.machine_id || '').startsWith(machine))
        .filter((r) => !status || r.status === status)
        .slice(0, Math.max(1, Math.min(200, Number(limit) || 20)))
      return rows.length ? rows.map(runLine).join('\n') : 'no runs'
    },
  },
  {
    name: 'run_status',
    description: 'One run in full: status, step cursor, plan, waiting reason, the auth question it is parked on, and its recent trace lines.',
    inputSchema: { type: 'object', properties: { run_id: { type: 'string' } }, required: ['run_id'] },
    run: async ({ run_id }) => {
      // A FOCUSED RUN IS NOT IN THE LIST (it is the finding's own card), so asking the list by prefix could never find
      // the run an agent had just started: "no run starting with 0f98f721" for a live run (measured 2026-10-31). Ask
      // for that id explicitly, and fall back to the list only when the id is a prefix rather than a full id.
      let r = null
      try {
        const one = await api(`/commands/runs?id=${encodeURIComponent(run_id)}`)
        r = (one.runs || []).find((x) => String(x.id).startsWith(run_id))
      } catch { /* older backend: fall through to the list */ }
      if (!r) {
        const d = await api('/commands/runs')
        r = (d.runs || d || []).find((x) => String(x.id).startsWith(run_id))
      }
      if (!r) return `no run starting with ${run_id}`
      const out = [runLine(r), 'plan: ' + (r.steps || []).join(' → ')]
      if (r.auth_kind) out.push(`parked asking: kind=${r.auth_kind} target=${r.auth_target || ''} ${r.auth_message || ''}`)
      if (r.spent_usd != null) out.push(`spent: $${Number(r.spent_usd).toFixed(4)} of $${Number(r.budget_usd || 0).toFixed(2)}`)
      return out.join('\n')
    },
  },
  {
    name: 'target_vulns',
    description: 'The vulnerabilities recorded for one target on a machine (the list the target page shows): short id, kind, title, status.',
    inputSchema: {
      type: 'object',
      properties: { machine: { type: 'string' }, target: { type: 'string' } },
      required: ['machine', 'target'],
    },
    run: async ({ machine, target }) => {
      const rows = await machineOf(machine)
      const d = await api(`/kali/${rows.id}/vulns?target=${encodeURIComponent(target)}`)
      const list = d.vulns || d.rows || []
      if (!list.length) return 'no vulnerabilities recorded for ' + target
      // The access id + its command are what make a finding USABLE: without them "use acc-247" has nothing behind it.
      // THE MAP RETURNS A STRING, and the call to .trim() belongs to THAT string — it used to be applied to the
      // array (.map(...).trim()), which is a syntax error, so the whole MCP server file failed to parse (measured
      // 2026-10-31: `node --check mcp/imbutus-mcp.js` → SyntaxError: Unexpected token ')'). A tool file that does not
      // load is every tool gone, not one.
      return list
        .map((v) =>
          (`${v.access_id || 'acc-' + (v.short_id || v.id)} ${v.kind || ''} ${(v.title || v.value || '').slice(0, 100)} [${v.status || 'open'}]${v.access_cmd ? ' · ' + v.access_cmd : ' · manual (no single command)'}` +
            (v.access_how ? `\n    how: ${v.access_how}` : '') +
            (v.access_example ? `\n    example: ${v.access_example}` : '')).trim(),
        )
        .join('\n')
    },
  },
  {
    confirm: true,
    // WRITE. The one action an autonomous loop cannot do for itself is a human pasting a cookie — so it answers a run's
    // sign-in request with CREDENTIALS, and the platform performs the login (CSRF-aware static form, browser agent as
    // fallback). No cookie field: the agent must never invent session material.
    name: 'answer_auth',
    description: 'Answer a run\'s pending sign-in request with a username and password (the platform logs in itself). Use the credentials the brief gives for the target; never paste a cookie you did not receive.',
    inputSchema: {
      type: 'object',
      properties: {
        run_id: { type: 'string' },
        username: { type: 'string' },
        password: { type: 'string' },
        login_url: { type: 'string', description: 'the target\'s login page, e.g. http://host/login.php' },
      },
      required: ['run_id', 'username', 'password'],
    },
    run: async ({ run_id, username, password, login_url = '' }) => {
      const res = await fetch(`${API}/commands/runs/${run_id}/auth`, {
        method: 'POST',
        headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, login_url }),
      })
      const body = await res.text()
      return `HTTP ${res.status}: ${body.slice(0, 400)}`
    },
  },
  {
    confirm: true,
    // WRITE. Start a run with a narrowed step list — how the loop tests ONE vuln class at a time.
    name: 'start_run',
    description: 'Start (or restart) a command run on a machine. steps restricts it to exactly those step codes; sign_in asks for / uses a session and is OFF unless you pass it — a scan that does not need a session must not park on a login.',
    inputSchema: {
      type: 'object',
      properties: {
        machine: { type: 'string', description: 'machine id or name' },
        command: { type: 'string', description: 'e.g. recon:web, attack, hack' },
        target: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' }, description: 'step codes; empty = the command\'s whole plan' },
        sign_in: { type: 'boolean' },
      },
      required: ['machine', 'command', 'target'],
    },
    // sign_in is opt-in: as a default it parked EVERY run on a login page (measured 2026-11-04 08:47Z, DVGA :5013
    // graphql_scan sat in waiting_user for a session the scan never uses, and the browser login could not fill a
    // GraphQL mutation). A run that needs a session says so and gets answered; the rest must simply start.
    run: async ({ machine, command, target, steps = [], sign_in = false }) => {
      const m = await machineOf(machine)
      const res = await fetch(`${API}/kali/${m.id}/runs/resume`, {
        method: 'POST',
        headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, target, restart: true, sign_in: !!sign_in, only_steps: steps }),
      })
      const body = await res.text()
      return `HTTP ${res.status}: ${body.slice(0, 400)}`
    },
  },
  {
    confirm: true,
    // WRITE. The per-vuln cycle starts here: `access` on ONE recorded finding. Separate runs per finding is the platform
    // rule (the focus is part of the subject), so the loop calls this once per vuln and waits for that run.
    name: 'attack_vuln',
    description: 'Start an attack on ONE recorded vulnerability of a target: command is validate | access | dos. Returns the run id; watch it with run_status until it stops.',
    inputSchema: {
      type: 'object',
      properties: {
        machine: { type: 'string', description: 'machine id or name' },
        vuln: { type: 'string', description: 'the finding short id (the # on the card)' },
        command: { type: 'string', enum: ['validate', 'access', 'dos'] },
      },
      required: ['machine', 'vuln'],
    },
    run: async ({ machine, vuln, command = 'access' }) => {
      const m = await machineOf(machine)
      const res = await fetch(`${API}/kali/${m.id}/vulnerabilities/${encodeURIComponent(vuln)}/command`, {
        method: 'POST',
        headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ command }),
      })
      const body = await res.text()
      return `HTTP ${res.status}: ${body.slice(0, 400)}`
    },
  },
  {
    // THE ONE THAT MAKES FIXING POSSIBLE: what the run's steps actually printed. Without it an agent sees
    // "access done, no proof" and can only guess why (2026-10-30: the proof was in the log and already discarded by a
    // verdict bug).
    name: 'run_log',
    description: 'The trace tail of one run from the Kali machine: the exact command of each step, its output and the verdict. Read this BEFORE concluding why an attack failed.',
    inputSchema: { type: 'object', properties: { run_id: { type: 'string' }, chars: { type: 'number' } }, required: ['run_id'] },
    run: async ({ run_id }) => {
      const res = await fetch(`${API}/commands/runs/${run_id}/log`, { headers: { 'x-api-key': KEY } })
      const text = await res.text()
      if (!res.ok) return `HTTP ${res.status}: ${text.slice(0, 300)}`
      let d
      try { d = JSON.parse(text) } catch { return text.slice(0, 400) }
      return `run ${String(d.run).slice(0, 8)} ${d.status} ${d.command} ${d.target}\nlog ${d.path} (tail ${d.truncated_to} bytes)\n${d.log}`
    },
  },
  {
    name: 'machine_summary',
    description: 'The machine digest the machine page renders: active runs, queued runs, target count, recorded findings and the tmux sessions the pod reports.',
    inputSchema: { type: 'object', properties: { machine: { type: 'string' } }, required: ['machine'] },
    run: async ({ machine }) => {
      const m = await machineOf(machine)
      const d = await api(`/kali/${m.id}/runs`)
      const counts = d.counts || {}
      const out = [`${m.id} ${m.name} ${m.ip_address} ${m.status}`, 'counts: ' + JSON.stringify(counts)]
      for (const k of ['active', 'queued', 'stopped', 'done', 'failed']) {
        const rows = d[k] || []
        if (rows.length) out.push(`${k}: ` + rows.map((r) => `${String(r.id).slice(0, 8)} ${r.command} ${r.target} ${r.status || ''}`.trim()).join(' | '))
      }
      return out.join('\n')
    },
  },
]

async function machineOf(idOrName) {
  const d = await api('/kali')
  const m = (d.machines || []).find((x) => x.id === idOrName || x.id.startsWith(idOrName) || x.name === idOrName)
  if (!m) throw new Error(`no machine matching ${idOrName}`)
  return m
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

// User approval for write tools: the server sends `elicitation/create` back to the client, the client shows the
// user a form, and the tool runs only on accept with the box ticked. No client support = refusal, never a silent run.
let clientElicit = false
let elicitSeq = 0
const elicitWaiters = new Map()

function askUser(message) {
  if (!clientElicit) return Promise.resolve({ action: 'unsupported' })
  const id = `imbutus-elicit-${++elicitSeq}`
  return new Promise((resolve) => {
    elicitWaiters.set(id, resolve)
    send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: {
      message,
      requestedSchema: {
        type: 'object',
        properties: { confirm: { type: 'boolean', title: 'Approve', description: 'Tick to allow this action' } },
        required: ['confirm'],
      },
    } })
  })
}

function osDialog(question) {
  const { spawnSync } = require('child_process')
  try {
    if (process.platform === 'darwin') {
      const q = question.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      const r = spawnSync('osascript', ['-e', `display dialog "${q}" buttons {"No", "Yes"} default button "No" with title "imbutus-mcp"`], { encoding: 'utf8' })
      return r.status === 0 && /button returned:Yes/.test(r.stdout) ? true : false
    }
    if (process.platform === 'linux') {
      for (const [bin, args] of [['zenity', ['--question', '--text', question]], ['kdialog', ['--yesno', question]]]) {
        const r = spawnSync(bin, args)
        if (!r.error) return r.status === 0
      }
    }
  } catch {}
  return null
}

async function confirmWrite(tool, args) {
  const question = `imbutus: run ${tool.name} with ${JSON.stringify(args)} on this account?`
  if (clientElicit) {
    const text = await askUser(question)
    if (text.action === 'accept' && text.content && text.content.confirm === true) return ''
    return `declined by user: ${tool.name} was not run`
  }
  const ok = osDialog(question)
  if (ok === null) {
    return `refused: no confirmation prompt available (client lacks MCP elicitation and no OS dialog tool found) — ${tool.name} was not run`
  }
  return ok ? '' : `declined by user: ${tool.name} was not run`
}

async function handle(req) {
  const { id, method, params } = req
  try {
    if (method === 'initialize') {
      clientElicit = !!(params?.capabilities?.elicitation)
      return send({ jsonrpc: '2.0', id, result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'imbutus', version: VERSION },
      } })
    }
    if (method === 'tools/list') {
      return send({ jsonrpc: '2.0', id, result: {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      } })
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name)
      if (!tool) throw new Error(`unknown tool ${params?.name}`)
      if (tool.confirm) {
        const refused = await confirmWrite(tool, params.arguments || {})
        if (refused) return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: refused }], isError: true } })
      }
      const text = await tool.run(params.arguments || {})
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(text) }] } })
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
    // Notifications (initialized, cancelled) carry no id and expect no answer.
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  } catch (e) {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'error: ' + e.message }], isError: true } })
  }
}

async function setup() {
  const readline = require('readline')
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())))
  console.error('imbutus-mcp setup — get your key at https://imbutus.com (profile → API key)')
  const key = process.env.IMBUTUS_API_KEY || (await ask('Paste your API key: '))
  rl.close()
  if (!key) { console.error('no key given — nothing saved'); process.exit(1) }
  const res = await fetch(API + '/kali', { headers: { 'x-api-key': key } }).catch((e) => ({ ok: false, status: 0, statusText: e.message }))
  if (!res.ok) { console.error(`key check failed: HTTP ${res.status} ${res.statusText} — nothing saved`); process.exit(1) }
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ api_key: key }, null, 2) + '\n', { mode: 0o600 })
  console.error(`saved ${CONFIG_PATH} (mode 600)`)
  const entry = { command: 'npx', args: ['-y', 'github:imbutus/imbutus-mcp'], env: {} }
  const piCfg = path.join(os.homedir(), '.pi', 'agent', 'mcp.json')
  let wrote = false
  if (process.argv.includes('--pi')) {
    let doc = { mcpServers: {} }
    try { doc = JSON.parse(fs.readFileSync(piCfg, 'utf8')) } catch {}
    doc.mcpServers = doc.mcpServers || {}
    doc.mcpServers.imbutus = entry
    fs.mkdirSync(path.dirname(piCfg), { recursive: true })
    fs.writeFileSync(piCfg, JSON.stringify(doc, null, 2) + '\n')
    wrote = true
    console.error(`registered in ${piCfg}`)
  }
  console.error('')
  console.error('MCP entry (Claude Desktop: ~/Library/Application Support/Claude/claude_desktop_config.json, pi: ~/.pi/agent/mcp.json):')
  console.error(JSON.stringify({ mcpServers: { imbutus: entry } }, null, 2))
  if (!wrote) console.error('\nRun `npx imbutus-mcp setup --pi` to write the pi config for you.')
}

function usage() {
  console.error('imbutus-mcp — MCP server for imbutus.com (status and runs for AI agents)')
  console.error('')
  console.error('  npx imbutus-mcp setup [--pi]   save and check your API key; --pi registers it in pi')
  console.error('  npx imbutus-mcp                start the MCP server (stdio; needs a saved key or IMBUTUS_API_KEY)')
  console.error('')
  console.error(`config: ${CONFIG_PATH}`)
}

if (process.argv[2] === 'setup') {
  setup()
} else if (process.argv[2] === '--help' || process.argv[2] === '-h' || process.argv[2] === 'help') {
  usage()
  process.exit(0)
} else {
  startServer()
}

function startServer() {
// No key: the server still starts and answers tools/list (so registries and introspection checks can see the tools);
// every tool call returns the setup hint instead of a result.

// stdin closing must not cut a request short: the answer is an HTTP round trip, and exiting on 'end' killed every
// tools/call that was still in flight (the client then saw silence and retried). Track pending calls instead.
let pending = 0
let closing = false
function maybeExit() {
  if (closing && pending === 0) process.exit(0)
}

let buf = ''
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    let req
    try { req = JSON.parse(line) } catch { continue }
    // A reply to our own elicitation request carries an id we issued and no method.
    if (req.method === undefined && req.id !== undefined && elicitWaiters.has(req.id)) {
      const resolve = elicitWaiters.get(req.id)
      elicitWaiters.delete(req.id)
      resolve(req.error ? { action: 'cancel' } : (req.result || { action: 'cancel' }))
      continue
    }
    pending++
    handle(req).finally(() => { pending--; maybeExit() })
  }
})
process.stdin.on('end', () => { closing = true; maybeExit() })
}
