import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as v from 'valibot';
import {
  BalancesResult,
  FleetStatusResult,
  LatestVerificationCodeResult,
  SearchMessagesResult,
  SimStatusResult,
  VoiceQueryResponse,
} from '../../shared/api/voice.js';
import type { AppEnv } from '../worker-context.js';
import { createSchema } from '../../test/schema.js';
import { sqliteD1 } from '../../test/sqlite-d1.js';
import { callWorker } from '../../test/worker-harness.js';
import type { D1, D1Batch, D1Statement } from '../lib/d1.js';
import { listFleetSims } from '../db/voice.js';

const TOKEN = 'voice-agent-test-token';

const Problem = v.object({
  type: v.literal('about:blank'),
  title: v.string(),
  status: v.number(),
  detail: v.string(),
  code: v.string(),
});

interface Executed {
  sql: string;
  params: unknown[];
}

async function database() {
  const sqlite = new Database(':memory:');
  await createSchema(sqlite);
  const base = sqliteD1(sqlite);
  const executed: Executed[] = [];
  const wrap = (sql: string, statement: D1Statement, params: unknown[]): D1Statement => ({
    bind: (...values) => wrap(sql, statement.bind(...values), values),
    all: () => {
      executed.push({ sql, params });
      return statement.all();
    },
    first: () => {
      executed.push({ sql, params });
      return statement.first();
    },
    run: () => {
      executed.push({ sql, params });
      return statement.run();
    },
  });
  const db: D1 & D1Batch = {
    prepare: (sql) => wrap(sql, base.prepare(sql), []),
    batch: (statements) => base.batch(statements),
  };
  return { sqlite, db, executed };
}

type TestDb = Awaited<ReturnType<typeof database>>;

function isoHoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString();
}

function auth(token: string | null = TOKEN): Record<string, string> {
  return token === null ? {} : { Authorization: `Bearer ${token}` };
}

function callVoice(
  db: D1 & D1Batch,
  body: unknown,
  { token = TOKEN, bindings = {} }: { token?: string | null; bindings?: Partial<AppEnv> } = {},
) {
  return callWorker('POST', '/api/voice/query', {
    headers: { 'Content-Type': 'application/json', ...auth(token) },
    body: JSON.stringify(body),
    bindings: { DB: db, VOICE_AGENT_TOKEN: TOKEN, ...bindings },
  });
}

async function voiceResult(db: D1 & D1Batch, body: unknown): Promise<VoiceQueryResponse> {
  const { response } = await callVoice(db, body);
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('application/json;charset=utf-8');
  return v.parse(VoiceQueryResponse, await response.json());
}

async function problemResult(response: Response) {
  return {
    contentType: response.headers.get('Content-Type'),
    body: v.parse(Problem, await response.json()),
  };
}

function seedSim(
  { sqlite }: TestDb,
  {
    iccid,
    index,
    number = `+861350000${String(index).padStart(4, '0')}`,
    carrier = 'China Mobile',
    country = 'CN',
    notes = null,
    imei = `imei-${String(index)}`,
    modemStatus,
    detectedIccid,
    lastSeen = '2026-12-25 10:00:00',
    signal = null,
    operator = null,
    threshold = null,
  }: {
    iccid: string;
    index: number;
    number?: string;
    carrier?: string;
    country?: string;
    notes?: string | null;
    imei?: string | null;
    modemStatus?: string | null;
    detectedIccid?: string | null;
    lastSeen?: string | null;
    signal?: number | null;
    operator?: string | null;
    threshold?: number | null;
  },
): void {
  sqlite
    .query(
      `INSERT INTO sims (iccid, sim_index, phone_number, country_code, carrier, imei, notes, balance_threshold)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(iccid, index, number, country, carrier, imei, notes, threshold);
  if (modemStatus !== undefined) {
    sqlite
      .query(
        `INSERT INTO modems (equipment_id, status, detected_iccid, last_seen, signal_percent, detected_operator)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(imei, modemStatus, detectedIccid ?? null, lastSeen, signal, operator);
  }
}

function seedMessage(
  { sqlite }: TestDb,
  {
    id,
    iccid = 'iccid-1',
    phoneNumber = '+8613900000001',
    recipient = null,
    content = 'message content',
    timestamp = isoHoursAgo(1),
    type = 'received',
    status = type === 'sent' ? 'sent' : 'received',
    filterStatus = 'clean',
    purpose = 'user',
    verificationCode = null,
  }: {
    id: string;
    iccid?: string | null;
    phoneNumber?: string | null;
    recipient?: string | null;
    content?: string;
    timestamp?: string;
    type?: string;
    status?: string;
    filterStatus?: string;
    purpose?: string;
    verificationCode?: string | null;
  },
): void {
  sqlite
    .query(
      `INSERT INTO messages (
         id, phone_iccid, phone_number, content, timestamp, type, status,
         recipient, verification_code, filter_status, purpose
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      iccid,
      phoneNumber,
      content,
      timestamp,
      type,
      status,
      recipient,
      verificationCode,
      filterStatus,
      purpose,
    );
}

function insertProfile({ sqlite }: TestDb, id = 'test-profile'): void {
  sqlite
    .query(
      `INSERT INTO sim_balance_profiles
         (id, country_code, carrier, method, command, destination, parser_version, enabled)
       VALUES (?, 'CN', 'China Mobile', 'sms', '10086', '10086', 'test-parser', 1)`,
    )
    .run(id);
}

function seedParsedCheck(
  { sqlite }: TestDb,
  {
    id,
    iccid,
    profile = 'test-profile',
    status = 'parsed',
    completedAt = isoHoursAgo(1),
    metrics = [],
  }: {
    id: string;
    iccid: string;
    profile?: string;
    status?: string;
    completedAt?: string;
    metrics?: { type: string; value: number | null; unit?: string | null }[];
  },
): void {
  sqlite
    .query(
      `INSERT INTO sim_balance_checks
         (id, sim_iccid, profile_id, status, completed_at, requested_at, parser_version)
       VALUES (?, ?, ?, ?, ?, ?, 'test-parser')`,
    )
    .run(id, iccid, profile, status, completedAt, completedAt);
  for (const metric of metrics) {
    sqlite
      .query(
        `INSERT INTO sim_balance_metrics (check_id, metric_type, value, unit, currency)
         VALUES (?, ?, ?, ?, 'CNY')`,
      )
      .run(id, metric.type, metric.value, metric.unit ?? null);
  }
}

describe('voice route authentication', () => {
  test('refuses missing or malformed bearer headers with 401 before reading D1', async () => {
    const db = await database();
    for (const header of [
      undefined,
      'Bearer',
      'Bearer ',
      'Basic dXNlcjpwYXNz',
      'Bearer one two',
      'Token abc',
    ]) {
      const { response } = await callWorker('POST', '/api/voice/query', {
        headers: {
          'Content-Type': 'application/json',
          ...(header === undefined ? {} : { Authorization: header }),
        },
        body: '{}',
        bindings: { DB: db.db, VOICE_AGENT_TOKEN: TOKEN },
      });
      expect([header, response.status, db.executed.length]).toEqual([header, 401, 0]);
      const problem = await problemResult(response);
      expect(problem).toEqual({
        contentType: 'application/problem+json',
        body: {
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Missing or malformed bearer token',
          code: 'UNAUTHORIZED',
        },
      });
    }
  });

  test('refuses a wrong token with 401 and an unconfigured secret with 503', async () => {
    const db = await database();
    const wrong = await callVoice(db.db, { operation: 'fleet_status' }, { token: 'wrong-token' });
    expect(wrong.outbound).toEqual([]);
    expect(await problemResult(wrong.response)).toEqual({
      contentType: 'application/problem+json',
      body: {
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        detail: 'Invalid bearer token',
        code: 'UNAUTHORIZED',
      },
    });

    const { response } = await callWorker('POST', '/api/voice/query', {
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer anything' },
      body: JSON.stringify({ operation: 'fleet_status' }),
      bindings: { DB: db.db, VOICE_AGENT_TOKEN: '' },
    });
    expect(response.status).toBe(503);
    expect(await problemResult(response)).toEqual({
      contentType: 'application/problem+json',
      body: {
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        detail: 'Voice agent token is not configured',
        code: 'SERVICE_UNAVAILABLE',
      },
    });
    expect(db.executed).toEqual([]);
  });

  test('admits a valid token', async () => {
    const db = await database();
    const result = await voiceResult(db.db, { operation: 'fleet_status' });
    expect(result).toMatchObject({ success: true, operation: 'fleet_status' });
    expect(db.executed.length).toBeGreaterThan(0);
  });
});

describe('voice query validation', () => {
  test('rejects malformed operations and out-of-range bounds with 400 before D1', async () => {
    const db = await database();
    const bodies = [
      {},
      { operation: 'write_message' },
      { operation: 'sim_status', query: '' },
      { operation: 'sim_status', query: 'x'.repeat(121) },
      { operation: 'sim_status', query: 'a', limit: 0 },
      { operation: 'sim_status', query: 'a', limit: 21 },
      { operation: 'search_messages', since_hours: 0 },
      { operation: 'search_messages', since_hours: 745 },
      { operation: 'search_messages', limit: 21 },
      { operation: 'search_messages', phone_iccid: '' },
      { operation: 'latest_verification_code', since_hours: 169 },
      { operation: 'balances', limit: 501 },
    ];
    for (const body of bodies) {
      const { response } = await callVoice(db.db, body);
      expect(response.status).toBe(400);
      expect((await problemResult(response)).body.code).toBe('BAD_REQUEST');
    }
    expect(db.executed).toEqual([]);
  });
});

describe('fleet_status', () => {
  test('summarizes devices, modems and the daemon heartbeat', async () => {
    const db = await database();
    seedSim(db, {
      iccid: 'A',
      index: 1,
      modemStatus: 'connected',
      detectedIccid: 'A',
      signal: 80,
      operator: 'CMCC',
      notes: 'primary',
      lastSeen: '2026-12-25 09:00:00',
    });
    seedSim(db, {
      iccid: 'B',
      index: 2,
      modemStatus: 'disconnected',
      detectedIccid: null,
      lastSeen: '2026-12-25 11:00:00',
    });
    seedSim(db, {
      iccid: 'C',
      index: 3,
      modemStatus: 'connected',
      detectedIccid: null,
      lastSeen: '2026-12-25 10:00:00',
    });
    seedSim(db, {
      iccid: 'D',
      index: 4,
      modemStatus: 'connected',
      detectedIccid: 'OTHER',
      lastSeen: '2026-12-25 08:00:00',
    });
    seedSim(db, { iccid: 'E', index: 5, imei: null });
    seedSim(db, { iccid: 'F', index: 6 });
    db.sqlite
      .query(
        `INSERT INTO daemon_health (daemon_id, last_heartbeat, status)
         VALUES ('orange-pi-main', '2026-12-25 12:00:00', 'online')`,
      )
      .run();
    db.sqlite
      .query(
        `INSERT INTO modems (equipment_id, status, last_seen)
         VALUES ('unused-modem', 'error', '2026-12-25 07:00:00')`,
      )
      .run();

    const result = await voiceResult(db.db, { operation: 'fleet_status' });
    expect(result.operation).toBe('fleet_status');
    const data = v.parse(FleetStatusResult, result.data);
    expect(data).toMatchObject({
      last_heartbeat: '2026-12-25 12:00:00',
      sim_counts: {
        total: 6,
        active: 1,
        offline: 1,
        unassigned: 1,
        no_modem: 1,
        sim_error: 1,
        iccid_mismatch: 1,
        other: 0,
      },
      modems: {
        total: 5,
        connected: 3,
        disconnected: 1,
        error: 1,
        last_seen: '2026-12-25 11:00:00',
      },
      truncated: false,
    });
    expect(data.sims).toHaveLength(6);
    expect(data.sims.map(({ label, iccid, sim_status }) => ({ label, iccid, sim_status }))).toEqual(
      [
        { label: 'S01', iccid: 'A', sim_status: 'active' },
        { label: 'S02', iccid: 'B', sim_status: 'offline' },
        { label: 'S03', iccid: 'C', sim_status: 'sim_error' },
        { label: 'S04', iccid: 'D', sim_status: 'iccid_mismatch' },
        { label: 'S05', iccid: 'E', sim_status: 'unassigned' },
        { label: 'S06', iccid: 'F', sim_status: 'no_modem' },
      ],
    );
    expect(data.sims[0]).toMatchObject({
      carrier: 'China Mobile',
      country: 'CN',
      modem_status: 'connected',
      signal_quality: 80,
      operator: 'CMCC',
      notes: 'primary',
    });

    const limited = await listFleetSims(db.db, 2);
    expect([limited.rows.length, limited.truncated]).toEqual([2, true]);
    expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
  });

  test('reports a missing daemon heartbeat as null', async () => {
    const db = await database();
    const result = await voiceResult(db.db, { operation: 'fleet_status' });
    expect(v.parse(FleetStatusResult, result.data).last_heartbeat).toBeNull();
  });
});

describe('sim_status', () => {
  test('partially matches devices and returns redacted recent activity', async () => {
    const db = await database();
    seedSim(db, {
      iccid: '89860000000000000001',
      index: 1,
      number: '+8613500000001',
      carrier: 'China Mobile',
      notes: 'Primary line 100%',
      modemStatus: 'connected',
      detectedIccid: '89860000000000000001',
    });
    seedSim(db, {
      iccid: '89860000000000000002',
      index: 2,
      number: '+8613500000002',
      carrier: 'China Unicom',
      notes: 'backup',
      modemStatus: 'connected',
      detectedIccid: '89860000000000000002',
    });
    seedSim(db, {
      iccid: '89860000000000000003',
      index: 3,
      number: '+8613500000003',
      carrier: 'China Mobile',
      notes: 'spare',
      modemStatus: 'connected',
      detectedIccid: '89860000000000000003',
    });
    seedMessage(db, {
      id: 'recent-otp',
      iccid: '89860000000000000001',
      content: 'Your verification code is 654321',
      verificationCode: '654321',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'recent-received',
      iccid: '89860000000000000001',
      content: 'hello there',
      timestamp: isoHoursAgo(2),
    });
    seedMessage(db, {
      id: 'recent-sent',
      iccid: '89860000000000000001',
      type: 'sent',
      recipient: '+8613900000002',
      content: 'sent reply',
      timestamp: isoHoursAgo(3),
    });
    seedMessage(db, {
      id: 'recent-filtered',
      iccid: '89860000000000000001',
      content: 'filtered message',
      filterStatus: 'filtered',
      timestamp: isoHoursAgo(4),
    });

    const result = await voiceResult(db.db, { operation: 'sim_status', query: 'mobile' });
    expect(result.operation).toBe('sim_status');
    const data = v.parse(SimStatusResult, result.data);
    expect(data.truncated).toBe(false);
    expect(data.matches.map(({ label, iccid }) => ({ label, iccid }))).toEqual([
      { label: 'S01', iccid: '89860000000000000001' },
      { label: 'S03', iccid: '89860000000000000003' },
    ]);
    expect(data.matches[0]).toMatchObject({
      iccid: '89860000000000000001',
      number: '+8613500000001',
      carrier: 'China Mobile',
      sim_status: 'active',
      service_type: 'unknown',
      sim_role: 'standalone',
      balance_threshold: null,
    });
    expect(data.matches[0]?.recent_messages.map((message) => message.id)).toEqual([
      'recent-otp',
      'recent-received',
      'recent-sent',
    ]);
    expect(data.matches[0]?.recent_messages[0]).toMatchObject({
      id: 'recent-otp',
      type: 'received',
      counterparty: '+8613900000001',
      content: 'Your verification code is [verification code]',
    });
    expect(typeof data.matches[0]?.recent_messages[0]?.timestamp).toBe('string');
    expect(data.matches[0]?.recent_messages[2]).toMatchObject({
      type: 'sent',
      counterparty: '+8613900000002',
    });

    const byLabel = await voiceResult(db.db, { operation: 'sim_status', query: 's02' });
    expect(v.parse(SimStatusResult, byLabel.data).matches.map((match) => match.iccid)).toEqual([
      '89860000000000000002',
    ]);
    const byIccid = await voiceResult(db.db, {
      operation: 'sim_status',
      query: '000002',
    });
    expect(v.parse(SimStatusResult, byIccid.data).matches).toHaveLength(1);
    const byNotes = await voiceResult(db.db, { operation: 'sim_status', query: '100%' });
    expect(v.parse(SimStatusResult, byNotes.data).matches.map((match) => match.label)).toEqual([
      'S01',
    ]);
    const literalPercent = await voiceResult(db.db, { operation: 'sim_status', query: '%' });
    expect(
      v.parse(SimStatusResult, literalPercent.data).matches.map((match) => match.label),
    ).toEqual(['S01']);
    const limited = await voiceResult(db.db, {
      operation: 'sim_status',
      query: 'mobile',
      limit: 1,
    });
    expect(
      (() => {
        const parsed = v.parse(SimStatusResult, limited.data);
        return [parsed.matches.length, parsed.truncated];
      })(),
    ).toEqual([1, true]);
    expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
  });
});

describe('search_messages', () => {
  test('searches the bounded visible window and redacts verification codes', async () => {
    const db = await database();
    seedSim(db, { iccid: 'iccid-1', index: 1, number: '+8613500000001' });
    seedSim(db, { iccid: 'iccid-2', index: 2, number: '+8613500000002' });
    seedMessage(db, {
      id: 'm-otp',
      iccid: 'iccid-1',
      content: 'Your verification code is 246810',
      verificationCode: '246810',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'm-hello',
      iccid: 'iccid-1',
      content: 'hello world 100% off',
      timestamp: isoHoursAgo(2),
    });
    seedMessage(db, {
      id: 'm-sent',
      iccid: 'iccid-1',
      type: 'sent',
      recipient: '+8613900000002',
      content: 'reply from user',
      timestamp: isoHoursAgo(3),
    });
    seedMessage(db, {
      id: 'm-old',
      iccid: 'iccid-1',
      content: 'older than a day',
      timestamp: isoHoursAgo(48),
    });
    seedMessage(db, {
      id: 'm-older',
      iccid: 'iccid-1',
      content: 'outside default week',
      timestamp: isoHoursAgo(24 * 8),
    });
    seedMessage(db, {
      id: 'm-filtered',
      iccid: 'iccid-1',
      content: 'spam secret',
      filterStatus: 'filtered',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'm-maintenance',
      iccid: 'iccid-1',
      content: 'balance maintenance',
      purpose: 'balance_maintenance',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'm-other-sim',
      iccid: 'iccid-2',
      phoneNumber: '+8613900000003',
      content: 'other sim hello',
      timestamp: isoHoursAgo(1.5),
    });

    const result = await voiceResult(db.db, { operation: 'search_messages' });
    expect(result.operation).toBe('search_messages');
    const data = v.parse(SearchMessagesResult, result.data);
    expect(data.messages.map((message) => message.id)).toEqual([
      'm-otp',
      'm-other-sim',
      'm-hello',
      'm-sent',
      'm-old',
    ]);
    expect(data.messages[0]).toMatchObject({
      id: 'm-otp',
      phone_iccid: 'iccid-1',
      phone_number: '+8613900000001',
      recipient: null,
      label: 'S01',
      content: 'Your verification code is [verification code]',
      type: 'received',
    });
    expect('verification_code' in (data.messages[0] ?? {})).toBe(false);
    expect(typeof data.window_since).toBe('string');
    expect(data.has_more).toBe(false);

    const byQuery = await voiceResult(db.db, {
      operation: 'search_messages',
      query: 'HELLO',
    });
    expect(
      v.parse(SearchMessagesResult, byQuery.data).messages.map((message) => message.id),
    ).toEqual(['m-other-sim', 'm-hello']);

    const bySender = await voiceResult(db.db, {
      operation: 'search_messages',
      query: '+8613900000003',
    });
    expect(
      v.parse(SearchMessagesResult, bySender.data).messages.map((message) => message.id),
    ).toEqual(['m-other-sim']);

    const bySim = await voiceResult(db.db, {
      operation: 'search_messages',
      phone_iccid: 'iccid-1',
    });
    expect(v.parse(SearchMessagesResult, bySim.data).messages.map((message) => message.id)).toEqual(
      ['m-otp', 'm-hello', 'm-sent', 'm-old'],
    );

    const unreadOnly = await voiceResult(db.db, {
      operation: 'search_messages',
      unread: true,
      phone_iccid: 'iccid-1',
    });
    expect(
      v.parse(SearchMessagesResult, unreadOnly.data).messages.map((message) => message.id),
    ).toEqual(['m-otp', 'm-hello', 'm-old']);

    const recentOnly = await voiceResult(db.db, {
      operation: 'search_messages',
      query: 'older',
      since_hours: 72,
    });
    expect(
      v.parse(SearchMessagesResult, recentOnly.data).messages.map((message) => message.id),
    ).toEqual(['m-old']);
    const tooOld = await voiceResult(db.db, {
      operation: 'search_messages',
      query: 'older',
      since_hours: 24,
    });
    expect(v.parse(SearchMessagesResult, tooOld.data).messages).toEqual([]);

    const literalPercent = await voiceResult(db.db, {
      operation: 'search_messages',
      query: '100%',
    });
    expect(
      v.parse(SearchMessagesResult, literalPercent.data).messages.map((message) => message.id),
    ).toEqual(['m-hello']);
    const literalUnderscore = await voiceResult(db.db, {
      operation: 'search_messages',
      query: '100_',
    });
    expect(v.parse(SearchMessagesResult, literalUnderscore.data).messages).toEqual([]);

    const paged = await voiceResult(db.db, {
      operation: 'search_messages',
      phone_iccid: 'iccid-1',
      limit: 1,
    });
    const pagedData = v.parse(SearchMessagesResult, paged.data);
    expect([pagedData.messages.length, pagedData.has_more]).toEqual([1, true]);
    expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
  });
});

describe('latest_verification_code', () => {
  test('returns the newest stored code with SIM and time filters', async () => {
    const db = await database();
    seedSim(db, { iccid: 'iccid-a', index: 1 });
    seedSim(db, { iccid: 'iccid-b', index: 2 });
    seedSim(db, { iccid: 'iccid-c', index: 3 });
    seedMessage(db, {
      id: 'a-older',
      iccid: 'iccid-a',
      content: 'Your verification code is 111222',
      verificationCode: '111222',
      timestamp: isoHoursAgo(2),
    });
    seedMessage(db, {
      id: 'a-newer',
      iccid: 'iccid-a',
      content: 'Your verification code is 222333',
      verificationCode: '222333',
      timestamp: isoHoursAgo(0.5),
    });
    seedMessage(db, {
      id: 'a-sent',
      iccid: 'iccid-a',
      type: 'sent',
      recipient: '+8613900000009',
      content: 'Your verification code is 888888',
      verificationCode: '888888',
      timestamp: isoHoursAgo(0.1),
    });
    seedMessage(db, {
      id: 'b-code',
      iccid: 'iccid-b',
      content: 'Your verification code is 333444',
      verificationCode: '333444',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'c-old',
      iccid: 'iccid-c',
      content: 'Your verification code is 999999',
      verificationCode: '999999',
      timestamp: isoHoursAgo(48),
    });

    const latest = await voiceResult(db.db, { operation: 'latest_verification_code' });
    expect(latest.operation).toBe('latest_verification_code');
    expect(v.parse(LatestVerificationCodeResult, latest.data)).toMatchObject({
      found: true,
      code: '222333',
      phone_iccid: 'iccid-a',
      from_number: '+8613900000001',
      label: 'S01',
    });

    const bySim = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-b',
    });
    expect(v.parse(LatestVerificationCodeResult, bySim.data)).toMatchObject({
      found: true,
      code: '333444',
      phone_iccid: 'iccid-b',
      label: 'S02',
    });

    const expired = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-c',
    });
    expect(v.parse(LatestVerificationCodeResult, expired.data)).toEqual({
      found: false,
      code: null,
      phone_iccid: null,
      from_number: null,
      label: null,
      timestamp: null,
    });
    const widened = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-c',
      since_hours: 72,
    });
    expect(v.parse(LatestVerificationCodeResult, widened.data)).toMatchObject({
      found: true,
      code: '999999',
      phone_iccid: 'iccid-c',
      label: 'S03',
    });
    expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
  });

  test('falls back to the bounded content detector when the stored column is empty', async () => {
    const db = await database();
    seedSim(db, { iccid: 'iccid-d', index: 4 });
    seedSim(db, { iccid: 'iccid-e', index: 5 });
    seedSim(db, { iccid: 'iccid-f', index: 6 });
    seedMessage(db, {
      id: 'd-otp',
      iccid: 'iccid-d',
      content: 'Your OTP is 777888',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'e-plain',
      iccid: 'iccid-e',
      content: 'no code in this message',
      timestamp: isoHoursAgo(1),
    });
    seedMessage(db, {
      id: 'f-filtered-otp',
      iccid: 'iccid-f',
      content: 'Your verification code is 555666',
      filterStatus: 'filtered',
      timestamp: isoHoursAgo(1),
    });

    const detected = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-d',
    });
    expect(v.parse(LatestVerificationCodeResult, detected.data)).toMatchObject({
      found: true,
      code: '777888',
      phone_iccid: 'iccid-d',
      label: 'S04',
    });
    const plain = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-e',
    });
    expect(v.parse(LatestVerificationCodeResult, plain.data).found).toBe(false);
    const filtered = await voiceResult(db.db, {
      operation: 'latest_verification_code',
      phone_iccid: 'iccid-f',
    });
    expect(v.parse(LatestVerificationCodeResult, filtered.data).found).toBe(false);
    expect(db.executed.some(({ sql }) => sql.includes('LIMIT 200'))).toBe(true);
  });
});

describe('balances', () => {
  test('uses the latest parsed check per SIM and flags low cash balances', async () => {
    const db = await database();
    insertProfile(db);
    seedSim(db, { iccid: 'sim-a', index: 1, threshold: 10 });
    seedSim(db, { iccid: 'sim-b', index: 2, threshold: 5 });
    seedSim(db, { iccid: 'sim-c', index: 3, threshold: null });
    seedSim(db, { iccid: 'sim-d', index: 4, threshold: 20 });
    seedParsedCheck(db, {
      id: 'a-old',
      iccid: 'sim-a',
      completedAt: isoHoursAgo(3),
      metrics: [{ type: 'cash_balance', value: 3 }],
    });
    seedParsedCheck(db, {
      id: 'a-new',
      iccid: 'sim-a',
      completedAt: isoHoursAgo(1),
      metrics: [
        { type: 'cash_balance', value: 12, unit: 'CNY' },
        { type: 'data_remaining', value: 500, unit: 'MB' },
      ],
    });
    seedParsedCheck(db, {
      id: 'a-failed',
      iccid: 'sim-a',
      status: 'failed',
      completedAt: isoHoursAgo(0.5),
      metrics: [{ type: 'cash_balance', value: 1 }],
    });
    seedParsedCheck(db, {
      id: 'b-latest',
      iccid: 'sim-b',
      completedAt: isoHoursAgo(2),
      metrics: [{ type: 'cash_balance', value: 4.5 }],
    });
    seedParsedCheck(db, {
      id: 'c-latest',
      iccid: 'sim-c',
      completedAt: isoHoursAgo(2),
      metrics: [{ type: 'data_remaining', value: 100 }],
    });
    seedParsedCheck(db, {
      id: 'd-latest',
      iccid: 'sim-d',
      completedAt: isoHoursAgo(2),
      metrics: [{ type: 'cash_balance', value: 10 }],
    });

    const result = await voiceResult(db.db, { operation: 'balances' });
    expect(result.operation).toBe('balances');
    const data = v.parse(BalancesResult, result.data);
    expect(data.truncated).toBe(false);
    expect(data.low_balance_count).toBe(2);
    expect(data.balances.map((row) => row.label)).toEqual(['S01', 'S02', 'S03', 'S04']);
    expect(data.balances[0]).toMatchObject({
      sim_iccid: 'sim-a',
      check_id: 'a-new',
      carrier: 'China Mobile',
      country: 'CN',
      cash_balance: 12,
      balance_threshold: 10,
      low_balance: false,
    });
    expect(data.balances[0]?.metrics).toHaveLength(2);
    expect(data.balances[0]?.metrics[1]).toMatchObject({
      metric_type: 'data_remaining',
      value: 500,
      unit: 'MB',
      currency: 'CNY',
    });
    expect(data.balances[1]).toMatchObject({
      sim_iccid: 'sim-b',
      cash_balance: 4.5,
      balance_threshold: 5,
      low_balance: true,
    });
    expect(data.balances[2]).toMatchObject({
      sim_iccid: 'sim-c',
      cash_balance: null,
      balance_threshold: null,
      low_balance: null,
    });
    expect(data.balances[3]).toMatchObject({
      sim_iccid: 'sim-d',
      cash_balance: 10,
      balance_threshold: 20,
      low_balance: true,
    });

    const bySim = await voiceResult(db.db, {
      operation: 'balances',
      phone_iccid: 'sim-b',
    });
    const bySimData = v.parse(BalancesResult, bySim.data);
    expect(bySimData.balances.map((row) => row.check_id)).toEqual(['b-latest']);
    expect(bySimData.low_balance_count).toBe(1);

    const paged = await voiceResult(db.db, {
      operation: 'balances',
      limit: 2,
    });
    const pagedData = v.parse(BalancesResult, paged.data);
    expect([pagedData.balances.length, pagedData.truncated]).toEqual([2, true]);
    expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
  });
});

describe('voice route safety', () => {
  afterEach(() => {
    // Spies are restored inside each test's finally block.
  });

  test('issues only read statements and never logs tokens or verification codes', async () => {
    const db = await database();
    insertProfile(db);
    seedSim(db, { iccid: 'safe-sim', index: 1, threshold: 5 });
    seedMessage(db, {
      id: 'safe-otp',
      iccid: 'safe-sim',
      content: 'Your verification code is 147258',
      verificationCode: '147258',
    });
    seedParsedCheck(db, {
      id: 'safe-check',
      iccid: 'safe-sim',
      metrics: [{ type: 'cash_balance', value: 1 }],
    });

    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((arg) => String(arg)).join(' '));
      }),
    );
    try {
      const bodies = [
        { operation: 'fleet_status' },
        { operation: 'sim_status', query: 'S01' },
        { operation: 'search_messages', query: 'verification' },
        { operation: 'latest_verification_code' },
        { operation: 'balances' },
      ];
      for (const body of bodies) {
        const { response } = await callVoice(db.db, body);
        expect(response.status).toBe(200);
        await response.text();
      }
      expect(db.executed.length).toBeGreaterThan(5);
      expect(db.executed.every(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql))).toBe(true);
      const allParams = db.executed.flatMap(({ params }) => params);
      expect(allParams).not.toContain(TOKEN);
      expect(allParams).not.toContain('147258');
      const output = logs.join('\n');
      expect(output).not.toContain(TOKEN);
      expect(output).not.toContain('147258');
      expect(output).not.toContain('safe-sim');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('logs no credentials or error details when D1 fails', async () => {
    const broken = sqliteD1(new Database(':memory:'));
    const logs: string[] = [];
    const spy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(' '));
    });
    try {
      const { response } = await callVoice(broken, { operation: 'fleet_status' });
      expect(response.status).toBe(500);
      const problem = await problemResult(response);
      expect(problem.body.code).toBe('INTERNAL_SERVER_ERROR');
      const output = logs.join('\n');
      expect(output).toContain('[voice] query failed');
      expect(output).not.toContain(TOKEN);
      expect(output).not.toContain('no such table');
    } finally {
      spy.mockRestore();
    }
  });
});
