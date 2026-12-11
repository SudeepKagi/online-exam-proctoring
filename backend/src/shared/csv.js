'use strict'

/**
 * Safely encodes a CSV cell value, escaping quotes and neutralizing spreadsheet formula injection.
 */
function csvCell(value) {
  const str = String(value ?? '')
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str
  return `"${safe.replace(/"/g, '""')}"`
}

module.exports = { csvCell }
