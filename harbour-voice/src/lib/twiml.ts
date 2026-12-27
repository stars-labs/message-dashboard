/**
 * Generates TwiML XML responses for Twilio Voice webhooks.
 */

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface ConversationRelayConfig {
  relayUrl: string;
  actionUrl: string;
  welcomeGreeting?: string;
  voice?: string;
  language?: string;
}

/**
 * Generates TwiML for Twilio Conversation Relay (Voice AI).
 * 
 * @param config - Conversation Relay configuration
 * @returns TwiML XML string
 */
export function generateConversationRelayTwiML(config: ConversationRelayConfig): string {
  const {
    relayUrl,
    actionUrl,
    welcomeGreeting = 'Hello, I am Harbour Voice assistant. How can I help you today?',
    voice = 'Polly.Joanna-Neural',
    language = 'en-US'
  } = config;
  
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(actionUrl)}">
    <ConversationRelay
      url="${escapeXml(relayUrl)}"
      voice="${escapeXml(voice)}"
      language="${escapeXml(language)}"
      welcomeGreeting="${escapeXml(welcomeGreeting)}"
      dtmfDetection="true"
      interruptible="true"
    />
  </Connect>
</Response>`;
}

/**
 * Returns a TwiML response with an error message.
 */
export function generateErrorTwiML(message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna-Neural">${escapeXml(message)}</Say>
  <Hangup/>
</Response>`;
}
