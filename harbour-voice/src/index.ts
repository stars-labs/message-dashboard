/**
 * Harbour Voice - Twilio Voice AI integration for SMS modem fleet management.
 */

import { VoiceSession } from './durable-objects/VoiceSession.js';
import { generateConversationRelayTwiML, generateErrorTwiML } from './lib/twiml.js';
import { validateTwilioSignature } from './lib/twilio-signature.js';

export { VoiceSession };

interface Env {
  VOICE_SESSION: DurableObjectNamespace;
  TWILIO_AUTH_TOKEN: string;
  VOICE_PUBLIC_HOST: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Health check
    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json({ status: 'ok', service: 'harbour-voice' });
    }

    // Twilio voice webhook
    if (url.pathname === '/twilio/voice' && request.method === 'POST') {
      return handleVoiceWebhook(request, env);
    }

    // Twilio action callback (called after conversation ends)
    if (url.pathname === '/twilio/action' && request.method === 'POST') {
      // No special action needed; just acknowledge
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><Response></Response>',
        { headers: { 'Content-Type': 'text/xml' } }
      );
    }

    // WebSocket relay endpoint
    if (url.pathname === '/twilio/relay' && request.method === 'GET') {
      return handleRelayWebSocket(request, env);
    }

    return new Response('Not found', { status: 404 });
  },
};

async function handleVoiceWebhook(request: Request, env: Env): Promise<Response> {
  // Validate Twilio signature
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    console.error('[Voice] TWILIO_AUTH_TOKEN not configured');
    return new Response(generateErrorTwiML('Service is not configured.'), {
      status: 503,
      headers: { 'Content-Type': 'text/xml' },
    });
  }

  const signature = request.headers.get('X-Twilio-Signature');
  if (!signature) {
    console.error('[Voice] Missing X-Twilio-Signature header');
    return new Response(generateErrorTwiML('Invalid request.'), {
      status: 401,
      headers: { 'Content-Type': 'text/xml' },
    });
  }

  // Parse form body
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/x-www-form-urlencoded')) {
    console.error('[Voice] Invalid Content-Type');
    return new Response(generateErrorTwiML('Invalid request format.'), {
      status: 400,
      headers: { 'Content-Type': 'text/xml' },
    });
  }

  const formData = await request.formData();
  const params: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string') {
      params[key] = value;
    }
  }

  const url = new URL(request.url);
  const fullUrl = `${url.protocol}//${url.host}${url.pathname}`;

  const isValid = await validateTwilioSignature(authToken, signature, fullUrl, params);
  if (!isValid) {
    console.error('[Voice] Invalid Twilio signature');
    return new Response(generateErrorTwiML('Invalid signature.'), {
      status: 401,
      headers: { 'Content-Type': 'text/xml' },
    });
  }

  // Log call info (last 4 digits only)
  const from = params['From'] ?? 'unknown';
  const callSid = params['CallSid'] ?? 'unknown';
  const last4 = from.slice(-4);
  console.log(`[Voice] Incoming call: callSid=${callSid}, from=***${last4}`);

  // Build relay WebSocket URL
  const publicHost = env.VOICE_PUBLIC_HOST;
  if (!publicHost) {
    console.error('[Voice] VOICE_PUBLIC_HOST not configured');
    return new Response(generateErrorTwiML('Service is not configured.'), {
      status: 503,
      headers: { 'Content-Type': 'text/xml' },
    });
  }

  const relayUrl = `wss://${publicHost}/twilio/relay`;
  const actionUrl = `https://${publicHost}/twilio/action`;

  const twiml = generateConversationRelayTwiML({
    relayUrl,
    actionUrl,
    welcomeGreeting: 'Hello, I am Harbour Voice assistant. How can I help you today?',
    voice: 'Polly.Joanna-Neural',
    language: 'en-US',
  });

  return new Response(twiml, {
    headers: { 'Content-Type': 'text/xml' },
  });
}

async function handleRelayWebSocket(request: Request, env: Env): Promise<Response> {
  // Get a stable Durable Object ID for this call
  // We use a random ID for each WebSocket connection; Twilio will only open one per call
  const id = env.VOICE_SESSION.newUniqueId();
  const stub = env.VOICE_SESSION.get(id);

  // Forward the request to the Durable Object
  return stub.fetch(request);
}
