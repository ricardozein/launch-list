/**
 * One value of a CSV line. A value that a spreadsheet would read as a formula
 * gets a leading apostrophe, as an email address may begin with "=", "+" or "-".
 */
export function csvCell(value) {
  let text = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** A list as CSV text: email, created_at, notice. */
export function listCsv(rows) {
  return ['email,created_at,notice', ...rows.map((row) => [row.email, row.created_at, row.notice].map(csvCell).join(','))].join('\n') + '\n'
}
