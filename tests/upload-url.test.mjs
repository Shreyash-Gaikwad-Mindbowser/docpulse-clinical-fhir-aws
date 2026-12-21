import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeFileName, clampTtlDays } from '../src/upload-url/index.mjs';

test('sanitizeFileName strips unsafe characters', () => {
  assert.equal(sanitizeFileName('../../evil note!.txt'), '.._.._evil_note_.txt');
  assert.equal(sanitizeFileName(''), 'clinical-note.txt');
});

test('clampTtlDays enforces 1 to 7 day bounds', () => {
  assert.equal(clampTtlDays(0), 7);
  assert.equal(clampTtlDays(99), 7);
  assert.equal(clampTtlDays(3), 3);
});
