import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { jsonResponse, getUserClaims } from '../lib/http.mjs';

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export function sanitizeFileName(rawName) {
  return (rawName || 'clinical-note.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function clampTtlDays(rawDays) {
  return Math.min(Math.max(Number(rawDays) || 7, 1), 7);
}

export const handler = async (event) => {
  const claims = getUserClaims(event);
  if (!claims) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON body' });
  }

  const fileName = sanitizeFileName(body.fileName);
  const contentType = body.contentType || 'text/plain';
  const ttlDays = clampTtlDays(body.ttlDays);
  const patientId = typeof body.patientId === 'string' ? body.patientId.trim() : '';
  const patientDisplay = typeof body.patientDisplay === 'string' ? body.patientDisplay.trim().slice(0, 120) : '';

  const docId = randomUUID();
  const s3Key = `uploads/${claims.userId}/${docId}/${fileName}`;
  const now = new Date().toISOString();
  const expiresAt = Math.floor(Date.now() / 1000) + ttlDays * 86400;

  const item = {
    docId,
    userId: claims.userId,
    fileName,
    s3Key,
    status: 'PENDING_UPLOAD',
    createdAt: now,
    expiresAt,
  };
  if (patientId) item.patientId = patientId;
  if (patientDisplay) item.patientDisplay = patientDisplay;

  await ddb.send(new PutCommand({
    TableName: process.env.TABLE_NAME,
    Item: item,
    ConditionExpression: 'attribute_not_exists(docId)',
  }));

  const putCmd = new PutObjectCommand({
    Bucket: process.env.BUCKET_NAME,
    Key: s3Key,
    ContentType: contentType,
    ServerSideEncryption: 'aws:kms',
    SSEKMSKeyId: process.env.KMS_KEY_ID,
  });

  const uploadUrl = await getSignedUrl(s3, putCmd, { expiresIn: 300 });
  console.log(JSON.stringify({ action: 'upload_url_created', docId, userId: claims.userId, s3Key, hasPatient: Boolean(patientId) }));

  return jsonResponse(201, {
    docId,
    uploadUrl,
    requiredHeaders: {
      'Content-Type': contentType,
      'x-amz-server-side-encryption': 'aws:kms',
      'x-amz-server-side-encryption-aws-kms-key-id': process.env.KMS_KEY_ID,
    },
  });
};
