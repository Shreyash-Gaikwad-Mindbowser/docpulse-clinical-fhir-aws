#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
STACK_NAME="${STACK_NAME:-docpulse-poc}"
REGION="${AWS_REGION:-us-east-1}"
PROFILE_ARGS=()
PROFILE="${AWS_PROFILE-docpulse}"
if [[ -n "$PROFILE" ]]; then
  PROFILE_ARGS=(--profile "$PROFILE")
fi

stack_output() {
  aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    "${PROFILE_ARGS[@]}" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" \
    --output text
}

"$SCRIPT_DIR/write-frontend-config.sh"

BUCKET="$(stack_output FrontendBucketName)"
if [[ -z "$BUCKET" || "$BUCKET" == "None" ]]; then
  echo "Stack '$STACK_NAME' has no FrontendBucketName output. Deploy the updated template first." >&2
  exit 1
fi

echo "==> Syncing frontend/ to s3://$BUCKET"
aws s3 sync "$ROOT_DIR/frontend" "s3://$BUCKET" \
  --region "$REGION" \
  "${PROFILE_ARGS[@]}" \
  --delete \
  --exclude "config.example.js"

DIST_ID="$(stack_output FrontendDistributionId 2>/dev/null || true)"
if [[ -n "$DIST_ID" && "$DIST_ID" != "None" ]]; then
  echo "==> Invalidating CloudFront cache ($DIST_ID)"
  aws cloudfront create-invalidation \
    --distribution-id "$DIST_ID" \
    --paths "/index.html" "/config.js" \
    "${PROFILE_ARGS[@]}" >/dev/null
  echo "==> Frontend is live at: $(stack_output CloudFrontUrl)"
else
  echo "==> Frontend is live at: $(stack_output FrontendUrl)"
fi
