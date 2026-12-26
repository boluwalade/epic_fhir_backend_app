// Runs the real app against a simulated Epic server
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import jose from 'node-jose'
import { EpicClient } from '../epic.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const run = (script, cwd, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(root, script)], { cwd, env: { PATH: process.env.PATH, ...env } },
    (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }))
})

const setUp = async (t, { status, expiresIn = 3600 } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epic-app-'))
  assert.equal((await run('scripts/generate-keys.js', dir)).code, 0)
  const publicKeys = await jose.JWK.asKeyStore(fs.readFileSync(path.join(dir, 'jwks.json'), 'utf8'))
  const calls = { token: 0, status: 0, kickoff: null, claims: null }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const base = `http://127.0.0.1:${server.address().port}`
    const send = (code, body = '', headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (url.pathname === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      const verified = await jose.JWS.createVerify(publicKeys).verify(new URLSearchParams(body).get('client_assertion'))
      calls.claims = { header: verified.header, payload: JSON.parse(verified.payload) }
      return send(200, { access_token: `token-${++calls.token}`, expires_in: expiresIn })
    }
    if (!/^Bearer token-/.test(req.headers.authorization ?? '')) return send(401)
    if (url.pathname.endsWith('/$export')) {
      calls.kickoff = { query: url.searchParams, prefer: req.headers.prefer }
      return send(202, '', { 'Content-Location': `${base}/status` })
    }
    if (url.pathname === '/status') {
      calls.status++
      const early = status?.(calls.status)
      if (early) return send(early.code, early.body, early.headers)
      return send(200, {
        output: [
          { type: 'Observation', url: `${base}/labs-1` },
          { type: 'Patient', url: `${base}/patients` },
          { type: 'Observation', url: `${base}/labs-2` },
        ],
        error: [{ type: 'OperationOutcome', url: `${base}/errors` }],
      })
    }
    const lab = (name, value, low, high) => JSON.stringify({
      resourceType: 'Observation', code: { text: name }, subject: { reference: 'Patient/p1' },
      valueQuantity: { value, unit: 'u' }, referenceRange: [{ low: { value: low }, high: { value: high } }],
    })
    const files = {
      '/patients': '{"resourceType":"Patient","id":"p1","name":[{"text":"Test Person"}]}\n',
      '/labs-1': `${lab('Zero lab', 0, 0, 5)}\n${lab('High lab', 9, 0, 5)}\n`,
      '/labs-2': lab('Last lab', 2, 1, 5),
      '/errors': '{"issue":[{"diagnostics":"Something was withheld"}]}\n',
    }
    return files[url.pathname] ? send(200, files[url.pathname]) : send(404)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(dir, { recursive: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const env = { EPIC_TOKEN_URL: `${base}/token`, EPIC_FHIR_BASE_URL: base }
  const client = new EpicClient({
    clientId: 'c', tokenEndpoint: `${base}/token`, fhirBaseUrl: base, groupId: 'g',
    keysFile: path.join(dir, 'keys.json'), exportTimeoutMs: 2000,
  }, { firstWaitMs: 5, maxWaitMs: 20 })
  return { dir, base, env, calls, client }
}

test('exports, sorts and prints the report', async (t) => {
  const { dir, env, calls } = await setUp(t)
  const { code, stdout, stderr } = await run('index.js', dir, env)
  assert.equal(code, 0, stderr)
  assert.match(stdout, /Abnormal Observations \(1\):\nHigh lab: 9 u.*Test Person/)
  assert.match(stdout, /Normal Observations \(2\):\nZero lab: 0 u.*\nLast lab: 2 u/)
  assert.match(stdout, /Something was withheld/)
  assert.match(stdout, /not emailed/)
  assert.equal(calls.kickoff.prefer, 'respond-async')
  assert.equal(calls.kickoff.query.get('_typeFilter'), 'Observation?category=laboratory')
  const { header, payload } = calls.claims
  assert.equal(header.alg, 'RS384')
  assert.ok(header.kid)
  assert.equal(payload.iss, payload.sub)
  assert.ok(payload.exp - payload.iat <= 300)
})

test('emails the report when SMTP is set up', async (t) => {
  const { dir, env } = await setUp(t)
  let received = ''
  const smtp = net.createServer((socket) => {
    let inBody = false
    socket.write('220 test\r\n')
    socket.on('data', (chunk) => {
      const text = chunk.toString()
      received += text
      if (inBody) {
        if (/\r\n\.\r\n$/.test(received)) { inBody = false; socket.write('250 ok\r\n') }
      } else if (/^DATA/.test(text)) { inBody = true; socket.write('354 go\r\n') }
      else if (/^QUIT/.test(text)) socket.end('221 bye\r\n')
      else socket.write('250 ok\r\n')
    })
  })
  await new Promise((resolve) => smtp.listen(0, '127.0.0.1', resolve))
  t.after(() => smtp.close())
  const { code, stdout, stderr } = await run('index.js', dir, {
    ...env, SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port),
    REPORT_FROM: 'from@example.com', REPORT_TO: 'to@example.com',
  })
  assert.equal(code, 0, stderr)
  assert.match(stdout, /Email sent/)
  assert.match(received, /RCPT TO:<to@example\.com>/)
  assert.match(received, /High lab: 9 u/)
})

test('picks up an earlier export without starting a new one', async (t) => {
  const { dir, base, env, calls } = await setUp(t)
  const { code } = await run('index.js', dir, { ...env, EPIC_STATUS_URL: `${base}/status` })
  assert.equal(code, 0)
  assert.equal(calls.kickoff, null)
})

test('explains a missing key file', async (t) => {
  const { dir, env } = await setUp(t)
  fs.rmSync(path.join(dir, 'keys.json'))
  const { code, stderr } = await run('index.js', dir, env)
  assert.equal(code, 1)
  assert.match(stderr, /keys\.json not found/)
})

test('never overwrites an existing key', async (t) => {
  const { dir } = await setUp(t)
  const before = fs.readFileSync(path.join(dir, 'keys.json'), 'utf8')
  assert.equal((await run('scripts/generate-keys.js', dir)).code, 1)
  assert.equal(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8'), before)
})

test('keeps waiting through progress, rate limits and brief errors', async (t) => {
  const early = [{ code: 202 }, { code: 429 }, { code: 503 }]
  const { client, base, calls } = await setUp(t, { status: (n) => early[n - 1] })
  assert.equal((await client.waitForExport(`${base}/status`)).output.length, 3)
  assert.equal(calls.status, 4)
})

test('stops at once on a permanent error', async (t) => {
  const { client, base, calls } = await setUp(t, { status: () => ({ code: 404, body: 'gone' }) })
  await assert.rejects(client.waitForExport(`${base}/status`), /HTTP 404 gone/)
  assert.equal(calls.status, 1)
})

test('stops after five server errors in a row', async (t) => {
  const { client, base, calls } = await setUp(t, { status: () => ({ code: 500 }) })
  await assert.rejects(client.waitForExport(`${base}/status`), /HTTP 500/)
  assert.equal(calls.status, 5)
})

test('stops at the time limit', async (t) => {
  const { client, base } = await setUp(t, { status: () => ({ code: 202 }) })
  client.config.exportTimeoutMs = 100
  await assert.rejects(client.waitForExport(`${base}/status`), /time limit/)
})

test('gets a new token when the old one is about to expire', async (t) => {
  const { client, base, calls } = await setUp(t, { expiresIn: 30, status: (n) => n < 3 && { code: 202 } })
  await client.waitForExport(`${base}/status`)
  assert.equal(calls.token, 3)
})
