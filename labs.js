// Sorts a lab result by its own reference range. Anything that can't be judged
// safely is "unclassified", so that it is never reported as normal or abnormal.
export const classifyObservation = (resource) => {
  const unclassified = (reason) => ({ status: 'unclassified', reason })

  const quantity = resource?.valueQuantity
  const value = quantity?.value
  if (typeof value !== 'number') return unclassified('No numeric result')
  if (quantity.comparator) return unclassified(`Result is not exact (${quantity.comparator}${value})`)

  const ranges = resource.referenceRange ?? []
  if (ranges.length === 0) return unclassified('No reference range found')
  if (ranges.length > 1) return unclassified('More than one reference range')

  const { low, high } = ranges[0]
  const hasLow = typeof low?.value === 'number'
  const hasHigh = typeof high?.value === 'number'
  if (!hasLow && !hasHigh) return unclassified('Reference range has no numeric limits')

  const differentUnit = [low, high].some((limit) => limit?.unit && quantity.unit && limit.unit !== quantity.unit)
  if (differentUnit) return unclassified('Result and reference range use different units')

  if (hasLow && value < low.value) return { status: 'abnormal', reason: 'Below reference range' }
  if (hasHigh && value > high.value) return { status: 'abnormal', reason: 'Above reference range' }
  return { status: 'normal', reason: 'Within reference range' }
}

const describe = (observation, patients, reason) => {
  const patient = patients[observation.subject?.reference]
  const name = observation.code?.text ?? observation.code?.coding?.[0]?.display ?? 'Unnamed test'
  const { value, unit, comparator = '' } = observation.valueQuantity ?? {}
  const result = value === undefined ? '' : `: ${comparator}${value}${unit ? ` ${unit}` : ''}`
  return `${name}${result}. Reason: ${reason}. ` +
    `Patient Name: ${patient?.name?.[0]?.text ?? 'Unknown'}, Patient ID: ${patient?.id ?? 'Unknown'}`
}

export const buildReport = (patients, observations, date = new Date()) => {
  const lines = { abnormal: [], normal: [], unclassified: [] }
  for (const observation of observations) {
    const { status, reason } = classifyObservation(observation)
    lines[status].push(describe(observation, patients, reason))
  }
  const section = (title, items) => `${title} (${items.length}):\n${items.join('\n') || 'None'}`
  return [
    `Results of lab tests in sandbox (Date: ${date.toISOString()})`,
    section('Abnormal Observations', lines.abnormal),
    section('Normal Observations', lines.normal),
    section('Could Not Be Classified', lines.unclassified),
  ].join('\n\n')
}
