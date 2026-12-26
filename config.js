import fs from 'fs'

export const loadConfig = () => {
  if (fs.existsSync('.env')) process.loadEnvFile('.env')
  const env = process.env

  const timeoutMinutes = Number(env.EXPORT_TIMEOUT_MINUTES || 120)
  if (!(timeoutMinutes > 0)) {
    throw new Error('EXPORT_TIMEOUT_MINUTES must be a number greater than 0')
  }

  const config = {
    clientId: env.EPIC_CLIENT_ID || '74d0430d-8e9a-491c-9d2b-c1ae4885134c',
    tokenEndpoint: env.EPIC_TOKEN_URL || 'https://fhir.epic.com/interconnect-fhir-oauth/oauth2/token',
    fhirBaseUrl: env.EPIC_FHIR_BASE_URL || 'https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4',
    groupId: env.EPIC_GROUP_ID || 'e3iabhmS8rsueyz7vaimuiaSmfGvi.QwjVXJANlPOgR83',
    keysFile: env.EPIC_KEYS_FILE || 'keys.json',
    statusUrl: env.EPIC_STATUS_URL,
    exportTimeoutMs: timeoutMinutes * 60 * 1000,
    email: null,
  }

  if (env.SMTP_HOST) {
    const missing = ['REPORT_FROM', 'REPORT_TO'].filter((name) => !env[name])
    if (missing.length) throw new Error(`SMTP_HOST is set, but ${missing.join(' and ')} is missing`)
    config.email = {
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      from: env.REPORT_FROM,
      to: env.REPORT_TO,
    }
  }
  return config
}
