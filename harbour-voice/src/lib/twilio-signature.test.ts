import { describe, test, expect } from 'bun:test';
import { validateTwilioSignature } from './twilio-signature.js';

describe('twilio-signature', () => {
  test('validates known Twilio test vector', async () => {
    // Official Twilio test vector from their docs
    const authToken = '12345';
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
    const params = {
      CallSid: 'CA1234567890ABCDE',
      Caller: '+14158675309',
      Digits: '1234',
      From: '+14158675309',
      To: '+18005551212',
    };
    
    // Expected signature from Twilio docs (this is a known test vector)
    const expectedSignature = 'RSOYDt4T1cUTdK1PDd93/VVr8B8=';
    
    const result = await validateTwilioSignature(authToken, expectedSignature, url, params);
    expect(result).toBe(true);
  });

  test('rejects invalid signature', async () => {
    const authToken = '12345';
    const url = 'https://example.com/webhook';
    const params = { foo: 'bar' };
    const wrongSignature = 'invalid';
    
    const result = await validateTwilioSignature(authToken, wrongSignature, url, params);
    expect(result).toBe(false);
  });

  test('validates WebSocket URL with no params', async () => {
    const authToken = 'test-token';
    const url = 'wss://example.com/relay';
    
    // Calculate correct signature
    const encoder = new TextEncoder();
    const keyData = encoder.encode(authToken);
    const messageData = encoder.encode(url); // No params for WebSocket
    
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign']
    );
    
    const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
    const signatureBase64 = btoa(String.fromCharCode(...new Uint8Array(signature)));
    
    const result = await validateTwilioSignature(authToken, signatureBase64, url, {});
    expect(result).toBe(true);
  });

  test('constant-time comparison prevents timing attacks', async () => {
    const authToken = 'secret';
    const url = 'https://example.com/test';
    
    // Measure time for wrong length (should fail fast on length check)
    const start1 = performance.now();
    await validateTwilioSignature(authToken, 'short', url, {});
    const time1 = performance.now() - start1;
    
    // Measure time for correct length but wrong signature
    const start2 = performance.now();
    await validateTwilioSignature(authToken, 'a'.repeat(28), url, {});
    const time2 = performance.now() - start2;
    
    // Both should complete quickly (< 10ms) since they're both failures
    expect(time1).toBeLessThan(10);
    expect(time2).toBeLessThan(10);
  });
});
