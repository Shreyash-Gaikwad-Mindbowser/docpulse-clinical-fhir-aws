import {
  BedrockRuntimeClient,
  ConverseCommand,
  ApplyGuardrailCommand,
} from '@aws-sdk/client-bedrock-runtime';

const bedrock = new BedrockRuntimeClient({});

export function isBedrockAccessBlockedError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('operation not allowed') ||
    msg.includes('currently being verified') ||
    msg.includes('not_authorized')
  );
}

export function extractGuardrailOutcome(res) {
  const summary = res.output?.message?.content?.[0]?.text || 'No summary generated.';
  const intervened = res.stopReason === 'guardrail_intervened';
  const blocked = intervened && summary.includes('Input blocked by clinical AI safety guardrail');
  const guardrailAction = blocked ? 'BLOCKED' : intervened ? 'INTERVENED' : (res.trace?.guardrail ? 'EVALUATED' : 'NONE');
  return { summary, guardrailAction, blocked };
}

export function buildFallbackSoapSummary(redactedText) {
  const lines = String(redactedText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pick = (prefixes) => {
    for (const line of lines) {
      const lower = line.toLowerCase();
      for (const p of prefixes) {
        if (lower.startsWith(p)) return line.slice(p.length).trim();
      }
    }
    return '';
  };

  const cc = pick(['chief complaint:', 'subjective:']);
  const assessment = pick(['assessment:']);
  const plan = pick(['plan:']);

  if (cc || assessment || plan) {
    return [
      `Chief Complaint: ${cc || 'Not specified.'}`,
      `Assessment: ${assessment || 'Not specified.'}`,
      `Plan: ${plan || 'Not specified.'}`,
    ].join('\n');
  }

  const body = lines
    .filter((l) => !/^(patient|phone|email|address|encounter)\s*:/i.test(l))
    .join(' ');
  const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
  const assessSentence = sentences.find((s) => /\b(assess|diagnos|impression|infection|hypertension)/i.test(s));
  const planSentence = sentences.find((s) => /\b(plan|advis|rest|continue|return|follow|take)/i.test(s));

  return [
    `Chief Complaint: ${sentences[0] || body || 'De-identified clinical note.'}`,
    `Assessment: ${assessSentence || 'See de-identified clinical note.'}`,
    `Plan: ${planSentence || 'See de-identified clinical note.'}`,
  ].join('\n');
}

/**
 * Scrubs PII and blocks prompt attacks BEFORE calling any LLM.
 */
export async function scrubTextWithGuardrail(rawText) {
  const guardrailIdentifier = process.env.GUARDRAIL_ID;
  const guardrailVersion = 'DRAFT';

  const inputRes = await bedrock.send(new ApplyGuardrailCommand({
    guardrailIdentifier,
    guardrailVersion,
    source: 'INPUT',
    content: [{ text: { text: rawText } }],
  }));

  if (inputRes.action === 'GUARDRAIL_INTERVENED') {
    const blockedText = inputRes.outputs?.[0]?.text || 'Input blocked by clinical AI safety guardrail.';
    return { blocked: true, blockedText, scrubbedText: '', piiMasked: false };
  }

  const outputRes = await bedrock.send(new ApplyGuardrailCommand({
    guardrailIdentifier,
    guardrailVersion,
    source: 'OUTPUT',
    content: [{ text: { text: rawText } }],
  }));

  const piiMasked = outputRes.action === 'GUARDRAIL_INTERVENED' && Boolean(outputRes.outputs?.[0]?.text);
  const scrubbedText = piiMasked ? outputRes.outputs[0].text : rawText;

  return { blocked: false, blockedText: '', scrubbedText, piiMasked };
}

/**
 * Pre-scrubs text via ApplyGuardrail, then calls Bedrock Converse (with fallback if account inference is locked).
 */
export async function summarizeDeidentifiedNote(rawText) {
  const preCheck = await scrubTextWithGuardrail(rawText);
  if (preCheck.blocked) {
    return { summary: preCheck.blockedText, guardrailAction: 'BLOCKED', blocked: true };
  }

  const cmd = new ConverseCommand({
    modelId: process.env.BEDROCK_MODEL_ID || 'us.amazon.nova-lite-v1:0',
    guardrailConfig: {
      guardrailIdentifier: process.env.GUARDRAIL_ID,
      guardrailVersion: 'DRAFT',
      trace: 'enabled',
    },
    system: [
      {
        text: 'You are a clinical documentation assistant. Summarize the de-identified clinical note concisely into three labeled lines: Chief Complaint, Assessment, and Plan. Never include personal identifiers.',
      },
    ],
    messages: [
      {
        role: 'user',
        content: [{ text: preCheck.scrubbedText }],
      },
    ],
    inferenceConfig: { maxTokens: 300, temperature: 0.2 },
  });

  try {
    const res = await bedrock.send(cmd);
    const outcome = extractGuardrailOutcome(res);
    if (!outcome.blocked && preCheck.piiMasked && outcome.guardrailAction === 'EVALUATED') {
      outcome.guardrailAction = 'PRE_SCRUBBED_AND_EVALUATED';
    }
    return outcome;
  } catch (err) {
    if (!isBedrockAccessBlockedError(err)) throw err;
    console.warn(JSON.stringify({ action: 'bedrock_converse_fallback', reason: err.message }));
    return {
      summary: buildFallbackSoapSummary(preCheck.scrubbedText),
      guardrailAction: preCheck.piiMasked ? 'PRE_SCRUBBED_FALLBACK' : 'GUARDRAIL_ONLY_FALLBACK',
      blocked: false,
    };
  }
}
