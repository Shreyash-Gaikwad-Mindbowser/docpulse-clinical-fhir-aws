# DocPulse — Clinical Notes AI & Medplum FHIR (AWS Serverless)

## Services Used

- **Amazon API Gateway (REST API):** Handles API requests, HTTPS endpoints, CORS, throttling, and JWT authorization.
- **AWS Lambda:** Runs serverless backend logic for presigned uploads, note listing, AI note drafting, Medplum patient management, clinician sign-off, and stream alerts.
- **Amazon Bedrock & Guardrails:** Redacts PII and blocks prompt-injection attacks before inference and during sign-off, and generates clinical note summaries.
- **Amazon DynamoDB & Streams:** Stores note metadata, lifecycle status, user indexes, and TTL expiration, and streams sign-off events to trigger notifications.
- **Amazon Cognito:** Manages clinician registration, email verification, authentication, and JWT generation.
- **AWS IAM:** Controls permissions and provides least-privilege access to AWS resources.
- **Amazon S3:** Stores raw clinical notes in a private encrypted vault and hosts the frontend as a static website.
- **AWS KMS:** Encrypts clinical notes in S3, DynamoDB records, SQS queues, and Secrets Manager secrets.
- **AWS Secrets Manager:** Securely stores Medplum OAuth2 credentials for FHIR Patient and DocumentReference syncing.
- **Amazon SQS:** Queues S3 upload events asynchronously to decouple note uploads from AI processing.
- **Amazon SQS Dead-Letter Queue (DLQ):** Stores clinical note processing messages that repeatedly fail.
- **Amazon SNS:** Sends notifications on finalized FHIR syncs and CloudWatch alarm triggers.
- **Amazon CloudWatch Logs & Alarms:** Collects structured logs and monitors Lambda errors and DLQ messages.
- **AWS X-Ray:** Provides distributed tracing to track requests across API Gateway and Lambda.
- **AWS SAM & CloudFormation:** Defines and deploys the serverless infrastructure through Infrastructure as Code (IaC).

Event-driven clinical note pipeline in **`us-east-1`** built with AWS SAM / CloudFormation, Amazon Bedrock Guardrails, Amazon Nova Lite, AWS Secrets Manager, and Medplum HL7 FHIR R4:

- **End-to-End Clinical Workflow:**
  1. Clinicians sign in via **Amazon Cognito** (`IdToken` JWT) and select or create a **Medplum FHIR `Patient`** (`GET /patients`, `POST /patients`).
  2. Notes (Structured SOAP or Free Text / `.txt`) upload directly to a private KMS-encrypted **S3** bucket (`DocVaultBucket`) using a 5-minute presigned `PUT` URL (`POST /upload-url`) with `1–7` day TTL retention.
  3. An S3 `ObjectCreated` event triggers **SQS** (`ProcessingQueue` + `ProcessingDLQ` after 3 retries) → `ProcessNoteFunction` runs **pre-AI Bedrock Guardrails** (`ApplyGuardrail` to block `PROMPT_ATTACK` and scrub `NAME`, `EMAIL`, `PHONE`, `ADDRESS` *before* inference), then summarizes via **Amazon Bedrock** (`us.amazon.nova-lite-v1:0`, with automatic `ApplyGuardrail` SOAP fallback if model quotas are pending verification) and saves a **`DRAFT_READY`** item in **DynamoDB**.
  4. Clinicians review and edit the de-identified draft in the UI and click **Approve & Sign Off** (`POST /docs/{docId}/finalize`), which re-checks Guardrails, creates a finalized FHIR R4 **`DocumentReference`** (`docStatus: final`, linked to `Patient/<id>`) in **Medplum**, and updates DynamoDB to `SYNCED_TO_MEDPLUM`.
  5. **DynamoDB Streams** invokes `NotifyStreamFunction` to publish completion alerts to **SNS** alongside CloudWatch Alarms (`DLQMessagesAlarm`, `ProcessorErrorsAlarm`).

> **Safety Rule:** Use **100% synthetic/fake clinical notes** only (see `sample-notes/`). Never upload real patient PHI without an AWS BAA and production compliance controls.

## Architecture Overview

- **Security & Auth:** Cognito JWT Authorizer on API Gateway, locked CORS to the deployed frontend origin, rotating KMS CMK (`DocVaultKey`) across S3/DynamoDB/SQS/Secrets Manager, least-privilege IAM roles per Lambda, cached Medplum OAuth2 credentials in Secrets Manager, and optional **CloudFront HTTPS + S3 OAC** (`EnableCloudFront=true`).
- **Observability & Resilience:** AWS X-Ray active tracing across API Gateway & Lambdas, structured JSON logs, SQS partial batch failure reporting (`ReportBatchItemFailures`), DLQ + CloudWatch alarms.

## 1. Run Unit Tests Locally

```bash
cd src && npm install --omit=dev && cd ..
node --test tests/*.test.mjs
```

## 2. Deploy Backend (`us-east-1`)

```bash
aws configure set region us-east-1
aws sts get-caller-identity   # verify IAM user (NOT root)

# Package and deploy (or use `sam build && sam deploy --guided`)
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
DEPLOY_BUCKET="docpulse-sam-artifacts-${ACCOUNT_ID}-us-east-1"
aws s3 mb "s3://${DEPLOY_BUCKET}" --region us-east-1

aws cloudformation package \
  --template-file template.yaml \
  --s3-bucket "${DEPLOY_BUCKET}" \
  --output-template-file packaged.yaml \
  --region us-east-1

aws cloudformation deploy \
  --template-file packaged.yaml \
  --stack-name docpulse-poc \
  --region us-east-1 \
  --capabilities CAPABILITY_IAM
```

> **Optional CloudFront HTTPS (`EnableCloudFront=true`):** CloudFront distribution creation requires an account verified for CloudFront (`EnableCloudFront` defaults to `false` to use S3 static website hosting). Once verified, pass `--parameter-overrides EnableCloudFront=true` (and optionally `AllowedOrigin=https://<your-cloudfront-domain>`).

## 3. Configure Medplum Sandbox Credentials in Secrets Manager

Create a free project at https://app.medplum.com/register → **Project Admin → Clients** → copy `ID` and `Secret`:

```bash
aws secretsmanager put-secret-value \
  --region us-east-1 \
  --secret-id docpulse-poc/medplum-credentials \
  --secret-string '{"clientId":"<MEDPLUM_CLIENT_ID>","clientSecret":"<MEDPLUM_CLIENT_SECRET>","baseUrl":"https://api.medplum.com"}'
```

## 4. Deploy Frontend UI

```bash
./scripts/deploy-frontend.sh
```

This generates git-ignored `frontend/config.js` from CloudFormation outputs, syncs `frontend/` to S3 (invalidating CloudFront if enabled), and prints the live UI URL.

## 5. Break-on-Purpose Labs
- **DLQ + CloudWatch Alarm:** Select **Sample 4: DLQ Error Test** (`FAIL_DLQ_test.txt`) → 3 SQS retries → lands in `ProcessingDLQ` → triggers `DLQMessagesAlarm`.
- **Bedrock Guardrails:** Select **Sample 1** (PII redaction) and **Sample 3** (`PROMPT_ATTACK` blocked with `BLOCKED_BY_GUARDRAIL`).

## 6. Post-Demo Cleanup

```bash
aws s3 rm s3://<FrontendBucketName> --recursive --region us-east-1
aws s3 rm s3://<BucketName> --recursive --region us-east-1
aws cloudformation delete-stack --stack-name docpulse-poc --region us-east-1
```
