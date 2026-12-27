import * as v from 'valibot';
import { BalanceMetric } from './balance-checks.js';

/** Bounds are enforced before handler code sees them, so a value is always safe to bind. */
const IccidInput = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64));

const QueryInput = v.pipe(v.string(), v.trim(), v.maxLength(200));

const Hours = (max: number) =>
  v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max)));

const Limit = (max: number) =>
  v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max)));

export const FleetStatusBody = v.object({ operation: v.literal('fleet_status') });

export const SimStatusBody = v.object({
  operation: v.literal('sim_status'),
  query: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  limit: Limit(20),
});

export const SearchMessagesBody = v.object({
  operation: v.literal('search_messages'),
  query: v.optional(QueryInput),
  phone_iccid: v.optional(IccidInput),
  unread: v.optional(v.boolean()),
  since_hours: Hours(744),
  limit: Limit(20),
});

export const LatestVerificationCodeBody = v.object({
  operation: v.literal('latest_verification_code'),
  phone_iccid: v.optional(IccidInput),
  since_hours: Hours(168),
});

export const BalancesBody = v.object({
  operation: v.literal('balances'),
  phone_iccid: v.optional(IccidInput),
  limit: Limit(500),
});

export const VoiceQueryBody = v.variant('operation', [
  FleetStatusBody,
  SimStatusBody,
  SearchMessagesBody,
  LatestVerificationCodeBody,
  BalancesBody,
]);

export type VoiceQueryBody = v.InferOutput<typeof VoiceQueryBody>;

export const VoiceSimSummary = v.object({
  label: v.string(),
  iccid: v.string(),
  number: v.string(),
  carrier: v.nullable(v.string()),
  country: v.nullable(v.string()),
  sim_status: v.string(),
  modem_status: v.nullable(v.string()),
  signal_quality: v.nullable(v.number()),
  operator: v.nullable(v.string()),
  notes: v.nullable(v.string()),
});

export type VoiceSimSummary = v.InferOutput<typeof VoiceSimSummary>;

export const VoiceRecentMessage = v.object({
  id: v.string(),
  type: v.nullable(v.string()),
  timestamp: v.nullable(v.string()),
  counterparty: v.nullable(v.string()),
  content: v.string(),
});

export type VoiceRecentMessage = v.InferOutput<typeof VoiceRecentMessage>;

export const FleetStatusResult = v.object({
  generated_at: v.string(),
  last_heartbeat: v.nullable(v.string()),
  sim_counts: v.object({
    total: v.number(),
    active: v.number(),
    offline: v.number(),
    unassigned: v.number(),
    no_modem: v.number(),
    sim_error: v.number(),
    iccid_mismatch: v.number(),
    other: v.number(),
  }),
  modems: v.object({
    total: v.number(),
    connected: v.number(),
    disconnected: v.number(),
    error: v.number(),
    last_seen: v.nullable(v.string()),
  }),
  sims: v.array(VoiceSimSummary),
  truncated: v.boolean(),
});

export type FleetStatusResult = v.InferOutput<typeof FleetStatusResult>;

export const SimStatusResult = v.object({
  matches: v.array(
    v.object({
      ...VoiceSimSummary.entries,
      service_type: v.string(),
      sim_role: v.string(),
      balance_threshold: v.nullable(v.number()),
      updated_at: v.nullable(v.string()),
      recent_messages: v.array(VoiceRecentMessage),
    }),
  ),
  truncated: v.boolean(),
});

export type SimStatusResult = v.InferOutput<typeof SimStatusResult>;

export const SearchMessagesResult = v.object({
  window_since: v.string(),
  messages: v.array(
    v.object({
      id: v.string(),
      phone_iccid: v.nullable(v.string()),
      phone_number: v.nullable(v.string()),
      recipient: v.nullable(v.string()),
      label: v.string(),
      content: v.string(),
      timestamp: v.nullable(v.string()),
      type: v.nullable(v.string()),
      status: v.nullable(v.string()),
    }),
  ),
  has_more: v.boolean(),
});

export type SearchMessagesResult = v.InferOutput<typeof SearchMessagesResult>;

export const LatestVerificationCodeResult = v.object({
  found: v.boolean(),
  code: v.nullable(v.string()),
  phone_iccid: v.nullable(v.string()),
  from_number: v.nullable(v.string()),
  label: v.nullable(v.string()),
  timestamp: v.nullable(v.string()),
});

export type LatestVerificationCodeResult = v.InferOutput<typeof LatestVerificationCodeResult>;

export const BalancesResult = v.object({
  balances: v.array(
    v.object({
      sim_iccid: v.string(),
      label: v.string(),
      number: v.nullable(v.string()),
      carrier: v.nullable(v.string()),
      country: v.nullable(v.string()),
      check_id: v.string(),
      checked_at: v.nullable(v.string()),
      metrics: v.array(BalanceMetric),
      cash_balance: v.nullable(v.number()),
      balance_threshold: v.nullable(v.number()),
      low_balance: v.nullable(v.boolean()),
    }),
  ),
  low_balance_count: v.number(),
  truncated: v.boolean(),
});

export type BalancesResult = v.InferOutput<typeof BalancesResult>;

export const VoiceQueryResponse = v.variant('operation', [
  v.object({
    success: v.literal(true),
    operation: v.literal('fleet_status'),
    data: FleetStatusResult,
  }),
  v.object({
    success: v.literal(true),
    operation: v.literal('sim_status'),
    data: SimStatusResult,
  }),
  v.object({
    success: v.literal(true),
    operation: v.literal('search_messages'),
    data: SearchMessagesResult,
  }),
  v.object({
    success: v.literal(true),
    operation: v.literal('latest_verification_code'),
    data: LatestVerificationCodeResult,
  }),
  v.object({
    success: v.literal(true),
    operation: v.literal('balances'),
    data: BalancesResult,
  }),
]);

export type VoiceQueryResponse = v.InferOutput<typeof VoiceQueryResponse>;
