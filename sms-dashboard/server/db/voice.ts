import * as v from 'valibot';
import { queryAll, queryFirst, type D1 } from '../lib/d1.js';
import { VISIBLE_FILTER_STATUSES } from '../utils/spam-filter.js';

const VISIBLE_PLACEHOLDERS = VISIBLE_FILTER_STATUSES.map(() => '?').join(', ');

const FleetSimRow = v.object({
  iccid: v.string(),
  sim_index: v.number(),
  number: v.string(),
  carrier: v.nullable(v.string()),
  country: v.nullable(v.string()),
  sim_status: v.string(),
  modem_status: v.nullable(v.string()),
  signal_quality: v.nullable(v.number()),
  operator: v.nullable(v.string()),
  notes: v.nullable(v.string()),
});

export type FleetSimRow = v.InferOutput<typeof FleetSimRow>;

const DeviceStatusCountRow = v.object({
  sim_status: v.string(),
  count: v.number(),
});

export type DeviceStatusCountRow = v.InferOutput<typeof DeviceStatusCountRow>;

const SimMatchRow = v.object({
  iccid: v.string(),
  sim_index: v.number(),
  number: v.string(),
  carrier: v.nullable(v.string()),
  country: v.nullable(v.string()),
  notes: v.nullable(v.string()),
  service_type: v.string(),
  sim_role: v.string(),
  sim_status: v.string(),
  modem_status: v.nullable(v.string()),
  signal_quality: v.nullable(v.number()),
  operator: v.nullable(v.string()),
  balance_threshold: v.nullable(v.number()),
  updated_at: v.nullable(v.string()),
});

export type SimMatchRow = v.InferOutput<typeof SimMatchRow>;

const MessageActivityRow = v.object({
  id: v.string(),
  phone_number: v.nullable(v.string()),
  recipient: v.nullable(v.string()),
  content: v.string(),
  timestamp: v.nullable(v.string()),
  type: v.nullable(v.string()),
  verification_code: v.nullable(v.string()),
});

export type MessageActivityRow = v.InferOutput<typeof MessageActivityRow>;

const MessageSearchRow = v.object({
  id: v.string(),
  phone_iccid: v.nullable(v.string()),
  phone_number: v.nullable(v.string()),
  recipient: v.nullable(v.string()),
  content: v.string(),
  timestamp: v.nullable(v.string()),
  type: v.nullable(v.string()),
  status: v.nullable(v.string()),
  verification_code: v.nullable(v.string()),
  sim_index: v.nullable(v.number()),
});

export type MessageSearchRow = v.InferOutput<typeof MessageSearchRow>;

const StoredCodeRow = v.object({
  phone_iccid: v.nullable(v.string()),
  phone_number: v.nullable(v.string()),
  verification_code: v.string(),
  timestamp: v.nullable(v.string()),
  sim_index: v.nullable(v.number()),
});

export type StoredCodeRow = v.InferOutput<typeof StoredCodeRow>;

const FallbackCodeRow = v.object({
  phone_iccid: v.nullable(v.string()),
  phone_number: v.nullable(v.string()),
  content: v.string(),
  timestamp: v.nullable(v.string()),
  sim_index: v.nullable(v.number()),
});

export type FallbackCodeRow = v.InferOutput<typeof FallbackCodeRow>;

const BalanceRow = v.object({
  check_id: v.string(),
  sim_iccid: v.string(),
  completed_at: v.nullable(v.string()),
  requested_at: v.string(),
  profile_carrier: v.string(),
  sim_index: v.nullable(v.number()),
  number: v.nullable(v.string()),
  carrier: v.nullable(v.string()),
  country: v.nullable(v.string()),
  balance_threshold: v.nullable(v.number()),
  metrics_json: v.string(),
});

export type BalanceRow = v.InferOutput<typeof BalanceRow>;

/** Matches a substring literally; SQLite LIKE treats `%` and `_` as wildcards otherwise. */
function likePattern(value: string): string {
  return `%${value
    .toLowerCase()
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_')}%`;
}

const HOUR_MODIFIER = (hours: number) => `-${String(hours)} hours`;

export async function listFleetSims(
  db: D1<'all'>,
  limit: number,
): Promise<{ rows: FleetSimRow[]; truncated: boolean }> {
  const rows = await queryAll(
    db
      .prepare(
        `
          SELECT
            iccid, sim_index, number, carrier, country, sim_status,
            modem_status, signal_quality, operator, notes
          FROM device_view
          ORDER BY sim_index ASC, iccid ASC
          LIMIT ?
        `,
      )
      .bind(limit + 1),
    FleetSimRow,
  );
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

export function countDevicesByStatus(db: D1<'all'>): Promise<DeviceStatusCountRow[]> {
  return queryAll(
    db.prepare(
      `
        SELECT sim_status, COUNT(*) AS count
        FROM device_view
        GROUP BY sim_status
      `,
    ),
    DeviceStatusCountRow,
  );
}

export async function searchSims(
  db: D1<'all'>,
  { query, limit }: { query: string; limit: number },
): Promise<{ rows: SimMatchRow[]; truncated: boolean }> {
  const pattern = likePattern(query);
  const rows = await queryAll(
    db
      .prepare(
        `
          SELECT
            iccid, sim_index, number, carrier, country, notes,
            service_type, sim_role, sim_status, modem_status,
            signal_quality, operator, balance_threshold, updated_at
          FROM device_view
          WHERE lower(iccid) LIKE ? ESCAPE '\\'
             OR lower(number) LIKE ? ESCAPE '\\'
             OR lower(coalesce(carrier, '')) LIKE ? ESCAPE '\\'
             OR lower(coalesce(notes, '')) LIKE ? ESCAPE '\\'
             OR lower('S' || printf('%02d', sim_index)) LIKE ? ESCAPE '\\'
          ORDER BY sim_index ASC, iccid ASC
          LIMIT ?
        `,
      )
      .bind(pattern, pattern, pattern, pattern, pattern, limit + 1),
    SimMatchRow,
  );
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

export function listRecentMessagesForIccid(
  db: D1<'all'>,
  iccid: string,
  limit: number,
): Promise<MessageActivityRow[]> {
  return queryAll(
    db
      .prepare(
        `
          SELECT
            m.id, m.phone_number, m.recipient, m.content, m.timestamp,
            m.type, m.verification_code
          FROM messages m
          WHERE m.phone_iccid = ?
            AND m.purpose = 'user'
            AND m.filter_status IN (${VISIBLE_PLACEHOLDERS})
          ORDER BY m.timestamp DESC, m.id DESC
          LIMIT ?
        `,
      )
      .bind(iccid, ...VISIBLE_FILTER_STATUSES, limit),
    MessageActivityRow,
  );
}

export function searchMessages(
  db: D1<'all'>,
  {
    query,
    phoneIccid,
    unread,
    sinceHours,
    limit,
  }: {
    query: string | undefined;
    phoneIccid: string | undefined;
    unread: boolean;
    sinceHours: number;
    limit: number;
  },
): Promise<MessageSearchRow[]> {
  const conditions = [
    `m.purpose = 'user'`,
    `m.filter_status IN (${VISIBLE_PLACEHOLDERS})`,
    `m.timestamp >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`,
  ];
  const params: unknown[] = [...VISIBLE_FILTER_STATUSES, HOUR_MODIFIER(sinceHours)];
  if (phoneIccid !== undefined) {
    conditions.push('m.phone_iccid = ?');
    params.push(phoneIccid);
  }
  if (unread) {
    conditions.push(`m.type = 'received'`);
  }
  const trimmed = query?.trim();
  if (trimmed) {
    const pattern = likePattern(trimmed);
    conditions.push(`(
      lower(m.content) LIKE ? ESCAPE '\\'
      OR lower(coalesce(m.phone_number, '')) LIKE ? ESCAPE '\\'
      OR lower(coalesce(m.recipient, '')) LIKE ? ESCAPE '\\'
      OR lower(coalesce(m.phone_iccid, '')) LIKE ? ESCAPE '\\'
      OR lower('S' || printf('%02d', COALESCE(dv.sim_index, -1))) LIKE ? ESCAPE '\\'
    )`);
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  params.push(limit + 1);

  return queryAll(
    db
      .prepare(
        `
          SELECT
            m.id, m.phone_iccid, m.phone_number, m.recipient, m.content,
            m.timestamp, m.type, m.status, m.verification_code,
            dv.sim_index
          FROM messages m
          LEFT JOIN device_view dv ON dv.iccid = m.phone_iccid
          WHERE ${conditions.join(' AND ')}
          ORDER BY m.timestamp DESC, m.id DESC
          LIMIT ?
        `,
      )
      .bind(...params),
    MessageSearchRow,
  );
}

/**
 * The indexed path reads stored `verification_code` values; the bounded fallback scans
 * recent received messages with the same detector that fills that column, so older
 * rows inserted before the column was populated still answer.
 */
export async function findLatestVerificationCode(
  db: D1<'all' | 'first'>,
  { phoneIccid, sinceHours }: { phoneIccid: string | undefined; sinceHours: number },
): Promise<{ stored: StoredCodeRow | null; fallback: FallbackCodeRow[] }> {
  const filter = phoneIccid === undefined ? '' : 'AND m.phone_iccid = ?';
  const filterParams = phoneIccid === undefined ? [] : [phoneIccid];
  const modifier = HOUR_MODIFIER(sinceHours);

  const stored = await queryFirst(
    db
      .prepare(
        `
          SELECT
            m.phone_iccid, m.phone_number, m.verification_code, m.timestamp,
            dv.sim_index
          FROM messages m
          LEFT JOIN device_view dv ON dv.iccid = m.phone_iccid
          WHERE m.type = 'received'
            AND m.purpose = 'user'
            AND m.timestamp >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
            AND m.verification_code IS NOT NULL
            AND m.verification_code <> ''
            ${filter}
          ORDER BY m.timestamp DESC, m.id DESC
          LIMIT 1
        `,
      )
      .bind(modifier, ...filterParams),
    StoredCodeRow,
  );
  if (stored !== null) return { stored, fallback: [] };

  const fallback = await queryAll(
    db
      .prepare(
        `
          SELECT
            m.phone_iccid, m.phone_number, m.content, m.timestamp,
            dv.sim_index
          FROM messages m
          LEFT JOIN device_view dv ON dv.iccid = m.phone_iccid
          WHERE m.type = 'received'
            AND m.purpose = 'user'
            AND m.filter_status IN (${VISIBLE_PLACEHOLDERS})
            AND m.timestamp >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
            ${filter}
          ORDER BY m.timestamp DESC, m.id DESC
          LIMIT 200
        `,
      )
      .bind(...VISIBLE_FILTER_STATUSES, modifier, ...filterParams),
    FallbackCodeRow,
  );
  return { stored: null, fallback };
}

export async function listLatestParsedBalances(
  db: D1<'all'>,
  { phoneIccid, limit }: { phoneIccid: string | undefined; limit: number },
): Promise<{ rows: BalanceRow[]; truncated: boolean }> {
  const filter = phoneIccid === undefined ? '' : 'AND c.sim_iccid = ?';
  const filterParams = phoneIccid === undefined ? [] : [phoneIccid];
  const rows = await queryAll(
    db
      .prepare(
        `
          WITH ranked AS (
            SELECT
              c.id, c.sim_iccid, c.profile_id, c.completed_at, c.requested_at,
              ROW_NUMBER() OVER (
                PARTITION BY c.sim_iccid
                ORDER BY c.completed_at DESC, c.requested_at DESC, c.id DESC
              ) AS rn
            FROM sim_balance_checks c
            WHERE c.status = 'parsed'
              ${filter}
          )
          SELECT
            r.id AS check_id,
            r.sim_iccid,
            r.completed_at,
            r.requested_at,
            p.carrier AS profile_carrier,
            dv.sim_index,
            dv.number,
            dv.carrier,
            dv.country,
            dv.balance_threshold,
            COALESCE((
              SELECT json_group_array(json_object(
                'metric_type', bm.metric_type,
                'value', bm.value,
                'unit', bm.unit,
                'currency', bm.currency,
                'expires_at', bm.expires_at
              ))
              FROM sim_balance_metrics bm
              WHERE bm.check_id = r.id
            ), '[]') AS metrics_json
          FROM ranked r
          JOIN sim_balance_profiles p ON p.id = r.profile_id
          LEFT JOIN device_view dv ON dv.iccid = r.sim_iccid
          WHERE r.rn = 1
          ORDER BY COALESCE(dv.sim_index, 999999) ASC, r.sim_iccid ASC
          LIMIT ?
        `,
      )
      .bind(...filterParams, limit + 1),
    BalanceRow,
  );
  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}
