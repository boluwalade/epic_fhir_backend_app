import fs from 'fs'
import { randomUUID } from 'crypto'
import { pipeline } from 'stream/promises'
import axios from 'axios'
import jose from 'node-jose'
import ndjson from 'ndjson'

const MAX_FAILURES_IN_A_ROW = 5
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const nowInSecs = () => Math.floor(Date.now() / 1000)

// Axios errors carry the access token and the signed JWT, so only pass on what is safe to log.
const describeError = (action, error) => {
  const status = error.response?.status
  const body = error.response?.data
  const detail = body && !body.pipe ? ` ${typeof body === 'string' ? body : JSON.stringify(body)}` : ''
  const described = new Error(`${action} failed: ${status ? `HTTP ${status}${detail}` : error.message}`)
  described.status = status ?? error.status
  described.retryAfterSecs = Number(error.response?.headers['retry-after'])
  // Worth trying again: network trouble, too many requests, or a server error
  described.temporary = error.temporary ??
    Boolean(error.isAxiosError && (!status || status === 429 || status >= 500))
  return described
}

export class EpicClient {
  constructor(config, { firstWaitMs = 30_000, maxWaitMs = 600_000 } = {}) {
    this.config = config
    this.firstWaitMs = firstWaitMs
    this.maxWaitMs = maxWaitMs
    this.token = null
  }

  async generateJWT() {
    const { keysFile, clientId, tokenEndpoint } = this.config
    if (!fs.existsSync(keysFile)) {
      throw new Error(`${keysFile} not found. Copy in your existing key file, or run "npm run keys" to make a new one.`)
    }
    const keyStore = await jose.JWK.asKeyStore(fs.readFileSync(keysFile, 'utf8'))
    const key = keyStore.get({ use: 'sig' })
    if (!key) throw new Error(`${keysFile} has no key with "use": "sig"`)

    const now = nowInSecs()
    const payload = {
      iss: clientId,
      sub: clientId,
      aud: tokenEndpoint,
      jti: randomUUID(),
      iat: now,
      nbf: now,
      exp: now + 4 * 60, // Epic allows at most 5 minutes
    }
    return jose.JWS.createSign({ format: 'compact', fields: { typ: 'JWT' } }, key)
      .update(JSON.stringify(payload))
      .final()
  }

  // Reuses the token until a minute before it expires. Long exports outlive a single token.
  async getAccessToken() {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await this.generateJWT(),
    })
    try {
      const { data } = await axios.post(this.config.tokenEndpoint, form)
      this.token = { value: data.access_token, expiresAt: Date.now() + ((data.expires_in ?? 300) - 60) * 1000 }
      return this.token.value
    } catch (error) {
      throw describeError('Signing in to Epic', error)
    }
  }

  async get(url, options = {}) {
    const token = await this.getAccessToken()
    return axios.get(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } })
  }

  // Starts the export and returns the URL to check its progress
  async startExport() {
    const { fhirBaseUrl, groupId } = this.config
    try {
      const response = await this.get(`${fhirBaseUrl}/Group/${groupId}/$export`, {
        params: { _type: 'Patient,Observation', _typeFilter: 'Observation?category=laboratory' },
        headers: { Accept: 'application/fhir+json', Prefer: 'respond-async' },
      })
      const statusUrl = response.headers['content-location']
      if (!statusUrl) throw new Error('Epic did not return a status URL')
      return statusUrl
    } catch (error) {
      throw describeError('Starting the export', error)
    }
  }

  // Checks until the export is done, waiting longer each time as Epic recommends.
  // Stops on a permanent error, on repeated temporary errors, or at the time limit.
  async waitForExport(statusUrl) {
    const deadline = Date.now() + this.config.exportTimeoutMs
    let waitMs = this.firstWaitMs
    let failures = 0

    while (true) {
      let retryAfterSecs
      try {
        const response = await this.get(statusUrl)
        if (response.status === 200) return response.data
        failures = 0
        retryAfterSecs = Number(response.headers['retry-after'])
        console.log(`Export in progress: ${response.headers['x-progress'] ?? 'no progress given'}`)
      } catch (error) {
        const described = describeError('Checking the export', error)
        if (!described.temporary) throw described
        // Being asked to slow down is not a failure
        if (described.status !== 429) failures++
        if (failures >= MAX_FAILURES_IN_A_ROW) throw described
        retryAfterSecs = described.retryAfterSecs
        console.log(`${described.message}. Trying again.`)
      }

      const pauseMs = retryAfterSecs > 0 ? retryAfterSecs * 1000 : waitMs
      if (Date.now() + pauseMs > deadline) {
        throw new Error('The export did not finish within the time limit')
      }
      await wait(pauseMs)
      waitMs = Math.min(waitMs * 2, this.maxWaitMs)
    }
  }

  // Downloads every file of one resource type and returns the resources in them
  async downloadResources(files, type) {
    const resources = []
    for (const file of (files ?? []).filter((file) => file.type === type)) {
      try {
        const response = await this.get(file.url, { responseType: 'stream' })
        await pipeline(response.data, ndjson.parse(), async (rows) => {
          for await (const row of rows) resources.push(row)
        })
      } catch (error) {
        throw describeError(`Downloading ${type} data`, error)
      }
    }
    return resources
  }
}
