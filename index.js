import nodemailer from 'nodemailer'
import { loadConfig } from './config.js'
import { EpicClient } from './epic.js'
import { buildReport } from './labs.js'

const sendEmail = async ({ host, port, auth, from, to }, text) => {
  const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth })
  return transporter.sendMail({
    from,
    to,
    subject: `Lab Reports on ${new Date().toDateString()}`,
    text,
  })
}

const getExport = async (epic, config) => {
  const statusUrl = config.statusUrl || await epic.startExport()
  console.log(`Export status URL: ${statusUrl}`)
  try {
    const manifest = await epic.waitForExport(statusUrl)
    return {
      patients: await epic.downloadResources(manifest.output, 'Patient'),
      observations: await epic.downloadResources(manifest.output, 'Observation'),
      problems: await epic.downloadResources(manifest.error, 'OperationOutcome'),
    }
  } catch (error) {
    // By default Epic allows one export per group every 24 hours, so don't lose this one
    console.error(`To pick this export up again, set EPIC_STATUS_URL=${statusUrl}`)
    throw error
  }
}

const main = async () => {
  const config = loadConfig()
  const epic = new EpicClient(config)
  const { patients, observations, problems } = await getExport(epic, config)

  const patientsByReference = Object.fromEntries(patients.map((patient) => [`Patient/${patient.id}`, patient]))
  let report = buildReport(patientsByReference, observations)

  const warnings = problems.flatMap((problem) => problem.issue ?? [])
    .map((issue) => issue.diagnostics ?? issue.details?.text ?? issue.code)
  if (warnings.length) report += `\n\nWarnings From Epic (some data may be missing):\n${warnings.join('\n')}`

  console.log(report)

  if (!config.email) {
    console.log('\nSMTP_HOST is not set, so the report was not emailed.')
    return
  }
  const { messageId } = await sendEmail(config.email, report)
  console.log(`\nEmail sent (${messageId})`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
