'use strict';
// Excel in the browser: read an uploaded questions workbook, and build the locked
// results workbook. ExcelJS is large, so it loads only when first needed.

let excelLoading = null;
function loadExcel() {
  if (!excelLoading) {
    excelLoading = new Promise((resolve, reject) => {
      const s = el('script', { src: '/vendor/exceljs.min.js' });
      s.onload = () => resolve(window.ExcelJS);
      s.onerror = () => { excelLoading = null; reject(new Error('Could not load the Excel reader. Check your connection and try again.')); };
      document.head.append(s);
    });
  }
  return excelLoading;
}

const QUESTION_COLUMNS = {
  type: 'type', question: 'question', 'option a': 'option_a', 'option b': 'option_b', 'option c': 'option_c', 'option d': 'option_d',
  correct: 'correct', 'correct answer': 'correct', time: 'time_limit', 'time limit': 'time_limit', 'time (seconds)': 'time_limit', explanation: 'explanation',
};
const csvCell = (v) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// What the person sees in the cell, as text. Throws on dates: Excel turns a typed
// "1/2" into a date, and guessing it back would corrupt the answer.
function cellText(cell) {
  let v = cell.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if (v.richText) v = v.richText.map((r) => r.text).join('');
    else if ('formula' in v || 'sharedFormula' in v) v = v.result;
    else if ('text' in v) v = v.text && v.text.richText ? v.text.richText.map((r) => r.text).join('') : v.text;
    else v = '';
  }
  if (v == null) return '';
  if (v instanceof Date) throw new Error(`Cell ${cell.address} was turned into a date by Excel. Format the cell as Text and type it again.`);
  if (typeof v === 'object') throw new Error(`Cell ${cell.address} contains an error. Please fix it.`);
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number' && /%/.test(cell.numFmt || '')) return `${Number((v * 100).toPrecision(12))}%`;
  return String(v);
}

// Workbook → { csv, offset }. Add offset to the server's "Row n" to get the Excel row.
async function workbookToCsv(file) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(await file.arrayBuffer()); } catch { throw new Error('That Excel file could not be read. Save it as .xlsx and try again.'); }
  const sheets = [wb.getWorksheet('Questions'), ...wb.worksheets].filter(Boolean);
  for (const ws of sheets) {
    for (let r = 1; r <= Math.min(20, ws.rowCount); r++) {
      const cols = [];
      ws.getRow(r).eachCell((c, n) => {
        let name = '';
        try { name = cellText(c); } catch { /* not a header */ }
        name = name.toLowerCase().replace(/[_\s]+/g, ' ').replace(/\*/g, '').trim();
        if (QUESTION_COLUMNS[name]) cols.push([n, QUESTION_COLUMNS[name]]);
      });
      if (!cols.some(([, k]) => k === 'question') || !cols.some(([, k]) => k === 'option_a')) continue;
      const lines = [cols.map(([, k]) => k).join(',')];
      for (let i = r + 1; i <= Math.min(ws.rowCount, r + 2000); i++) {
        // Collapsing line breaks keeps one line per row, so row numbers stay right.
        lines.push(cols.map(([n]) => csvCell(cellText(ws.getRow(i).getCell(n)).replace(/\s+/g, ' ').trim())).join(','));
      }
      while (lines.length > 1 && !lines[lines.length - 1].replace(/,/g, '')) lines.pop();
      return { csv: lines.join('\n'), offset: r - 1 };
    }
  }
  throw new Error('No questions table found in that Excel file. Start from the template.');
}

function readCsv(text) {
  const rows = [[]];
  let field = '', quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === '"' && s[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows[rows.length - 1].push(field); field = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(field); field = ''; rows.push([]); }
    else if (c !== '\r') field += c;
  }
  rows[rows.length - 1].push(field);
  return rows.filter((r) => r.length > 1);
}

const INK = 'FF121212', WHITE = 'FFFFFFFF', GRID = 'FFE2E2E2';
const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

// Results CSV from the server → branded workbook, locked with a random password.
async function resultsWorkbook(csvText, title) {
  const ExcelJS = await loadExcel();
  const [head, ...data] = readCsv(csvText);
  const wb = new ExcelJS.Workbook();
  wb.creator = appName;
  const ws = wb.addWorksheet('Results', {
    views: [{ state: 'frozen', xSplit: 2, ySplit: 6, showGridLines: false }],
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '6:6' },
  });
  const FIRST = 7, last = FIRST + data.length - 1, width = Math.max(head.length, 10);
  ws.columns = Array.from({ length: width }, (_, i) => ({ width: [8, 28, 12, 11, 11][i] || 11 }));
  for (let r = 1; r <= 4; r++) { ws.getRow(r).height = [12, 30, 22, 12][r - 1]; for (let c = 1; c <= width; c++) ws.getCell(r, c).fill = solid(INK); }
  const put = (addr, value, font) => { const c = ws.getCell(addr); c.value = value; c.font = { name: 'Arial', color: { argb: WHITE }, ...font }; c.alignment = { vertical: 'middle' }; };
  put('C2', title, { size: 18, bold: true });
  put('C3', `Results · ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })} · ${plural(data.length, 'player')}`, { size: 11, color: { argb: 'FFC9C9C9' } });
  try {
    const logo = await (await fetch('/logo.png')).arrayBuffer();
    ws.addImage(wb.addImage({ buffer: logo, extension: 'png' }), { tl: { col: 0.35, row: 0.9 }, ext: { width: 150, height: 66 } });
  } catch { /* the sheet is fine without the logo */ }

  const row5 = ws.getRow(5); row5.height = 8;
  const label = { rank: 'Rank', name: 'Index number', score: 'Score', correct: 'Correct', answered: 'Answered' };
  head.forEach((h, i) => {
    const c = ws.getCell(6, i + 1);
    c.value = label[h] || h;
    c.font = { name: 'Arial', size: 10, bold: true, color: { argb: WHITE } };
    c.fill = solid('FF2B2B2B');
    c.alignment = { horizontal: i === 1 ? 'left' : 'center', vertical: 'middle', wrapText: true };
  });
  ws.getRow(6).height = 30;
  data.forEach((r, k) => {
    const row = FIRST + k;
    ws.getRow(row).height = 22;
    r.forEach((raw, i) => {
      const c = ws.getCell(row, i + 1);
      const text = raw.replace(/^'(?=[=+\-@\t\r])/, ''); // the CSV's formula guard is not needed in a text cell
      c.value = [0, 2, 3, 4].includes(i) ? Number(raw) : text;
      if (i === 2) c.numFmt = '#,##0';
      const color = i > 4 && /✓/.test(text) ? 'FF0A6B3D' : i > 4 && /✗/.test(text) ? 'FFA61B1B' : INK;
      c.font = { name: 'Arial', size: 11, bold: i < 3, color: { argb: color } };
      c.alignment = { horizontal: i === 1 ? 'left' : 'center', vertical: 'middle' };
      c.border = { bottom: { style: 'thin', color: { argb: GRID } } };
      if (i > 4 && /✓/.test(text)) c.fill = solid('FFE8F6EE');
      if (i > 4 && /✗/.test(text)) c.fill = solid('FFFBEAEA');
    });
    const place = Number(r[0]);
    if (place <= 3 && Number(r[2]) > 0) ws.getCell(row, 1).fill = solid(['FFFFCF4A', 'FFCFD6E4', 'FFF0A56B'][place - 1]);
  });
  if (data.length) {
    const sum = last + 1;
    ws.getRow(sum).height = 24;
    const mean = (i) => data.reduce((s, r) => s + Number(r[i]), 0) / data.length;
    head.forEach((h, i) => {
      const c = ws.getCell(sum, i + 1), L = ws.getColumn(i + 1).letter, range = `${L}${FIRST}:${L}${last}`;
      if (i === 1) c.value = 'Average / % correct';
      else if (i >= 2 && i <= 4) { c.value = { formula: `AVERAGE(${range})`, result: mean(i) }; c.numFmt = i === 2 ? '#,##0' : '0.0'; }
      else if (i > 4 && !/\(poll\)/.test(h)) {
        const got = data.filter((r) => /✓/.test(r[i])).length, all = data.filter((r) => r[i]).length;
        c.value = { formula: `IF(COUNTIF(${range},"?*")=0,"",COUNTIF(${range},"*✓")/COUNTIF(${range},"?*"))`, result: all ? got / all : '' };
        c.numFmt = '0%';
      }
      c.font = { name: 'Arial', size: 11, bold: true, color: { argb: INK } };
      c.fill = solid('FFF3F3F3');
      c.alignment = { horizontal: i === 1 ? 'left' : 'center', vertical: 'middle' };
      c.border = { top: { style: 'medium', color: { argb: INK } } };
    });
    const note = ws.getCell(sum + 2, 2);
    note.value = '% correct counts players who answered. ✓ correct, ✗ wrong, blank = no answer. Voided questions do not count towards scores. Locked by ' + appName + '.';
    note.font = { name: 'Arial', size: 9, italic: true, color: { argb: 'FF5C5C5C' } };
  }
  const secret = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await ws.protect(secret, { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true, spinCount: 2000 });
  return wb.xlsx.writeBuffer();
}

function saveBlob(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function downloadResults(pin, hostToken, title) {
  const res = await fetch(`/api/results/${pin}?token=${encodeURIComponent(hostToken)}`);
  if (!res.ok) throw new Error('These results are no longer on the server.');
  const book = await resultsWorkbook(await res.text(), title);
  saveBlob(book, `${appName}-${title}-${new Date().toISOString().slice(0, 10)}.xlsx`.replace(/[^\w.-]+/g, '-'));
}
