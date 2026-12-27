import { ORPCError } from '@orpc/server';
import * as v from 'valibot';
import { BalanceMetric } from '../../shared/api/balance-checks.js';
import type {
  LatestVerificationCodeResult,
  SimStatusResult,
  VoiceQueryBody,
  VoiceQueryResponse,
  VoiceRecentMessage,
  VoiceSimSummary,
} from '../../shared/api/voice.js';
import { formatCardNumber } from '../../shared/card-number.js';
import { parseJson } from '../../shared/parse-json.js';
import { getDaemonHealth } from '../db/daemon.js';
import { getModemFleetSummary } from '../db/modems.js';
import {
  countDevicesByStatus,
  findLatestVerificationCode,
  listFleetSims,
  listLatestParsedBalances,
  listRecentMessagesForIccid,
  searchMessages,
  searchSims,
  type FleetSimRow,
  type MessageActivityRow,
  type MessageSearchRow,
  type SimMatchRow,
} from '../db/voice.js';
import type { D1 } from '../lib/d1.js';
import { extractVerificationCode } from '../utils/verification.js';

interface VoiceCall {
  env: { DB: D1<'all' | 'first'> };
}

const FLEET_LIMIT = 500;
const RECENT_MESSAGES_PER_SIM = 3;

function redactVerificationCodes(row: {
  content: string;
  verification_code: string | null;
}): string {
  const codes = new Set<string>();
  if (row.verification_code) codes.add(row.verification_code);
  const detected = extractVerificationCode(row.content);
  if (detected) codes.add(detected);
  let content = row.content;
  for (const code of codes) content = content.replaceAll(code, '[verification code]');
  return content;
}

function toSummary(row: FleetSimRow | SimMatchRow): VoiceSimSummary {
  return {
    label: formatCardNumber(row.sim_index),
    iccid: row.iccid,
    number: row.number,
    carrier: row.carrier,
    country: row.country,
    sim_status: row.sim_status,
    modem_status: row.modem_status,
    signal_quality: row.signal_quality,
    operator: row.operator,
    notes: row.notes,
  };
}

function toRecentMessage(row: MessageActivityRow): VoiceRecentMessage {
  return {
    id: row.id,
    type: row.type,
    timestamp: row.timestamp,
    counterparty: row.type === 'sent' ? row.recipient : row.phone_number,
    content: redactVerificationCodes(row),
  };
}

function toSearchResult(row: MessageSearchRow) {
  return {
    id: row.id,
    phone_iccid: row.phone_iccid,
    phone_number: row.phone_number,
    recipient: row.recipient,
    label: formatCardNumber(row.sim_index),
    content: redactVerificationCodes(row),
    timestamp: row.timestamp,
    type: row.type,
    status: row.status,
  };
}

function notFoundCode(): LatestVerificationCodeResult {
  return {
    found: false,
    code: null,
    phone_iccid: null,
    from_number: null,
    label: null,
    timestamp: null,
  };
}

async function fleetStatus({ env }: VoiceCall) {
  const [sims, statusCounts, modems, daemon] = await Promise.all([
    listFleetSims(env.DB, FLEET_LIMIT),
    countDevicesByStatus(env.DB),
    getModemFleetSummary(env.DB),
    getDaemonHealth(env.DB),
  ]);
  const simCounts = {
    total: 0,
    active: 0,
    offline: 0,
    unassigned: 0,
    no_modem: 0,
    sim_error: 0,
    iccid_mismatch: 0,
    other: 0,
  };
  for (const { sim_status, count } of statusCounts) {
    simCounts.total += count;
    switch (sim_status) {
      case 'active':
        simCounts.active += count;
        break;
      case 'offline':
        simCounts.offline += count;
        break;
      case 'unassigned':
        simCounts.unassigned += count;
        break;
      case 'no_modem':
        simCounts.no_modem += count;
        break;
      case 'sim_error':
        simCounts.sim_error += count;
        break;
      case 'iccid_mismatch':
        simCounts.iccid_mismatch += count;
        break;
      default:
        simCounts.other += count;
    }
  }
  return {
    success: true as const,
    operation: 'fleet_status' as const,
    data: {
      generated_at: new Date().toISOString(),
      last_heartbeat: daemon?.last_heartbeat ?? null,
      sim_counts: simCounts,
      modems,
      sims: sims.rows.map(toSummary),
      truncated: sims.truncated,
    },
  };
}

async function simStatus(
  { env }: VoiceCall,
  body: Extract<VoiceQueryBody, { operation: 'sim_status' }>,
) {
  const limit = body.limit ?? 5;
  const found = await searchSims(env.DB, { query: body.query, limit });
  const matches = await Promise.all(
    found.rows.map(async (row) => ({
      ...toSummary(row),
      service_type: row.service_type,
      sim_role: row.sim_role,
      balance_threshold: row.balance_threshold,
      updated_at: row.updated_at,
      recent_messages: (
        await listRecentMessagesForIccid(env.DB, row.iccid, RECENT_MESSAGES_PER_SIM)
      ).map(toRecentMessage),
    })),
  );
  return {
    success: true as const,
    operation: 'sim_status' as const,
    data: { matches, truncated: found.truncated },
  } satisfies { success: true; operation: 'sim_status'; data: SimStatusResult };
}

async function searchMessageHistory(
  { env }: VoiceCall,
  body: Extract<VoiceQueryBody, { operation: 'search_messages' }>,
) {
  const limit = body.limit ?? 10;
  const sinceHours = body.since_hours ?? 168;
  const rows = await searchMessages(env.DB, {
    query: body.query,
    phoneIccid: body.phone_iccid,
    unread: body.unread ?? false,
    sinceHours,
    limit,
  });
  return {
    success: true as const,
    operation: 'search_messages' as const,
    data: {
      window_since: new Date(Date.now() - sinceHours * 3_600_000).toISOString(),
      messages: rows.slice(0, limit).map(toSearchResult),
      has_more: rows.length > limit,
    },
  };
}

async function latestVerificationCode(
  { env }: VoiceCall,
  body: Extract<VoiceQueryBody, { operation: 'latest_verification_code' }>,
) {
  const sinceHours = body.since_hours ?? 24;
  const { stored, fallback } = await findLatestVerificationCode(env.DB, {
    phoneIccid: body.phone_iccid,
    sinceHours,
  });
  const data: LatestVerificationCodeResult = stored
    ? {
        found: true,
        code: stored.verification_code,
        phone_iccid: stored.phone_iccid,
        from_number: stored.phone_number,
        label: stored.sim_index === null ? null : formatCardNumber(stored.sim_index),
        timestamp: stored.timestamp,
      }
    : (() => {
        for (const row of fallback) {
          const code = extractVerificationCode(row.content);
          if (code !== null) {
            return {
              found: true,
              code,
              phone_iccid: row.phone_iccid,
              from_number: row.phone_number,
              label: row.sim_index === null ? null : formatCardNumber(row.sim_index),
              timestamp: row.timestamp,
            };
          }
        }
        return notFoundCode();
      })();
  return { success: true as const, operation: 'latest_verification_code' as const, data };
}

async function balances(
  { env }: VoiceCall,
  body: Extract<VoiceQueryBody, { operation: 'balances' }>,
) {
  const limit = body.limit ?? 200;
  const found = await listLatestParsedBalances(env.DB, {
    phoneIccid: body.phone_iccid,
    limit,
  });
  const rows = found.rows.map((row) => {
    const parsed = parseJson(row.metrics_json, v.array(BalanceMetric));
    const metrics = parsed.ok ? parsed.value : [];
    const cash = metrics.find((metric) => metric.metric_type === 'cash_balance')?.value ?? null;
    const threshold = row.balance_threshold;
    return {
      sim_iccid: row.sim_iccid,
      label: formatCardNumber(row.sim_index),
      number: row.number,
      carrier: row.carrier ?? row.profile_carrier,
      country: row.country,
      check_id: row.check_id,
      checked_at: row.completed_at ?? row.requested_at,
      metrics,
      cash_balance: cash,
      balance_threshold: threshold,
      low_balance: cash === null || threshold === null ? null : cash < threshold,
    };
  });
  return {
    success: true as const,
    operation: 'balances' as const,
    data: {
      balances: rows,
      low_balance_count: rows.filter((row) => row.low_balance === true).length,
      truncated: found.truncated,
    },
  };
}

export const voiceHandler = {
  async query({ env }: VoiceCall, body: VoiceQueryBody): Promise<VoiceQueryResponse> {
    try {
      switch (body.operation) {
        case 'fleet_status':
          return await fleetStatus({ env });
        case 'sim_status':
          return await simStatus({ env }, body);
        case 'search_messages':
          return await searchMessageHistory({ env }, body);
        case 'latest_verification_code':
          return await latestVerificationCode({ env }, body);
        case 'balances':
          return await balances({ env }, body);
      }
    } catch (error) {
      if (error instanceof ORPCError) throw error;
      console.error('[voice] query failed');
      throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Voice query failed' });
    }
  },
};
