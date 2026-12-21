import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { jsonResponse, getUserClaims } from '../lib/http.mjs';
import { scrubTextWithGuardrail } from '../lib/guardrail.mjs';
import { createMedplumDocumentReference } from '../lib/medplum.mjs';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = async (event) => {
  const claims = getUserClaims(event);
  if (!claims) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  const docId = event.pathParameters?.docId;
  if (!docId) {
    return jsonResponse(400, { error: 'Missing docId' });
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON body' });
  }

  const existing = await ddb.send(new GetCommand({
    TableName: process.env.TABLE_NAME,
    Key: { docId },
  }));

  const item = existing.Item;
  if (!item || item.userId !== claims.userId) {
    return jsonResponse(404, { error: 'Clinical note not found' });
  }
  if (item.status === 'BLOCKED_BY_GUARDRAIL') {
    return jsonResponse(409, { error: 'Blocked notes cannot be finalized to Medplum' });
  }

  const rawSummary = String(body.summary ?? item.summary ?? '').trim();
  if (!rawSummary) {
    return jsonResponse(400, { error: 'Summary text cannot be empty' });
  }

  // Re-run Bedrock Guardrail on clinician edits before finalizing
  const scrub = await scrubTextWithGuardrail(rawSummary);
  if (scrub.blocked) {
    return jsonResponse(422, { error: scrub.blockedText });
  }

  const finalSummary = scrub.scrubbedText;
  const patientId = typeof body.patientId === 'string' ? body.patientId.trim() : (item.patientId || '');
  const patientDisplay = typeof body.patientDisplay === 'string'
    ? body.patientDisplay.trim().slice(0, 120)
    : (item.patientDisplay || '');

  const medplumResourceId = await createMedplumDocumentReference({
    docId,
    fileName: item.fileName,
    summary: finalSummary,
    patientId,
    docStatus: 'final',
  });

  const signedAt = new Date().toISOString();
  const guardrailStatus = scrub.piiMasked ? 'CLINICIAN_EDITED_AND_MASKED' : (item.guardrailStatus || 'EVALUATED');

  const updateExpr = [
    'SET #st = :st',
    'summary = :sum',
    'medplumResourceId = :mid',
    'guardrailStatus = :gs',
    'signedBy = :sb',
    'signedAt = :sa',
  ];
  const exprValues = {
    ':st': 'SYNCED_TO_MEDPLUM',
    ':sum': finalSummary,
    ':mid': medplumResourceId,
    ':gs': guardrailStatus,
    ':sb': claims.email,
    ':sa': signedAt,
    ':uid': claims.userId,
  };

  if (patientId) {
    updateExpr.push('patientId = :pid');
    exprValues[':pid'] = patientId;
  }
  if (patientDisplay) {
    updateExpr.push('patientDisplay = :pd');
    exprValues[':pd'] = patientDisplay;
  }

  await ddb.send(new UpdateCommand({
    TableName: process.env.TABLE_NAME,
    Key: { docId },
    UpdateExpression: updateExpr.join(', '),
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: exprValues,
    ConditionExpression: 'attribute_exists(docId) AND userId = :uid',
  }));

  console.log(JSON.stringify({
    action: 'clinical_note_finalized',
    docId,
    userId: claims.userId,
    patientId: patientId || null,
    medplumResourceId,
  }));

  return jsonResponse(200, {
    docId,
    status: 'SYNCED_TO_MEDPLUM',
    summary: finalSummary,
    medplumResourceId,
    patientId: patientId || null,
    patientDisplay: patientDisplay || null,
    signedBy: claims.email,
    signedAt,
  });
};
