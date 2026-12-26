import { describe, test, expect } from 'bun:test';
import { generateConversationRelayTwiML, generateErrorTwiML } from './twiml.js';

describe('twiml', () => {
  test('generates valid ConversationRelay TwiML', () => {
    const twiml = generateConversationRelayTwiML({
      relayUrl: 'wss://example.com/relay',
      actionUrl: 'https://example.com/action',
      welcomeGreeting: 'Hello world',
      voice: 'Polly.Joanna-Neural',
      language: 'en-US',
    });

    expect(twiml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(twiml).toContain('<Response>');
    expect(twiml).toContain('<Connect action="https://example.com/action">');
    expect(twiml).toContain('<ConversationRelay');
    expect(twiml).toContain('url="wss://example.com/relay"');
    expect(twiml).toContain('voice="Polly.Joanna-Neural"');
    expect(twiml).toContain('language="en-US"');
    expect(twiml).toContain('welcomeGreeting="Hello world"');
    expect(twiml).toContain('dtmfDetection="true"');
    expect(twiml).toContain('interruptible="true"');
    expect(twiml).toMatch(/<ConversationRelay[^>]*\/>/); // Self-closing tag
    expect(twiml).toContain('</Connect>');
    expect(twiml).toContain('</Response>');
  });

  test('escapes XML special characters', () => {
    const twiml = generateConversationRelayTwiML({
      relayUrl: 'wss://example.com/relay?foo=bar&baz=qux',
      actionUrl: 'https://example.com/action',
      welcomeGreeting: 'Hello "world" & <test>',
    });

    expect(twiml).toContain('url="wss://example.com/relay?foo=bar&amp;baz=qux"');
    expect(twiml).toContain('welcomeGreeting="Hello &quot;world&quot; &amp; &lt;test&gt;"');
  });

  test('generates error TwiML', () => {
    const twiml = generateErrorTwiML('Service unavailable');

    expect(twiml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(twiml).toContain('<Response>');
    expect(twiml).toContain('<Say voice="Polly.Joanna-Neural">Service unavailable</Say>');
    expect(twiml).toContain('<Hangup/>');
    expect(twiml).toContain('</Response>');
  });

  test('escapes error message', () => {
    const twiml = generateErrorTwiML('Error: <script>alert("xss")</script>');

    expect(twiml).toContain('Error: &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(twiml).not.toContain('<script>');
  });
});
