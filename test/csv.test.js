'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseQuestions } = require('../src/csv');

const HEAD = 'type,question,option_a,option_b,option_c,option_d,correct,time_limit,explanation';

test('parses quiz and poll rows, quotes, BOM and CRLF', () => {
  const csv = '﻿' + [HEAD,
    'quiz,"What does ""IB"" stand for?",Inspection Bulletin,Investigator\'s Brochure,,,B,25,"Line one, with a comma"',
    'poll,Favourite module?,Consent,Safety,Monitoring,,,,',
  ].join('\r\n');
  const { questions, errors } = parseQuestions(csv);
  assert.deepEqual(errors, []);
  assert.equal(questions.length, 2);
  assert.equal(questions[0].text, 'What does "IB" stand for?');
  assert.deepEqual(questions[0].options, ['Inspection Bulletin', "Investigator's Brochure"]);
  assert.equal(questions[0].correct, 1);
  assert.equal(questions[0].timeLimit, 25);
  assert.equal(questions[0].explanation, 'Line one, with a comma');
  assert.equal(questions[1].type, 'poll');
  assert.equal(questions[1].correct, null);
  assert.equal(questions[1].timeLimit, 20, 'default time');
});

test('accepts semicolon-separated files from European Excel', () => {
  const csv = HEAD.replace(/,/g, ';') + '\nquiz;Two plus two?;3;4;;;b;;';
  const { questions, errors } = parseQuestions(csv);
  assert.deepEqual(errors, []);
  assert.equal(questions[0].correct, 1);
});

test('reports each problem with its spreadsheet row', () => {
  const csv = [HEAD,
    'quiz,,A,B,,,A,,',
    'quiz,Q2,A,,C,,A,,',
    'quiz,Q3,A,B,,,E,,',
    'quiz,Q4,A,B,,,C,,',
    'trivia,Q5,A,B,,,A,,',
    'quiz,Q6,A,B,,,A,2,',
    'quiz,Q7,Same,same,,,A,,',
  ].join('\n');
  const { questions, errors } = parseQuestions(csv);
  assert.equal(questions.length, 0);
  const text = errors.join('\n');
  assert.match(text, /Row 2: the question is empty/);
  assert.match(text, /Row 3: options A and B are required/);
  assert.match(text, /Row 4: correct must be a letter A to D/);
  assert.match(text, /Row 5: correct answer C points to an empty option/);
  assert.match(text, /Row 6: type must be "quiz" or "poll"/);
  assert.match(text, /Row 7: time_limit must be a whole number/);
  assert.match(text, /Row 8: two options are identical/);
});

test('rejects files without the template header or without questions', () => {
  assert.match(parseQuestions('foo,bar\n1,2').errors[0], /missing the "question" column/);
  assert.match(parseQuestions(HEAD + '\n\n').errors[0], /No questions found/);
  assert.match(parseQuestions('').errors[0], /empty/);
});

test('flags rows split by an unquoted comma instead of silently cutting text', () => {
  const csv = HEAD + '\nquiz,Q1,A,B,,,A,20,First part, second part lost';
  const { errors } = parseQuestions(csv);
  assert.match(errors[0], /Row 2: has more columns than the header/);
});
