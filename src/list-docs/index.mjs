import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { jsonResponse, getUserClaims } from '../lib/http.mjs';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler = async (event) => {
  const claims = getUserClaims(event);
  if (!claims) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  const result = await ddb.send(new QueryCommand({
    TableName: process.env.TABLE_NAME,
    IndexName: 'UserDocsIndex',
    KeyConditionExpression: 'userId = :uid',
    ExpressionAttributeValues: { ':uid': claims.userId },
    ScanIndexForward: false,
    Limit: 25,
  }));

  console.log(JSON.stringify({ action: 'list_docs', userId: claims.userId, count: result.Count }));
  return jsonResponse(200, { items: result.Items || [] });
};
