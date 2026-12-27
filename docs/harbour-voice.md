# Harbour Voice - Twilio Voice AI Integration

**Status:** Hackathon prototype (Twilio Voice AI Hackathon, deadline 2027-01-25)

## Overview

Harbour Voice is a Twilio Conversation Relay integration that lets authorized callers query the SMS modem fleet by voice. It's a **read-only** voice interface that never modifies production data.

## Architecture

```
Phone call → Twilio Voice
                ↓
          /twilio/voice webhook (validates signature, returns TwiML)
                ↓
          <ConversationRelay url="wss://.../twilio/relay" />
                ↓
          VoiceSession Durable Object
            - WebSocket connection to Twilio
            - LLM streaming (OpenAI-compatible)
            - Tool execution
            - PIN authentication (DTMF)
                ↓
          Dashboard Worker /api/voice/query
            - Token authentication
            - Read-only D1 queries
            - Production database (read-only)
```

## Components

### 1. Main Dashboard Worker Extensions

**Location:** `sms-dashboard/`

**New Routes:**

- `POST /api/voice/query` - Read-only voice agent API
  - Auth: `Authorization: Bearer <VOICE_AGENT_TOKEN>`
  - Operations: `fleet_status`, `sim_status`, `search_messages`, `latest_verification_code`, `balances`
  - Strictly read-only (SELECT only)
  - Input validation with valibot
  - Result size limits

**Files Added:**

- `server/handlers/voice.ts` - Voice query handler
- `server/handlers/voice.test.ts` - Handler tests
- `server/db/voice.ts` - Read-only DB queries
- `server/utils/voice-token.ts` - Token authentication
- `shared/api/voice.ts` - Query schemas
- `shared/api/contract/voice.ts` - oRPC contract

**Integration:**

- Contract route: `{ kind: 'voice' }` access control
- Signature validation: constant-time `secretMatches`
- OpenAPI: generated schema includes voice routes

### 2. Harbour Voice Worker

**Location:** `harbour-voice/`

**Package:** Standalone Cloudflare Worker with Durable Objects

**Routes:**

- `GET /health` - Health check
- `POST /twilio/voice` - Inbound voice webhook (returns TwiML)
- `GET /twilio/relay` - WebSocket relay (Conversation Relay)
- `POST /twilio/action` - Post-call action callback

**Key Classes:**

- `VoiceSession` (Durable Object) - WebSocket session manager
  - Twilio signature validation
  - Caller authorization (phone number allowlist)
  - LLM streaming (OpenAI-compatible API)
  - Tool execution (5 read-only tools)
  - PIN authentication via DTMF keypad
  - Conversation history management (bounded)
  - Interrupt handling (abort in-flight LLM)

**Libraries:**

- `lib/twilio-signature.ts` - HMAC-SHA1 signature validation
- `lib/twiml.ts` - TwiML XML generation
- `lib/dashboard-client.ts` - Dashboard API client
- `lib/llm-provider.ts` - OpenAI-compatible streaming

## Security Model

### Authentication Layers

1. **Twilio Signature Validation**
   - HMAC-SHA1 with `TWILIO_AUTH_TOKEN`
   - Validates voice webhook and WebSocket upgrade
   - Constant-time comparison
   - Fail closed if token not configured

2. **Caller Allowlist**
   - `VOICE_ALLOWED_CALLERS` env var (comma-separated phone numbers or `*`)
   - Checked on call setup
   - Unauthorized callers hear error message and disconnect

3. **Dashboard API Token**
   - `Authorization: Bearer <VOICE_AGENT_TOKEN>`
   - Validated by `requireVoiceToken` middleware
   - Constant-time comparison
   - Fail closed (503) if not configured

4. **PIN Authentication for Sensitive Operations**
   - 4-digit PIN entered via phone keypad (DTMF)
   - Required for: `get_latest_verification_code`, `get_balances`
   - Per-session state (must re-enter for each call)
   - Constant-time comparison
   - Agent prompts caller to enter PIN when needed

### Data Protection

- **Verification codes:** Redacted in logs and message content
- **Phone numbers:** Only last 4 digits logged
- **PIN:** Never logged or sent to LLM
- **Secrets:** Never committed, set via `wrangler secret put`
- **Read-only operations:** No writes, SMS sends, or state changes possible

## Available Operations

### 1. Fleet Status

**Tool:** `get_fleet_status`

**Returns:**

- Total SIM count
- Status breakdown (active, offline, unassigned, etc.)
- Modem counts (connected, disconnected, error)
- Last daemon heartbeat
- List of all SIMs with status

### 2. SIM Status

**Tool:** `get_sim_status(query, limit)`

**Query:** SIM label (S01), carrier name, ICCID, or phone number

**Returns:**

- Matching SIMs with detailed status
- Recent messages (last 3 per SIM)
- Service type, role, balance threshold

### 3. Search Messages

**Tool:** `search_messages(query?, phone_iccid?, unread?, since_hours?, limit?)`

**Returns:**

- Recent messages matching criteria
- Time window (default 1 week)
- Verification codes redacted in content
- Bounded by limits (default 10)

### 4. Latest Verification Code 🔒

**Tool:** `get_latest_verification_code(phone_iccid?, since_hours?)`

**Requires:** PIN authentication

**Returns:**

- Latest OTP/verification code
- SIM label and sender number
- Timestamp (default 24 hours lookback)
- Or `AUTH_REQUIRED` if PIN not entered

### 5. Balances 🔒

**Tool:** `get_balances(phone_iccid?, limit?)`

**Requires:** PIN authentication

**Returns:**

- Latest balance info per SIM
- Cash balance, carrier, country
- Low balance flag
- Check timestamp

## Call Flow Example

```
1. User dials +16693695080
2. Twilio → POST /twilio/voice (signature validated)
3. Worker → TwiML with <ConversationRelay wss://...>
4. Twilio → WebSocket /twilio/relay
5. VoiceSession DO:
   - Validates signature
   - Checks caller allowlist
   - Initializes LLM and dashboard client
   - Sends welcome greeting
6. User: "What's the fleet status?"
7. Agent:
   - Transcribes user speech (Twilio)
   - Streams to LLM with tool schemas
   - LLM calls get_fleet_status tool
   - Fetches from /api/voice/query
   - LLM formulates natural response
   - Streams tokens to Twilio TTS
8. User hears: "You have 36 SIMs, 24 online..."
9. User: "Get me the latest verification code"
10. Agent: "Please enter your 4-digit PIN on the keypad"
11. User presses: 1 2 3 4 (DTMF)
12. Agent validates PIN, marks session authenticated
13. Agent calls get_latest_verification_code
14. Agent: "The code is: 5, 6, 7, 8, 9, 0"
```

## Configuration

### Dashboard Worker (`sms-dashboard`)

**Secrets:**

- `VOICE_AGENT_TOKEN` - Bearer token for voice API (generate secure random)

**Changes:**

- Added voice handler to contract router
- Added voice middleware to access control
- OpenAPI schema updated

### Harbour Voice Worker

**Secrets (via `wrangler secret put`):**

- `TWILIO_AUTH_TOKEN` - From Twilio Console
- `OPENAI_API_KEY` - OpenAI (or compatible) API key
- `VOICE_AGENT_TOKEN` - Must match dashboard Worker
- `VOICE_PIN` - 4-digit PIN

**Variables (`wrangler.toml`):**

- `LLM_MODEL` - e.g., `gpt-4o-mini`
- `OPENAI_BASE_URL` - Optional, for compatible APIs
- `VOICE_PUBLIC_HOST` - Worker hostname
- `VOICE_ALLOWED_CALLERS` - `*` or comma-separated numbers
- `DASHBOARD_BASE_URL` - `https://sexy.itoken.world`

### Twilio Console

1. Accept Predictive/Generative AI/ML Features Addendum
2. Configure phone number +16693695080:
   - Webhook: `https://<VOICE_PUBLIC_HOST>/twilio/voice`
   - Method: POST

## Development

```bash
# Dashboard (read-only API)
cd sms-dashboard
bun test                          # Run tests
bun run typecheck                 # Type check

# Harbour Voice Worker
cd harbour-voice
bun install
bun test                          # Run tests
bun run typecheck                 # Type check
bun run dev                       # Dev server (requires secrets in cloud)
```

## Deployment

**Prerequisites:**

1. Dashboard Worker deployed with `VOICE_AGENT_TOKEN` secret
2. Twilio account with AI features addendum accepted
3. All secrets prepared (never commit them)

**Steps:**

```bash
# 1. Deploy dashboard (if voice API changes)
cd sms-dashboard
bun run deploy

# 2. Deploy harbour-voice
cd harbour-voice
wrangler secret put TWILIO_AUTH_TOKEN
wrangler secret put OPENAI_API_KEY
wrangler secret put VOICE_AGENT_TOKEN
wrangler secret put VOICE_PIN
bun run deploy

# 3. Configure Twilio Console webhook
# Point +16693695080 to https://<VOICE_PUBLIC_HOST>/twilio/voice

# 4. Test
curl https://<VOICE_PUBLIC_HOST>/health
# Call +16693695080
```

## Testing

### Unit Tests

- Twilio signature validation (including known test vectors)
- TwiML XML generation and escaping
- Constant-time comparison for security
- Dashboard client error handling

### Manual Testing

1. Deploy to Workers (staging or production)
2. Set all secrets
3. Configure Twilio webhook
4. Call the number
5. Test operations:
   - Fleet status (no PIN)
   - SIM lookup (no PIN)
   - Message search (no PIN)
   - Verification code (requires PIN)
   - Balances (requires PIN)
6. Test interruption (speak while agent is talking)
7. Test incorrect PIN
8. Test unauthorized caller

## Limitations & Future Work

### Current Limitations

- Read-only operations only (by design)
- No audio recording or storage
- Global PIN (not per-caller)
- Conversation history capped at 20 messages
- English only
- Caller allowlist is static (no dynamic provisioning)

### Potential Enhancements

1. **Write operations** (after hackathon):
   - Send SMS via voice command
   - Trigger balance checks
   - Update SIM notes

2. **Authentication**:
   - Per-caller PINs
   - Auth0 integration
   - Caller ID verification

3. **Features**:
   - Multi-language support (Chinese, Spanish)
   - Conversation persistence across calls
   - Voicemail transcription
   - Balance alerts via voice
   - Fleet health monitoring

4. **Analytics**:
   - Call logs and transcripts
   - Popular queries
   - PIN failure tracking
   - Response latency metrics

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| "Invalid Twilio signature" | Wrong `TWILIO_AUTH_TOKEN` or URL mismatch | Verify token, check webhook URL |
| "Service is not configured" | Missing secret/var | Set required secrets |
| "Your number is not authorized" | Caller not in allowlist | Add to `VOICE_ALLOWED_CALLERS` or set `*` |
| "PIN authentication is not configured" | `VOICE_PIN` not set | Set `VOICE_PIN` secret |
| "Dashboard API error (401)" | Token mismatch | Ensure both Workers have same token |
| Agent doesn't respond | LLM API error | Check `OPENAI_API_KEY`, model availability |
| Interrupt doesn't work | Not supported in Twilio yet | Wait for Twilio feature |

## References

- [Twilio Conversation Relay Docs](https://www.twilio.com/docs/voice/twiml/conversationrelay)
- [Twilio Request Validation](https://www.twilio.com/docs/usage/security#validating-requests)
- [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/)
- [OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat)
- [Dashboard data contracts](data-contracts.md)
