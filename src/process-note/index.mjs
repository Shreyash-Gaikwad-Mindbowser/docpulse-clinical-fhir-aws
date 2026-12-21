import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  summarizeDeidentifiedNote,
  extractGuardrailOutcome,
  isBedrockAccessBlockedError,
  buildFallbackSoapSummary,
} from '../lib/guardrail.mjs';

export { extractGuardrailOutcome, isBedrockAccessBlockedError, buildFallbackSoapSummary };

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export function parseS3Key(rawKey) {
  const key = decodeURIComponent((rawKey || '').replace(/\+/g, ' '));
  const parts = key.split('/'); // uploads/<userId>/<docId>/<fileName>
  return {
    key,
    docId: parts[2] || '',
    fileName: parts.slice(3).join('/') || 'clinical-note.txt',
  };
}

async function markProcessingFailed(docId, errorMessage) {
  if (!docId || !process.env.TABLE_NAME) return;
  try {
    await ddb.send(new UpdateCommand({
      TableName: process.env.TABLE_NAME,
      Key: { docId },
      UpdateExpression: 'SET #st = :st, lastError = :err, processedAt = :pa',
      ExpressionAttributeNames: { '#st': 'status' },
      ExpressionAttributeValues: {
        ':st': 'PROCESSING_FAILED',
        ':err': String(errorMessage).slice(0, 500),
        ':pa': new Date().toISOString(),
      },
      ConditionExpression: 'attribute_exists(docId)',
    }));
  } catch (updateErr) {
    console.error(JSON.stringify({ action: 'mark_failed_error', docId, error: updateErr.message }));
  }
}

export const handler = async (event) => {
  const batchItemFailures = [];

  for (const sqsRecord of event.Records || []) {
    let activeDocId = '';
    try {
      const s3Event = JSON.parse(sqsRecord.body);
      if (s3Event.Event === 's3:TestEvent') {
        console.log(JSON.stringify({ action: 's3_test_event_skipped', messageId: sqsRecord.messageId }));
        continue;
      }

      for (const rec of s3Event.Records || []) {
        const bucket = rec.s3.bucket.name;
        const { key, docId } = parseS3Key(rec.s3.object.key);
        activeDocId = docId;

        if (key.includes('FAIL_DLQ')) {
          throw new Error(`Simulated processing failure for DLQ demo: ${key}`);
        }

        const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const rawText = await obj.Body.transformToString('utf8');

        const { summary, guardrailAction, blocked } = await summarizeDeidentifiedNote(rawText);
        const nextStatus = blocked ? 'BLOCKED_BY_GUARDRAIL' : 'DRAFT_READY';
        const medplumResourceId = blocked ? 'SKIPPED_GUARDRAIL_BLOCKED' : 'PENDING_CLINICIAN_SIGNOFF';

        await ddb.send(new UpdateCommand({
          TableName: process.env.TABLE_NAME,
          Key: { docId },
          UpdateExpression: 'SET #st = :st, summary = :sum, medplumResourceId = :mid, guardrailStatus = :gs, processedAt = :pa REMOVE lastError',
          ExpressionAttributeNames: { '#st': 'status' },
          ExpressionAttributeValues: {
            ':st': nextStatus,
            ':sum': summary,
            ':mid': medplumResourceId,
            ':gs': guardrailAction,
            ':pa': new Date().toISOString(),
          },
          ConditionExpression: 'attribute_exists(docId)',
        }));

        console.log(JSON.stringify({
          action: 'clinical_note_draft_ready',
          docId,
          status: nextStatus,
          guardrailAction,
        }));
      }
    } catch (err) {
      await markProcessingFailed(activeDocId, err.message);
      console.error(JSON.stringify({ action: 'process_note_error', messageId: sqsRecord.messageId, docId: activeDocId, error: err.message }));
      batchItemFailures.push({ itemIdentifier: sqsRecord.messageId });
    }
  }

  return { batchItemFailures };
};
