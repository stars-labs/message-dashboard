import type { AppRequest } from '../worker-context.js';
import { problemResponse } from '../contract/errors.js';
import { secretMatches } from '../lib/secret.js';

const BEARER = /^Bearer\s+([^\s]+)$/i;

/**
 * The voice agent presents `Authorization: Bearer <VOICE_AGENT_TOKEN>`. A missing
 * or malformed header is refused without consulting configuration, so anonymous
 * probes always see 401; a well-formed token without a configured secret sees 503.
 */
export async function requireVoiceToken(request: AppRequest): Promise<Response | null> {
  const header = request.headers.get('Authorization');
  const match = header?.match(BEARER);
  const presented = match?.[1];
  if (!presented) {
    return problemResponse(401, 'UNAUTHORIZED', 'Missing or malformed bearer token');
  }
  const expected = request.env.VOICE_AGENT_TOKEN;
  if (!expected) {
    return problemResponse(503, 'SERVICE_UNAVAILABLE', 'Voice agent token is not configured');
  }
  if (!(await secretMatches(presented, expected))) {
    return problemResponse(401, 'UNAUTHORIZED', 'Invalid bearer token');
  }
  return null;
}
