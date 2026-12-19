// Tiny RFC 4180 reader (quoted fields, "" escapes, CR/LF/CRLF line ends, delimiter detection). No library needed.

/** Comma, semicolon or tab: whichever splits the first line into the most columns (outside quotes). */
export function detectDelimiter(text: string): string {
  const nl = text.search(/\r?\n/);
  const line = nl < 0 ? text : text.slice(0, nl);
  let best = ',', most = 0;
  for (const d of [',', '\t', ';']) {
    let n = 0, quoted = false;
    for (const ch of line) { if (ch === '"') quoted = !quoted; else if (ch === d && !quoted) n++; }
    if (n > most) { most = n; best = d; }
  }
  return best;
}

export function parseCsv(input: string, delimiter = detectDelimiter(input)): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input; // byte-order mark from Excel
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
