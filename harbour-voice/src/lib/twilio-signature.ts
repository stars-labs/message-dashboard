/**
 * Validates Twilio request signatures using HMAC-SHA1.
 * https://www.twilio.com/docs/usage/security#validating-requests
 */

async function hmacSha1(key: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(key);
  const messageData = encoder.encode(message);
  
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

/**
 * Builds the signature string from URL and body parameters.
 * For GET/WebSocket: just the URL.
 * For POST: URL + sorted body parameters concatenated.
 */
function buildSignatureString(url: string, params: Record<string, string>): string {
  const sortedKeys = Object.keys(params).sort();
  let result = url;
  for (const key of sortedKeys) {
    result += key + (params[key] ?? '');
  }
  return result;
}

/**
 * Validates a Twilio request signature.
 * 
 * @param authToken - Twilio auth token
 * @param signature - X-Twilio-Signature header value
 * @param url - Full request URL (must be exact, including scheme and query params)
 * @param params - POST body parameters (empty for GET/WebSocket)
 * @returns true if signature is valid
 */
export async function validateTwilioSignature(
  authToken: string,
  signature: string,
  url: string,
  params: Record<string, string> = {}
): Promise<boolean> {
  const expected = await hmacSha1(authToken, buildSignatureString(url, params));
  
  // Constant-time comparison
  if (expected.length !== signature.length) {
    return false;
  }
  
  let result = 0;
  for (let i = 0; i < expected.length; i++) {
    result |= (expected.charCodeAt(i) ?? 0) ^ (signature.charCodeAt(i) ?? 0);
  }
  
  return result === 0;
}

/**
 * Returns a 401 response for invalid Twilio signature.
 */
export function invalidSignatureResponse(): Response {
  return new Response('Invalid Twilio signature', { status: 401 });
}

/**
 * Returns a 503 response when auth token is not configured.
 */
export function authTokenNotConfiguredResponse(): Response {
  return new Response('Twilio auth token not configured', { status: 503 });
}
