'use strict';
// Question files are CSV exported from Excel or Google Sheets:
//   type,question,option_a,option_b,option_c,option_d,correct,time_limit,explanation
// parseQuestions(text) → { questions, errors }. Errors name the spreadsheet row.

const LIMITS = { questions: 100, question: 300, option: 120, explanation: 600, minTime: 5, maxTime: 240, defaultTime: 20 };
const LETTERS = ['A', 'B', 'C', 'D'];

// RFC 4180 parser: quoted fields, doubled quotes, newlines inside quotes, CRLF.
function parseCsv(text, delimiter) {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === delimiter) { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Excel in some regions saves "CSV" with semicolons; pick whichever the header uses.
function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  return (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
}

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function parseQuestions(input) {
  const errors = [];
  const text = String(input || '').replace(/^﻿/, '');
  if (!text.trim()) return { questions: [], errors: ['The file is empty.'] };

  const rows = parseCsv(text, detectDelimiter(text));
  const header = rows[0].map((h) => clean(h).toLowerCase().replace(/[\s-]+/g, '_'));
  const col = (name) => header.indexOf(name);
  for (const required of ['question', 'option_a', 'option_b']) {
    if (col(required) === -1) errors.push(`The header row is missing the "${required}" column. Start from the template.`);
  }
  if (errors.length) return { questions: [], errors };

  const get = (r, name) => (col(name) === -1 ? '' : clean(r[col(name)]));
  const questions = [];
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2; // spreadsheet row number (header is row 1)
    if (r.every((v) => !clean(v))) return;
    const rowErrors = [];
    const fail = (msg) => rowErrors.push(`Row ${line}: ${msg}`);

    // Extra cells usually mean an unquoted comma split a cell, which would silently cut text.
    const lastUsed = r.reduce((last, v, i) => (clean(v) ? i : last), -1);
    if (lastUsed >= header.length) fail('has more columns than the header. If a cell contains a comma, wrap that cell in double quotes (Excel does this automatically when you save as CSV).');

    const type = (get(r, 'type') || 'quiz').toLowerCase();
    if (type !== 'quiz' && type !== 'poll') fail(`type must be "quiz" or "poll" (found "${get(r, 'type')}").`);

    const text = get(r, 'question');
    if (!text) fail('the question is empty.');
    else if (text.length > LIMITS.question) fail(`the question is longer than ${LIMITS.question} characters.`);

    const raw = ['option_a', 'option_b', 'option_c', 'option_d'].map((n) => get(r, n));
    if (!raw[0] || !raw[1]) fail('options A and B are required.');
    const lastFilled = raw.reduce((last, v, i) => (v ? i : last), -1);
    if (raw.slice(0, lastFilled + 1).some((v) => !v)) fail('options must be filled in order (no empty option before a filled one).');
    const options = raw.slice(0, lastFilled + 1);
    if (options.some((o) => o.length > LIMITS.option)) fail(`an option is longer than ${LIMITS.option} characters.`);
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) fail('two options are identical.');

    let correct = null;
    const correctRaw = get(r, 'correct').toUpperCase();
    if (type === 'quiz') {
      const idx2 = LETTERS.indexOf(correctRaw);
      if (!correctRaw) fail('the correct answer (A to D) is missing.');
      else if (idx2 === -1) fail(`correct must be a letter A to D (found "${get(r, 'correct')}").`);
      else if (idx2 >= options.length) fail(`correct answer ${correctRaw} points to an empty option.`);
      else correct = idx2;
    }

    let timeLimit = LIMITS.defaultTime;
    const t = get(r, 'time_limit');
    if (t) {
      const n = Number(t);
      if (!Number.isInteger(n) || n < LIMITS.minTime || n > LIMITS.maxTime) fail(`time_limit must be a whole number of seconds from ${LIMITS.minTime} to ${LIMITS.maxTime}.`);
      else timeLimit = n;
    }

    const explanation = get(r, 'explanation');
    if (explanation.length > LIMITS.explanation) fail(`the explanation is longer than ${LIMITS.explanation} characters.`);

    if (rowErrors.length) errors.push(...rowErrors);
    else questions.push({ type, text, options, correct, timeLimit, explanation });
  });

  if (!questions.length && !errors.length) errors.push('No questions found below the header row.');
  if (questions.length > LIMITS.questions) errors.push(`A quiz can have at most ${LIMITS.questions} questions (found ${questions.length}).`);
  return errors.length ? { questions: [], errors: errors.slice(0, 30) } : { questions, errors: [] };
}

module.exports = { parseQuestions, parseCsv, LIMITS, LETTERS };
