import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const secrets = new SecretsManagerClient({});

// In-memory cache across warm Lambda invocations
let cachedSecret = null;
let cachedToken = null;
let tokenExpiresAt = 0;

export async function getMedplumConfig() {
  if (!cachedSecret) {
    const res = await secrets.send(new GetSecretValueCommand({
      SecretId: process.env.SECRET_ARN,
    }));
    cachedSecret = JSON.parse(res.SecretString);
  }
  return cachedSecret;
}

export function isMedplumConfigured(cfg) {
  return Boolean(cfg?.clientId && cfg.clientId !== 'REPLACE_ME' && cfg?.clientSecret && cfg.clientSecret !== 'REPLACE_ME');
}

export async function getMedplumAccessToken(cfg) {
  if (cachedToken && Date.now() < tokenExpiresAt - 60_000) {
    return cachedToken;
  }
  const params = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  });
  const res = await fetch(`${cfg.baseUrl}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!res.ok) {
    throw new Error(`Medplum OAuth token request failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  return cachedToken;
}

function formatHumanName(nameObj) {
  if (!nameObj) return 'Unnamed Patient';
  if (nameObj.text) return nameObj.text;
  const given = Array.isArray(nameObj.given) ? nameObj.given.join(' ') : '';
  return [given, nameObj.family].filter(Boolean).join(' ') || 'Unnamed Patient';
}

export async function listMedplumPatients(searchQuery = '') {
  const cfg = await getMedplumConfig();
  if (!isMedplumConfigured(cfg)) {
    return { configured: false, patients: [] };
  }
  const token = await getMedplumAccessToken(cfg);
  const qs = new URLSearchParams({ _count: '25', _sort: '-_lastUpdated' });
  if (searchQuery.trim()) {
    qs.set('name', searchQuery.trim());
  }
  const res = await fetch(`${cfg.baseUrl}/fhir/R4/Patient?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Medplum Patient search failed with HTTP ${res.status}`);
  }
  const bundle = await res.json();
  const patients = (bundle.entry || []).map((entry) => {
    const p = entry.resource;
    return {
      id: p.id,
      name: formatHumanName(p.name?.[0]),
      gender: p.gender || '',
      birthDate: p.birthDate || '',
    };
  });
  return { configured: true, patients };
}

export async function createMedplumPatient({ givenName, familyName, gender, birthDate }) {
  const cfg = await getMedplumConfig();
  if (!isMedplumConfigured(cfg)) {
    throw new Error('Medplum credentials are not configured in Secrets Manager.');
  }
  const token = await getMedplumAccessToken(cfg);
  const payload = {
    resourceType: 'Patient',
    active: true,
    name: [{ use: 'official', given: [givenName], family: familyName }],
  };
  if (gender) payload.gender = gender;
  if (birthDate) payload.birthDate = birthDate;

  const res = await fetch(`${cfg.baseUrl}/fhir/R4/Patient`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/fhir+json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Medplum Patient creation failed with HTTP ${res.status}`);
  }
  const created = await res.json();
  return {
    id: created.id,
    name: formatHumanName(created.name?.[0]),
    gender: created.gender || '',
    birthDate: created.birthDate || '',
  };
}

export async function createMedplumDocumentReference({ docId, fileName, summary, patientId, docStatus = 'final' }) {
  const cfg = await getMedplumConfig();
  if (!isMedplumConfigured(cfg)) {
    return 'SKIPPED_CONFIGURE_SECRET';
  }
  const token = await getMedplumAccessToken(cfg);
  const fhirPayload = {
    resourceType: 'DocumentReference',
    status: 'current',
    docStatus,
    description: `De-identified clinical summary for ${fileName} (DocPulse ${docId})`,
    content: [
      {
        attachment: {
          contentType: 'text/plain',
          data: Buffer.from(summary, 'utf8').toString('base64'),
          title: fileName,
        },
      },
    ],
  };

  if (patientId) {
    fhirPayload.subject = { reference: `Patient/${patientId}` };
  }

  const res = await fetch(`${cfg.baseUrl}/fhir/R4/DocumentReference`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/fhir+json',
    },
    body: JSON.stringify(fhirPayload),
  });
  if (!res.ok) {
    throw new Error(`Medplum FHIR DocumentReference failed with HTTP ${res.status}`);
  }
  const created = await res.json();
  return created.id;
}
