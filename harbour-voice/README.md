# Harbour Voice

Twilio Voice AI integration for the Harbour SMS modem fleet management system (Twilio Voice AI Hackathon entry).

## Architecture

```
Phone call → Twilio → Cloudflare Worker → Durable Object (WebSocket)
                                                 ↓
                                          OpenAI LLM + Tools
                                                 ↓
                                          Dashboard Read-Only API
                                                 ↓
                                          Production D1 Database
```

**Key Components:**

- **Main Worker** (`src/index.ts`): Handles Twilio voice webhooks and WebSocket relay setup
- **VoiceSession DO** (`src/durable-objects/VoiceSession.ts`): Manages WebSocket connection, LLM streaming, tool execution, and PIN authentication
- **Dashboard Client** (`src/lib/dashboard-client.ts`): Queries the read-only voice API in the main dashboard Worker
- **LLM Provider** (`src/lib/llm-provider.ts`): Streams OpenAI-compatible chat completions with tool calling
- **Twilio Signature** (`src/lib/twilio-signature.ts`): Validates Twilio request signatures using HMAC-SHA1
- **TwiML Generator** (`src/lib/twiml.ts`): Generates XML responses for Twilio voice webhooks

## Features

The voice agent can:

- ✅ **Check fleet status** - Total SIMs, modems, online/offline counts
- ✅ **Look up SIM cards** - By label (S01), carrier, ICCID, or phone number
- ✅ **Search messages** - Recent messages by content, sender, or SIM
- 🔒 **Get verification codes** - Latest OTP/verification code (PIN required)
- 🔒 **Check balances** - Carrier balance info (PIN required)

**Security:**

- Twilio signature validation on all inbound requests (voice webhook & WebSocket)
- Caller number allowlist (configurable)
- 4-digit PIN authentication via DTMF keypad for sensitive operations
- Constant-time comparisons for secrets
- Read-only dashboard API (no write operations)
- Verification codes redacted in logs and messages

## Environment Variables & Secrets

| Name | Type | Description | Example |
|------|------|-------------|---------|
| `TWILIO_AUTH_TOKEN` | Secret | Twilio account auth token for signature validation | (from Twilio Console) |
| `OPENAI_API_KEY` | Secret | OpenAI (or compatible) API key | `sk-...` |
| `VOICE_AGENT_TOKEN` | Secret | Bearer token for dashboard read-only API | (generate secure random) |
| `VOICE_PIN` | Secret | 4-digit PIN for sensitive operations | `1234` |
| `LLM_MODEL` | Var | LLM model name | `gpt-4o-mini` |
| `OPENAI_BASE_URL` | Var | Optional LLM base URL (for compatible APIs) | `https://api.openai.com/v1` |
| `VOICE_PUBLIC_HOST` | Var | Public hostname for this Worker | `harbour-voice.example.workers.dev` |
| `VOICE_ALLOWED_CALLERS` | Var | Comma-separated phone numbers or `*` | `+16505551234,+16505555678` or `*` |
| `DASHBOARD_BASE_URL` | Var | Base URL of the main dashboard Worker | `https://sexy.itoken.world` |

**Setting Secrets** (never commit them):

```bash
wrangler secret put TWILIO_AUTH_TOKEN
wrangler secret put OPENAI_API_KEY
wrangler secret put VOICE_AGENT_TOKEN
wrangler secret put VOICE_PIN
```

## Local Development

```bash
# Install dependencies
bun install

# Run typecheck
bun run typecheck

# Run tests
bun run test

# Dev server (requires secrets in Cloudflare)
bun run dev
```

**Note:** Local `wrangler dev` with `--remote` flag is recommended because Durable Objects and secrets work best in the cloud.

## Testing

```bash
bun test
```

Tests cover:

- Twilio signature validation (including known test vectors)
- TwiML XML generation and escaping
- Constant-time comparison for security
- Dashboard client error handling

**Manual Testing:**

1. Deploy to Cloudflare Workers
2. Configure secrets (see above)
3. Set up Twilio Console (see below)
4. Call the Twilio number and interact with the voice agent

## Twilio Console Setup

1. **Accept AI/ML Addendum**
   - Go to [Twilio Console](https://console.twilio.com/)
   - Accept the "Predictive, Generative AI, and Machine Learning Features Addendum" if prompted

2. **Configure Phone Number**
   - Navigate to Phone Numbers → Manage → Active numbers
   - Select phone number: `+16693695080`
   - Under "Voice Configuration":
     - Configure with: Webhooks, TwiML Bins, Functions, Studio, or Proxy
     - A call comes in: Webhook
     - URL: `https://<VOICE_PUBLIC_HOST>/twilio/voice`
     - HTTP: POST
   - Save

3. **Verify Webhook URL**
   - Twilio will validate the signature when saving
   - Ensure `TWILIO_AUTH_TOKEN` secret is set correctly

## Deployment

```bash
# Deploy to Cloudflare Workers
bun run deploy

# Verify deployment
curl https://<VOICE_PUBLIC_HOST>/health
# Should return: {"status":"ok","service":"harbour-voice"}
```

**Before deploying:**

1. Set all secrets (see Environment Variables section)
2. Update `VOICE_PUBLIC_HOST` in `wrangler.toml` to match your Worker's hostname
3. Ensure dashboard Worker is deployed and `DASHBOARD_BASE_URL` is correct
4. Verify `VOICE_AGENT_TOKEN` matches the token configured in dashboard Worker

## Demo Call Flow

1. **User calls** `+16693695080`
2. **Twilio** validates signature and sends webhook to `/twilio/voice`
3. **Worker** returns TwiML with `<ConversationRelay>` pointing to WebSocket
4. **Twilio** opens WebSocket to `/twilio/relay`
5. **VoiceSession DO** validates signature, checks caller allowlist, initializes LLM
6. **User speaks:** "What's the fleet status?"
7. **Agent** calls `get_fleet_status` tool → Dashboard API → Returns data
8. **Agent** responds: "You have 36 SIMs, 24 online, 12 offline..."
9. **User speaks:** "Get me the latest verification code"
10. **Agent** detects PIN required: "Please enter your 4-digit PIN on the keypad"
11. **User presses** `1 2 3 4` on phone keypad (DTMF)
12. **Agent** validates PIN, marks session as authenticated
13. **Agent** calls `get_latest_verification_code` tool → Returns OTP
14. **Agent** speaks: "The code is: 5, 6, 7, 8, 9, 0"

## Dashboard API Integration

Harbour Voice queries the main dashboard Worker's read-only API at `/api/voice/query`.

**Authentication:** `Authorization: Bearer <VOICE_AGENT_TOKEN>`

**Operations:**

- `fleet_status` - Total counts and lists
- `sim_status` - Look up specific SIMs
- `search_messages` - Search recent messages
- `latest_verification_code` - Get latest OTP
- `balances` - Get carrier balances

See `sms-dashboard/shared/api/voice.ts` for full schemas.

## Limitations & Future Work

**Current Limitations:**

- Read-only operations only (by design for hackathon safety)
- No audio recording or transcription storage
- PIN is global (not per-user or per-caller)
- Conversation history capped at 20 messages
- No multi-language support yet

**Future Enhancements:**

- Per-caller PIN or Auth0 integration
- Send SMS via voice command
- Trigger balance checks
- Multi-language support (Chinese, Spanish, etc.)
- Conversation persistence across calls
- Voicemail transcription and analysis

## Security Considerations

1. **Never commit secrets** - Use `wrangler secret put`
2. **Validate all Twilio requests** - Signature validation on webhook and WebSocket
3. **Fail closed** - If auth token not configured, return 503
4. **Constant-time comparisons** - For PIN and token validation
5. **Redact sensitive data** - Verification codes never logged in full
6. **Caller allowlist** - Restrict access to known phone numbers
7. **PIN for sensitive ops** - OTP and balance queries require PIN
8. **Read-only dashboard API** - No write operations possible

## Troubleshooting

**"Invalid Twilio signature"**

- Verify `TWILIO_AUTH_TOKEN` is set correctly
- Check webhook URL matches exactly (including https:// and no trailing slash)
- Ensure `VOICE_PUBLIC_HOST` is correct

**"Service is not configured"**

- One or more required secrets/vars are missing
- Run `wrangler secret list` to check secrets
- Check `wrangler.toml` for vars

**"Your number is not authorized"**

- Caller's phone number not in `VOICE_ALLOWED_CALLERS`
- Set to `*` for testing (not recommended for production)

**"PIN authentication is not configured"**

- `VOICE_PIN` secret not set
- Run `wrangler secret put VOICE_PIN`

**"Dashboard API error (401)"**

- `VOICE_AGENT_TOKEN` doesn't match dashboard Worker's configuration
- Verify token in both Workers

**"Dashboard API error (503)"**

- Dashboard Worker is down or `VOICE_AGENT_TOKEN` not configured on dashboard
- Check dashboard Worker deployment

## License

MIT (see root LICENSE file)

## Links

- [Twilio Conversation Relay Docs](https://www.twilio.com/docs/voice/twiml/conversationrelay)
- [Twilio Voice AI Hackathon](https://twilio-voice-ai-hackathon.devpost.com/)
- [Main Dashboard](https://sexy.itoken.world)
