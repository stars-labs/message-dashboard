import { VoiceQueryBody, VoiceQueryResponse } from '../voice.js';
import { route } from './route.js';

/** Read-only queries for the Harbour Voice voice agent. */
export const voice = {
  query: route({ kind: 'voice' }, 'POST', '/api/voice/query')
    .input(VoiceQueryBody)
    .output(VoiceQueryResponse),
};
