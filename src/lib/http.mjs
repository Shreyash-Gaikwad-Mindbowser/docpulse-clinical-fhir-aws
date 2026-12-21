export function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': process.env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Content-Type': 'application/json',
  };
}

export function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: corsHeaders(),
    body: JSON.stringify(payload),
  };
}

export function getUserClaims(event) {
  const claims = event?.requestContext?.authorizer?.claims;
  if (!claims?.sub) return null;
  return {
    userId: claims.sub,
    email: claims.email || claims['cognito:username'] || 'clinician',
  };
}
