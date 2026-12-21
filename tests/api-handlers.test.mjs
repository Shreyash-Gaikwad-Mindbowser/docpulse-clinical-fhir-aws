import test from 'node:test';
import assert from 'node:assert/strict';
import { getUserClaims, jsonResponse } from '../src/lib/http.mjs';
import { handler as patientsHandler } from '../src/patients/index.mjs';
import { handler as finalizeHandler } from '../src/finalize-doc/index.mjs';

test('getUserClaims extracts userId and email or returns null', () => {
  assert.equal(getUserClaims({}), null);
  assert.deepEqual(
    getUserClaims({ requestContext: { authorizer: { claims: { sub: 'u-1', email: 'dr@example.com' } } } }),
    { userId: 'u-1', email: 'dr@example.com' }
  );
});

test('jsonResponse sets ALLOWED_ORIGIN header', () => {
  process.env.ALLOWED_ORIGIN = 'https://d123.cloudfront.net';
  const res = jsonResponse(200, { ok: true });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://d123.cloudfront.net');
});

test('patientsHandler enforces auth and validates POST fields', async () => {
  const unauth = await patientsHandler({ httpMethod: 'GET' });
  assert.equal(unauth.statusCode, 401);

  const badGender = await patientsHandler({
    httpMethod: 'POST',
    requestContext: { authorizer: { claims: { sub: 'u-1' } } },
    body: JSON.stringify({ givenName: 'Rahul', familyName: 'Sharma', gender: 'invalid' }),
  });
  assert.equal(badGender.statusCode, 400);

  const badDob = await patientsHandler({
    httpMethod: 'POST',
    requestContext: { authorizer: { claims: { sub: 'u-1' } } },
    body: JSON.stringify({ givenName: 'Rahul', familyName: 'Sharma', birthDate: '1991/05/12' }),
  });
  assert.equal(badDob.statusCode, 400);
});

test('finalizeHandler rejects unauthenticated or missing docId', async () => {
  const unauth = await finalizeHandler({});
  assert.equal(unauth.statusCode, 401);

  const missingId = await finalizeHandler({
    requestContext: { authorizer: { claims: { sub: 'u-1' } } },
  });
  assert.equal(missingId.statusCode, 400);
});
