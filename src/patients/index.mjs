import { jsonResponse, getUserClaims } from '../lib/http.mjs';
import { listMedplumPatients, createMedplumPatient } from '../lib/medplum.mjs';

const VALID_GENDERS = new Set(['male', 'female', 'other', 'unknown']);

export const handler = async (event) => {
  const claims = getUserClaims(event);
  if (!claims) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    if (event.httpMethod === 'GET') {
      const q = event.queryStringParameters?.q || '';
      const result = await listMedplumPatients(q);
      return jsonResponse(200, result);
    }

    if (event.httpMethod === 'POST') {
      let body;
      try {
        body = JSON.parse(event.body || '{}');
      } catch {
        return jsonResponse(400, { error: 'Invalid JSON body' });
      }

      const givenName = String(body.givenName || '').trim();
      const familyName = String(body.familyName || '').trim();
      const gender = String(body.gender || '').trim().toLowerCase();
      const birthDate = String(body.birthDate || '').trim();

      if (!givenName || !familyName) {
        return jsonResponse(400, { error: 'givenName and familyName are required' });
      }
      if (gender && !VALID_GENDERS.has(gender)) {
        return jsonResponse(400, { error: 'gender must be male, female, other, or unknown' });
      }
      if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
        return jsonResponse(400, { error: 'birthDate must be YYYY-MM-DD' });
      }

      const patient = await createMedplumPatient({ givenName, familyName, gender, birthDate });
      console.log(JSON.stringify({ action: 'medplum_patient_created', patientId: patient.id, userId: claims.userId }));
      return jsonResponse(201, { patient });
    }

    return jsonResponse(405, { error: 'Method not allowed' });
  } catch (err) {
    console.error(JSON.stringify({ action: 'patients_api_error', error: err.message }));
    return jsonResponse(502, { error: err.message });
  }
};
