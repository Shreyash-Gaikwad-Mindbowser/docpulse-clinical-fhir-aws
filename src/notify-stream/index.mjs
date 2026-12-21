import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';

const sns = new SNSClient({});

export const handler = async (event) => {
  for (const record of event.Records || []) {
    if (record.eventName !== 'MODIFY') continue;

    const oldStatus = record.dynamodb?.OldImage?.status?.S;
    const newStatus = record.dynamodb?.NewImage?.status?.S;
    if (oldStatus === newStatus || newStatus !== 'SYNCED_TO_MEDPLUM') continue;

    const docId = record.dynamodb.NewImage.docId?.S;
    const fileName = record.dynamodb.NewImage.fileName?.S;
    const medplumId = record.dynamodb.NewImage.medplumResourceId?.S;

    await sns.send(new PublishCommand({
      TopicArn: process.env.TOPIC_ARN,
      Subject: `DocPulse: Clinical note synced (${fileName})`,
      Message: [
        `Clinical note "${fileName}" has been processed with Amazon Bedrock Guardrails.`,
        `DocPulse ID: ${docId}`,
        `Medplum FHIR DocumentReference ID: ${medplumId}`,
      ].join('\n'),
    }));

    console.log(JSON.stringify({ action: 'sns_notification_sent', docId, medplumId }));
  }
};
