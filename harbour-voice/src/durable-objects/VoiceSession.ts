/**
 * VoiceSession Durable Object handles Twilio Conversation Relay WebSocket connections.
 */

import { DashboardClient } from '../lib/dashboard-client.js';
import { LLMProvider, type LLMMessage, type Tool, type ToolCall } from '../lib/llm-provider.js';
import { validateTwilioSignature, invalidSignatureResponse, authTokenNotConfiguredResponse } from '../lib/twilio-signature.js';

interface Env {
  TWILIO_AUTH_TOKEN: string;
  OPENAI_API_KEY: string;
  LLM_MODEL: string;
  OPENAI_BASE_URL?: string;
  VOICE_PUBLIC_HOST: string;
  VOICE_ALLOWED_CALLERS: string;
  VOICE_PIN: string;
  DASHBOARD_BASE_URL: string;
  VOICE_AGENT_TOKEN: string;
}

interface ConversationMessage {
  type: string;
  [key: string]: unknown;
}

interface SetupMessage extends ConversationMessage {
  type: 'setup';
  callSid: string;
  from: string;
  callType: string;
  customParameters?: Record<string, unknown>;
}

interface PromptMessage extends ConversationMessage {
  type: 'prompt';
  voicePrompt: string;
  last: boolean;
}

interface InterruptMessage extends ConversationMessage {
  type: 'interrupt';
}

interface DtmfMessage extends ConversationMessage {
  type: 'dtmf';
  digit: string;
}

const SYSTEM_PROMPT = `You are Harbour Voice, an AI assistant for the Harbour SMS modem fleet management system.

You can help users:
- Check fleet status (total SIMs, modems, online/offline counts)
- Look up specific SIM cards by label (like "S01"), carrier, or ICCID
- Search recent messages
- Get the latest verification code (requires PIN)
- Check carrier balances (requires PIN)

IMPORTANT SECURITY RULES:
- For sensitive operations (getting verification codes or balances), you MUST ask the user to enter their 4-digit PIN on the keypad.
- When the system confirms PIN authentication, you can then call the sensitive tools.
- NEVER share or speak the actual PIN digits.
- NEVER log or reveal verification codes in full - only confirm receipt.

When speaking verification codes:
- Speak each digit separately with a brief pause
- Example: "The code is: 1, 2, 3, 4, 5, 6"

Keep responses concise and natural. You cannot perform write operations - you can only query information.`;

const TOOLS: Tool[] = [
  {
    type: 'function',
    function: {
      name: 'get_fleet_status',
      description: 'Get overall fleet status including total SIMs, modems, and their online/offline counts',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_sim_status',
      description: 'Look up specific SIM cards by label (like S01), carrier name, ICCID, or phone number. Returns detailed info and recent messages.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search query: SIM label (S01), carrier name, ICCID, or phone number',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of results (default 5)',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_messages',
      description: 'Search recent messages by content, sender, recipient, or SIM. Can filter for unread messages.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search query for message content, phone number, or SIM label',
          },
          phone_iccid: {
            type: 'string',
            description: 'Filter by specific SIM ICCID',
          },
          unread: {
            type: 'boolean',
            description: 'Show only unread messages',
          },
          since_hours: {
            type: 'number',
            description: 'Look back this many hours (default 168 = 1 week)',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of results (default 10)',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_latest_verification_code',
      description: 'Get the most recent verification code/OTP. REQUIRES PIN AUTHENTICATION. Ask user to enter 4-digit PIN on keypad first.',
      parameters: {
        type: 'object',
        properties: {
          phone_iccid: {
            type: 'string',
            description: 'Optional: filter by specific SIM ICCID',
          },
          since_hours: {
            type: 'number',
            description: 'Look back this many hours (default 24)',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_balances',
      description: 'Get carrier balance information for SIMs. REQUIRES PIN AUTHENTICATION. Ask user to enter 4-digit PIN on keypad first.',
      parameters: {
        type: 'object',
        properties: {
          phone_iccid: {
            type: 'string',
            description: 'Optional: filter by specific SIM ICCID',
          },
          limit: {
            type: 'number',
            description: 'Maximum number of results (default 200)',
          },
        },
        required: [],
      },
    },
  },
];

const MAX_HISTORY = 20; // Keep last N messages to control token usage

export class VoiceSession {
  private state: DurableObjectState;
  private env: Env;
  private websocket: WebSocket | null = null;
  private callSid: string | null = null;
  private callerNumber: string | null = null;
  private pinAuthenticated = false;
  private pendingPinDigits = '';
  private conversationHistory: LLMMessage[] = [];
  private llmProvider: LLMProvider | null = null;
  private dashboardClient: DashboardClient | null = null;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    // WebSocket upgrade for Conversation Relay
    const upgrade = request.headers.get('Upgrade');
    if (upgrade !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    // Validate Twilio signature
    const authToken = this.env.TWILIO_AUTH_TOKEN;
    if (!authToken) {
      return authTokenNotConfiguredResponse();
    }

    const signature = request.headers.get('X-Twilio-Signature');
    if (!signature) {
      return invalidSignatureResponse();
    }

    const url = new URL(request.url);
    const fullUrl = url.toString();

    // For WebSocket, Twilio signs the full wss:// URL
    const isValid = await validateTwilioSignature(authToken, signature, fullUrl);
    if (!isValid) {
      console.error('[VoiceSession] Invalid Twilio signature');
      return invalidSignatureResponse();
    }

    // Accept WebSocket
    const pair = new WebSocketPair();
    const values = Object.values(pair);
    const client = values[0];
    const server = values[1];

    if (!client || !server) {
      return new Response('WebSocket pair creation failed', { status: 500 });
    }

    this.websocket = server;
    this.state.acceptWebSocket(server);

    server.addEventListener('message', (event) => {
      this.handleMessage(event.data).catch((error) => {
        console.error('[VoiceSession] Message handling error:', error);
      });
    });

    server.addEventListener('close', () => {
      this.cleanup();
    });

    server.addEventListener('error', (error) => {
      console.error('[VoiceSession] WebSocket error:', error);
      this.cleanup();
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private async handleMessage(data: unknown): Promise<void> {
    if (typeof data !== 'string') return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      console.error('[VoiceSession] Invalid JSON:', data);
      return;
    }

    if (!parsed || typeof parsed !== 'object') return;
    const message = parsed as ConversationMessage;

    console.log(`[VoiceSession] Received message type: ${message.type}`);

    switch (message.type) {
      case 'setup':
        await this.handleSetup(message as SetupMessage);
        break;
      case 'prompt':
        await this.handlePrompt(message as PromptMessage);
        break;
      case 'interrupt':
        await this.handleInterrupt(message as InterruptMessage);
        break;
      case 'dtmf':
        await this.handleDtmf(message as DtmfMessage);
        break;
      case 'error':
        console.error('[VoiceSession] Twilio error:', message);
        break;
      default:
        // Ignore unknown message types safely
        break;
    }
  }

  private async handleSetup(message: SetupMessage): Promise<void> {
    this.callSid = message.callSid;
    this.callerNumber = message.from;
    this.pinAuthenticated = false;
    this.pendingPinDigits = '';

    const last4 = this.callerNumber?.slice(-4) ?? 'unknown';
    console.log(`[VoiceSession] Setup: callSid=${this.callSid}, from=***${last4}`);

    // Check caller authorization
    const allowedCallers = this.env.VOICE_ALLOWED_CALLERS?.split(',').map(c => c.trim()) ?? [];
    const isAllowed = allowedCallers.includes('*') || 
                     (this.callerNumber && allowedCallers.includes(this.callerNumber));

    if (!isAllowed) {
      console.warn(`[VoiceSession] Unauthorized caller: ***${last4}`);
      this.sendText('I\'m sorry, your number is not authorized to use this service.', true);
      return;
    }

    // Initialize clients
    this.llmProvider = new LLMProvider({
      apiKey: this.env.OPENAI_API_KEY,
      model: this.env.LLM_MODEL,
      baseUrl: this.env.OPENAI_BASE_URL ?? undefined,
    });

    this.dashboardClient = new DashboardClient({
      baseUrl: this.env.DASHBOARD_BASE_URL,
      token: this.env.VOICE_AGENT_TOKEN,
    });

    // Initialize conversation with system prompt
    this.conversationHistory = [
      { role: 'system', content: SYSTEM_PROMPT },
    ];
  }

  private async handlePrompt(message: PromptMessage): Promise<void> {
    if (!message.last) return; // Wait for complete utterance

    const userText = message.voicePrompt?.trim();
    if (!userText) return;

    console.log(`[VoiceSession] User prompt: ${userText.slice(0, 100)}`);

    // Add user message to history
    this.conversationHistory.push({
      role: 'user',
      content: userText,
    });

    // Trim history if too long
    if (this.conversationHistory.length > MAX_HISTORY) {
      // Keep system prompt + recent messages
      this.conversationHistory = [
        this.conversationHistory[0]!,
        ...this.conversationHistory.slice(-MAX_HISTORY + 1),
      ];
    }

    await this.runLLMLoop();
  }

  private async handleInterrupt(_message: InterruptMessage): Promise<void> {
    console.log('[VoiceSession] Interrupt received, aborting LLM stream');
    this.llmProvider?.abort();
  }

  private async handleDtmf(message: DtmfMessage): Promise<void> {
    const digit = message.digit;
    if (!digit || digit.length !== 1 || !/^[0-9*#]$/.test(digit)) return;

    // Only accumulate numeric digits for PIN
    if (/^[0-9]$/.test(digit)) {
      this.pendingPinDigits += digit;
      console.log(`[VoiceSession] DTMF digit collected (${this.pendingPinDigits.length}/4)`);

      // Check PIN when we have 4 digits
      if (this.pendingPinDigits.length === 4) {
        const enteredPin = this.pendingPinDigits;
        this.pendingPinDigits = '';

        const expectedPin = this.env.VOICE_PIN;
        if (!expectedPin) {
          this.sendText('PIN authentication is not configured.', true);
          return;
        }

        // Constant-time comparison
        const matches = this.constantTimeCompare(enteredPin, expectedPin);
        if (matches) {
          this.pinAuthenticated = true;
          console.log('[VoiceSession] PIN authenticated successfully');
          this.sendText('PIN verified. You can now access sensitive information.', true);
        } else {
          console.warn('[VoiceSession] PIN authentication failed');
          this.sendText('Incorrect PIN. Please try again.', true);
        }
      }
    } else if (digit === '#') {
      // Clear pending digits on #
      this.pendingPinDigits = '';
    }
  }

  private constantTimeCompare(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let result = 0;
    for (let i = 0; i < a.length; i++) {
      result |= (a.charCodeAt(i) ?? 0) ^ (b.charCodeAt(i) ?? 0);
    }
    return result === 0;
  }

  private async runLLMLoop(): Promise<void> {
    if (!this.llmProvider || !this.dashboardClient) {
      this.sendText('Service not ready. Please try again.', true);
      return;
    }

    let assistantMessage = '';
    let toolCalls: ToolCall[] = [];

    try {
      // Stream LLM response
      for await (const chunk of this.llmProvider.stream(this.conversationHistory, TOOLS)) {
        if (chunk.type === 'text' && chunk.text) {
          assistantMessage += chunk.text;
          this.sendText(chunk.text, false);
        } else if (chunk.type === 'tool_call' && chunk.tool_calls) {
          toolCalls = chunk.tool_calls;
        } else if (chunk.type === 'done') {
          this.sendText('', true); // Final chunk
        }
      }

      // Add assistant message to history
      if (assistantMessage || toolCalls.length > 0) {
        const message: LLMMessage = {
          role: 'assistant',
          content: assistantMessage || null,
        };
        if (toolCalls.length > 0) {
          message.tool_calls = toolCalls;
        }
        this.conversationHistory.push(message);
      }

      // Execute tool calls
      if (toolCalls.length > 0) {
        for (const toolCall of toolCalls) {
          const result = await this.executeToolCall(toolCall);
          this.conversationHistory.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            name: toolCall.function.name,
            content: JSON.stringify(result),
          });
        }

        // Run LLM again with tool results
        await this.runLLMLoop();
      }

    } catch (error) {
      console.error('[VoiceSession] LLM loop error:', error);
      this.sendText('Sorry, I encountered an error. Please try again.', true);
    }
  }

  private async executeToolCall(toolCall: ToolCall): Promise<unknown> {
    const { name, arguments: argsJson } = toolCall.function;
    console.log(`[VoiceSession] Executing tool: ${name}`);

    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(argsJson) as Record<string, unknown>;
    } catch {
      return { error: 'Invalid tool arguments' };
    }

    // Check PIN authentication for sensitive operations
    const sensitiveOps = ['get_latest_verification_code', 'get_balances'];
    if (sensitiveOps.includes(name) && !this.pinAuthenticated) {
      return {
        error: 'AUTH_REQUIRED',
        message: 'This operation requires PIN authentication. Please ask the user to enter their 4-digit PIN on the keypad.',
      };
    }

    if (!this.dashboardClient) {
      return { error: 'Dashboard client not initialized' };
    }

    try {
      switch (name) {
        case 'get_fleet_status':
          return await this.dashboardClient.getFleetStatus();
        
        case 'get_sim_status':
          return await this.dashboardClient.getSimStatus(
            String(args['query'] ?? ''),
            typeof args['limit'] === 'number' ? args['limit'] : undefined
          );
        
        case 'search_messages': {
          const query = typeof args['query'] === 'string' ? args['query'] : undefined;
          const phoneIccid = typeof args['phone_iccid'] === 'string' ? args['phone_iccid'] : undefined;
          const unread = typeof args['unread'] === 'boolean' ? args['unread'] : undefined;
          const sinceHours = typeof args['since_hours'] === 'number' ? args['since_hours'] : undefined;
          const limit = typeof args['limit'] === 'number' ? args['limit'] : undefined;
          const params: Parameters<typeof this.dashboardClient.searchMessages>[0] = {};
          if (query !== undefined) params.query = query;
          if (phoneIccid !== undefined) params.phone_iccid = phoneIccid;
          if (unread !== undefined) params.unread = unread;
          if (sinceHours !== undefined) params.since_hours = sinceHours;
          if (limit !== undefined) params.limit = limit;
          return await this.dashboardClient.searchMessages(params);
        }
        
        case 'get_latest_verification_code': {
          const phoneIccid = typeof args['phone_iccid'] === 'string' ? args['phone_iccid'] : undefined;
          const sinceHours = typeof args['since_hours'] === 'number' ? args['since_hours'] : undefined;
          return await this.dashboardClient.getLatestVerificationCode(phoneIccid, sinceHours);
        }
        
        case 'get_balances': {
          const phoneIccid = typeof args['phone_iccid'] === 'string' ? args['phone_iccid'] : undefined;
          const limit = typeof args['limit'] === 'number' ? args['limit'] : undefined;
          return await this.dashboardClient.getBalances(phoneIccid, limit);
        }
        
        default:
          return { error: `Unknown tool: ${name}` };
      }
    } catch (error) {
      console.error(`[VoiceSession] Tool ${name} error:`, error);
      return { error: String(error) };
    }
  }

  private sendText(text: string, last: boolean): void {
    if (!this.websocket) return;

    const message = {
      type: 'text',
      token: text,
      last,
    };

    try {
      this.websocket.send(JSON.stringify(message));
    } catch (error) {
      console.error('[VoiceSession] Failed to send message:', error);
    }
  }

  private cleanup(): void {
    this.llmProvider?.abort();
    this.websocket = null;
    this.callSid = null;
    this.callerNumber = null;
    this.pinAuthenticated = false;
    this.pendingPinDigits = '';
    console.log('[VoiceSession] Session cleaned up');
  }
}
