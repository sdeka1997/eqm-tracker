export function readRecords(text) {
  const records = []
  let row = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n'
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') quoted = false
      else field += char
    } else if (char === '"' && !field) {
      quoted = true
    } else if (char === ',' || char === '\n') {
      row.push(field.trim())
      field = ''
      if (char === '\n') {
        if (row.some(Boolean)) records.push(row)
        row = []
      }
    } else {
      field += char
    }
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted field.')
  return records
}

