/**
 * Client for the read-only Harbour Voice dashboard API.
 */

export interface DashboardClientConfig {
  baseUrl: string;
  token: string;
}

export type VoiceQueryOperation =
  | { operation: 'fleet_status' }
  | { operation: 'sim_status'; query: string; limit?: number }
  | { operation: 'search_messages'; query?: string; phone_iccid?: string; unread?: boolean; since_hours?: number; limit?: number }
  | { operation: 'latest_verification_code'; phone_iccid?: string; since_hours?: number }
  | { operation: 'balances'; phone_iccid?: string; limit?: number };

export type VoiceQueryResponse = unknown; // Validated by valibot at runtime

export class DashboardClient {
  constructor(private config: DashboardClientConfig) {}

  async query(body: VoiceQueryOperation): Promise<VoiceQueryResponse> {
    const url = `${this.config.baseUrl}/api/voice/query`;
    
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => 'Unknown error');
      throw new Error(`Dashboard API error (${response.status}): ${text}`);
    }

    return await response.json();
  }

  async getFleetStatus() {
    return await this.query({ operation: 'fleet_status' });
  }

  async getSimStatus(query: string, limit?: number | undefined) {
    const body: VoiceQueryOperation = { operation: 'sim_status', query };
    if (limit !== undefined) {
      (body as { limit?: number }).limit = limit;
    }
    return await this.query(body);
  }

  async searchMessages(params: {
    query?: string | undefined;
    phone_iccid?: string | undefined;
    unread?: boolean | undefined;
    since_hours?: number | undefined;
    limit?: number | undefined;
  }) {
    return await this.query({ operation: 'search_messages', ...params } as VoiceQueryOperation);
  }

  async getLatestVerificationCode(phone_iccid?: string | undefined, since_hours?: number | undefined) {
    const body: VoiceQueryOperation = {
      operation: 'latest_verification_code',
    } as VoiceQueryOperation;
    if (phone_iccid !== undefined) {
      (body as { phone_iccid?: string }).phone_iccid = phone_iccid;
    }
    if (since_hours !== undefined) {
      (body as { since_hours?: number }).since_hours = since_hours;
    }
    return await this.query(body);
  }

  async getBalances(phone_iccid?: string | undefined, limit?: number | undefined) {
    const body: VoiceQueryOperation = { operation: 'balances' } as VoiceQueryOperation;
    if (phone_iccid !== undefined) {
      (body as { phone_iccid?: string }).phone_iccid = phone_iccid;
    }
    if (limit !== undefined) {
      (body as { limit?: number }).limit = limit;
    }
    return await this.query(body);
  }
}
