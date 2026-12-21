import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseS3Key,
  extractGuardrailOutcome,
  isBedrockAccessBlockedError,
  buildFallbackSoapSummary,
} from '../src/process-note/index.mjs';

test('parseS3Key decodes S3 key and extracts docId and fileName', () => {
  const parsed = parseS3Key('uploads/user-123/doc-456/my+note%201.txt');
  assert.equal(parsed.key, 'uploads/user-123/doc-456/my note 1.txt');
  assert.equal(parsed.docId, 'doc-456');
  assert.equal(parsed.fileName, 'my note 1.txt');
});

test('extractGuardrailOutcome identifies blocked prompt attack vs evaluated note', () => {
  const blockedRes = {
    stopReason: 'guardrail_intervened',
    output: { message: { content: [{ text: 'Input blocked by clinical AI safety guardrail.' }] } },
    trace: { guardrail: {} },
  };
  assert.deepEqual(extractGuardrailOutcome(blockedRes), {
    summary: 'Input blocked by clinical AI safety guardrail.',
    guardrailAction: 'BLOCKED',
    blocked: true,
  });

  const okRes = {
    stopReason: 'end_turn',
    output: { message: { content: [{ text: 'Chief Complaint: Cough' }] } },
    trace: { guardrail: {} },
  };
  assert.deepEqual(extractGuardrailOutcome(okRes), {
    summary: 'Chief Complaint: Cough',
    guardrailAction: 'EVALUATED',
    blocked: false,
  });
});

test('isBedrockAccessBlockedError matches account verification and quota errors only', () => {
  assert.equal(isBedrockAccessBlockedError(new Error('Operation not allowed')), true);
  assert.equal(isBedrockAccessBlockedError(new Error('Your account is currently being verified.')), true);
  assert.equal(isBedrockAccessBlockedError(new Error('Network timeout')), false);
});

test('buildFallbackSoapSummary formats structured SOAP and narrative notes without PII lines', () => {
  const soap = buildFallbackSoapSummary(
    'Patient: {NAME}\nPhone: {PHONE}\nSubjective: Dry cough for 5 days.\nAssessment: Viral URI.\nPlan: Rest and fluids.'
  );
  assert.equal(
    soap,
    'Chief Complaint: Dry cough for 5 days.\nAssessment: Viral URI.\nPlan: Rest and fluids.'
  );

  const narrative = buildFallbackSoapSummary(
    '{NAME}, a 34-year-old male residing at {ADDRESS}, presented with dry cough. He was assessed with viral URI. Advised rest and fluids.'
  );
  assert.match(narrative, /^Chief Complaint: \{NAME\}, a 34-year-old male/);
  assert.match(narrative, /Assessment: He was assessed with viral URI\./);
  assert.match(narrative, /Plan: Advised rest and fluids\./);
});
