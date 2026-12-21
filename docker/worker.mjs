import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';

const sqs = new SQSClient({ region: process.env.AWS_REGION || 'us-east-1' });
const queueUrl = process.env.QUEUE_URL;

console.log(JSON.stringify({ action: 'ecs_worker_started', region: process.env.AWS_REGION || 'us-east-1' }));

async function pollOnce() {
  if (!queueUrl) {
    console.log(JSON.stringify({ action: 'heartbeat', note: 'Set QUEUE_URL env var to poll SQS from ECS Fargate' }));
    return;
  }
  const res = await sqs.send(new ReceiveMessageCommand({
    QueueUrl: queueUrl,
    MaxNumberOfMessages: 1,
    WaitTimeSeconds: 20, // SQS Long Polling (DVA-C03 best practice)
  }));
  for (const msg of res.Messages || []) {
    console.log(JSON.stringify({ action: 'ecs_received_message', messageId: msg.MessageId }));
    await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: msg.ReceiptHandle }));
  }
}

setInterval(() => pollOnce().catch(err => console.error(JSON.stringify({ error: err.message }))), 25_000);
pollOnce().catch(err => console.error(JSON.stringify({ error: err.message })));
