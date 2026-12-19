// The resettable test workspace — Defect #26, part 1 (Tyler Kruse, Dec 11
// 2026): QA's signed-in walkthrough had NO approved job — Build, Back Office
// and Personal CFO were empty, prices unset, and every end-to-end test (PO →
// delivery → verified % → draw package) was blocked on a job that did not
// exist. This module seeds ONE synthetic, clearly-labeled job on the ONE
// spine lot record (never a second database): intake + CAP, loan approved +
// lot purchased so the Anchor is frozen with the approved amount recorded
// (Miguel's Dec 1 ruling), reference set locked, the structure stage assigned
// to a sub and ACCEPTED in the portal, and the sub's PO on file. QA roles
// (builder, sub, homeowner) then read their normal windows on that record.
//
// Reset is the point of the workspace: it restores the seeded snapshot
// exactly. Two hard guards keep it safe:
//   1. The whole facility is OFF unless BTK_TEST_WORKSPACE=1 — seed and
//      reset refuse with `test_workspace_disabled` (the Gate-1 pattern).
//   2. Reset touches ONLY a lot carrying the synthetic test-workspace mark;
//      any other lot is refused with `not_a_test_workspace`. No real job can
//      ever be reset by this code.
// The lender channel stays OFF (Gate 1): the workspace's lender-shaped
// numbers are the lot's own Anchor/draw facts, readable through the existing
// windows — no lender login is created and no channel is opened. Test-only
// notifications and funding are NOT built here; nothing here sends or pays.

import { createHash } from 'node:crypto';
import { HttpError, now } from '../core/http.ts';
import {
  appendEvent, createAssignment, createLot, getLot, lockReferenceSet, lotsByTenant,
  recordLoanApproved, recordLotPurchased, respondAssignment, saveLot, setLotPin, setSubContract,
} from './store.ts';
import type { LotRecord, TestFunding, TestNotification, TestRental } from './types.ts';

type DB = any;

export const TEST_WORKSPACE_PROJECT_ID = 'test-workspace:synthetic-job-v1';
export const TEST_WORKSPACE_LABEL = 'SYNTHETIC TEST JOB — not a real project, no real money';

// Tyler's worked shapes, reused: an $850K approved loan (the Piece-19 draw
// example) and the design's $18,400 framing slice (§2.6/§2.7).
export const TEST_WORKSPACE_NUMBERS = {
  capCents: 85_000_000,
  approvedLoanCents: 85_000_000,
  contractCents: 1_840_000,
  pin: { lat: 27.9506, lon: -82.4572 }, // Tampa — matches the sim's lot pin area
} as const;

const FIXED_AT = '2026-12-01T00:00:00.000Z';

export const testWorkspaceEnabled = () => String(process.env.BTK_TEST_WORKSPACE ?? '0').trim() === '1';
export function assertTestWorkspaceEnabled() {
  if (!testWorkspaceEnabled()) throw new HttpError(403, 'test_workspace_disabled');
}

export function findTestWorkspaceLot(db: DB, tenantId: string): LotRecord | null {
  return lotsByTenant(db, tenantId).find((l) => l.projectId === TEST_WORKSPACE_PROJECT_ID) ?? null;
}

// A stable fingerprint of the workspace's testable state: every lot field
// except identity, wall-clock stamps and the mark's own bookkeeping. Two
// lots with the same fingerprint are the same job for QA purposes — that is
// what "resettable" means, and the tests/sim assert it literally.
const VOLATILE_KEYS = new Set([
  'id', 'tenantId', 'projectId', 'accountId', 'createdAt',
  'seededAt', 'lastResetAt', 'resetCount', 'snapshot',
  'anchorFrozenAt', 'loanApprovedAt', 'lotPurchasedAt',
  'assignedAt', 'receiptAt', 'setAt', 'lockedAt',
]);
function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !VOLATILE_KEYS.has(k))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, val]) => [k, canonical(val)]),
    );
  }
  return v;
}
export function testWorkspaceFingerprint(lot: LotRecord): string {
  return createHash('sha256').update(JSON.stringify(canonical(lot))).digest('hex');
}

export function seedTestWorkspace(db: DB, o: {
  tenantId: string; homeownerAccountId?: string | null; vendorTenantId: string;
  vendorAccountId?: string | null; vendorName: string; actor: string;
}): { lot: LotRecord; created: boolean; fingerprint: string } {
  assertTestWorkspaceEnabled();
  const existing = findTestWorkspaceLot(db, o.tenantId);
  if (existing) {
    if (!existing.testWorkspace?.synthetic) {
      throw new HttpError(409, 'test_workspace: the workspace marker sits on a lot without the synthetic mark — refusing to touch it');
    }
    return { lot: existing, created: false, fingerprint: testWorkspaceFingerprint(existing) };
  }

  let lot = createLot(db, { tenantId: o.tenantId, projectId: TEST_WORKSPACE_PROJECT_ID, accountId: o.homeownerAccountId ?? null });
  lot.intake = { side: 1, budgetRange: 'test-workspace', fundingType: 'loan', timing: 30, waiting: false };
  lot.cap = {
    amountCents: TEST_WORKSPACE_NUMBERS.capCents, source: 'pre_approval_letter',
    setAt: FIXED_AT, documentRef: 'test-workspace:pre-approval-letter',
  };
  lot.stage = 'build';
  saveLot(db, lot);

  // The Anchor freezes the Miguel way: loan approved (amount recorded at the
  // decision) AND lot purchase confirmed — the real write owners, no shortcut.
  lot = recordLoanApproved(db, lot, 'test-workspace-application', o.actor, TEST_WORKSPACE_NUMBERS.approvedLoanCents);
  lot = recordLotPurchased(db, lot, 'test-workspace:lot-purchase-confirmation', o.actor);
  lot = setLotPin(db, lot, { ...TEST_WORKSPACE_NUMBERS.pin }, o.actor);
  lot = lockReferenceSet(db, lot, {
    permitPackageRef: 'test-workspace:permit-package', plansRef: 'test-workspace:plans-v1',
    renderingsRef: 'test-workspace:renderings-v1', lockedAt: FIXED_AT,
  });

  // The approved job's staffing: assignment created, then ACCEPTED in the
  // portal by the named sub (receipts portal-only), then the PO rides it.
  const asg = createAssignment(db, lot, { taskKey: 'structure', vendorTenantId: o.vendorTenantId, vendorAccountId: o.vendorAccountId ?? null }, o.actor);
  lot = getLot(db, lot.id)!;
  respondAssignment(db, lot, asg.id, { action: 'accept', channel: 'portal' }, o.vendorAccountId ?? o.actor, o.vendorName);
  lot = getLot(db, lot.id)!;
  setSubContract(db, lot, asg.id, {
    poNumber: 'PO-TEST-1001', scope: 'Framing — structure stage (synthetic test job)',
    costCodeName: 'Framing — Labor', amountCents: TEST_WORKSPACE_NUMBERS.contractCents,
  }, o.actor);
  lot = getLot(db, lot.id)!;

  // Defect #26, part 3: the synthetic rental rides the SAME lot record, and
  // the test-only operations start empty — all three are part of the seeded
  // snapshot, so reset restores the rental and clears the test logs exactly.
  lot.testRental = { ...TEST_WORKSPACE_RENTAL };
  lot.testNotifications = [];
  lot.testFunding = [];
  saveLot(db, lot);
  lot = getLot(db, lot.id)!;

  // Snapshot the seeded fields (identity excluded) — reset restores these.
  const { tenantId: _t, projectId: _p, accountId: _a, id: _i, ...fields } = lot as any;
  lot.testWorkspace = {
    synthetic: true, version: 1, label: TEST_WORKSPACE_LABEL,
    seededAt: now(), resetCount: 0, lastResetAt: null,
    snapshot: JSON.parse(JSON.stringify(fields)),
  };
  saveLot(db, lot);
  appendEvent(db, { type: 'test_workspace_seeded', lotId: lot.id, by: o.actor }, o.actor);
  return { lot, created: true, fingerprint: testWorkspaceFingerprint(lot) };
}

export function resetTestWorkspace(db: DB, lotId: string, actor: string): { lot: LotRecord; fingerprint: string } {
  assertTestWorkspaceEnabled();
  const lot = getLot(db, lotId);
  if (!lot) throw new HttpError(404, 'test_workspace: lot not found');
  if (!lot.testWorkspace?.synthetic) throw new HttpError(400, 'not_a_test_workspace');
  const mark = lot.testWorkspace;
  const restored: any = {
    id: lot.id, tenantId: lot.tenantId, projectId: lot.projectId, accountId: lot.accountId, createdAt: lot.createdAt,
    ...JSON.parse(JSON.stringify(mark.snapshot)),
    testWorkspace: { ...mark, resetCount: mark.resetCount + 1, lastResetAt: now(), snapshot: mark.snapshot },
  };
  saveLot(db, restored);
  appendEvent(db, { type: 'test_workspace_reset', lotId: lot.id, resetCount: restored.testWorkspace.resetCount, by: actor }, actor);
  const after = getLot(db, lot.id)!;
  return { lot: after, fingerprint: testWorkspaceFingerprint(after) };
}

// ---------- Defect #26, part 2: the QA role-access package ----------
// Tyler's Dec 11 ask names the seats QA must be able to sign in as: builder,
// ABC X, field supervisor, rentals/management, accounting — plus the
// homeowner and sub seats the fence already defines. The platform role enum
// (core/db.ts) has NO separate rentals or accounting role, so this package
// is honest about the mapping instead of inventing roles: those seats sign
// in as builder_staff on the builder tenant, and their window is the seat's
// named slice of the SAME lot record. The package is data on the synthetic
// lot only — it creates no accounts and no sessions; account creation stays
// with module 08. The LENDER seat is EXCLUDED, by name: Gate 1 (lender
// channel OFF) — no lender login is packaged, created, or implied until
// Miguel opens the channel.
export interface QaAccessSeat {
  readonly seat: string; readonly label: string; readonly role: string; readonly tenantKind: string;
  readonly window: string; readonly canSee: readonly string[]; readonly cannotSee: readonly string[];
}
export const TEST_WORKSPACE_QA_SEATS: readonly QaAccessSeat[] = [
  { seat: 'builder', label: 'Builder / Contractor QA (Tyler)', role: 'builder_owner', tenantKind: 'builder', window: 'full lot record + ledger + events', canSee: ['anchor', 'cap', 'draws', 'verified_pct', 'sub_slices'], cannotSee: [] },
  { seat: 'abc_x', label: 'ABC X QA', role: 'builder_staff', tenantKind: 'builder', window: 'full lot record (builder tenant)', canSee: ['anchor', 'draws', 'verified_pct', 'sub_slices'], cannotSee: ['other_tenants'] },
  { seat: 'field_supervisor', label: 'Field supervisor QA', role: 'builder_staff', tenantKind: 'builder', window: 'lot record + evidence/QC queue', canSee: ['verified_pct', 'evidence', 'schedule'], cannotSee: ['other_tenants'] },
  { seat: 'rentals_management', label: 'Rentals / management QA (Adriana)', role: 'builder_staff', tenantKind: 'builder', window: 'lot record (builder tenant) — no separate rentals role exists in the platform enum; named here so the gap is visible, not hidden', canSee: ['verified_pct', 'closing', 'claims'], cannotSee: ['other_tenants'] },
  { seat: 'accounting', label: 'Accounting / CFO QA', role: 'builder_staff', tenantKind: 'builder', window: 'lot record + ledger (Personal CFO reads the same ledger)', canSee: ['anchor', 'ledger', 'draws', 'verified_pct'], cannotSee: ['other_tenants'] },
  { seat: 'homeowner', label: 'Homeowner QA', role: 'homeowner', tenantKind: 'household', window: 'own lot only — bound to the homeowner account on the lot record', canSee: ['verified_pct_headline', 'own_draws', 'own_selections', 'own_claims'], cannotSee: ['builder_margin', 'other_lots', 'sub_business'] },
  { seat: 'sub', label: 'Sub / trade QA', role: 'sub', tenantKind: 'sub', window: 'own assignments only (My Jobs) — no assignment, no window', canSee: ['own_stage_verified_pct', 'own_po', 'own_payments'], cannotSee: ['anchor', 'cap', 'job_totals', 'other_subs'] },
] as const;

// ---------- Defect #26, part 3: synthetic rental + test-only ops ----------
// The rentals/management QA seat (part 2) had no tenancy to walk, and QA's
// end-to-end checks (PO → delivery → verified % → draw package) had no safe
// way to exercise notifications or funding. This part seeds ONE synthetic
// rental on the synthetic lot and adds test-only operations with hard rules:
//   - Notifications are LOGGED with channel 'test_only' and sent:false. Any
//     real channel (email/sms/push) is refused — receipts stay portal-only
//     (Miguel's Dec 1 ruling) and nothing leaves the platform from here.
//   - Funding is recorded as test-only entries with realMoney:false and a
//     named source document. It NEVER posts to the lot's ledger (ledgerFor
//     is untouched) and never moves real money — the Payments seat stays
//     test-mode only until Miguel picks a processor.
//   - Everything refuses on a lot without the synthetic mark, and reset
//     restores the seeded rental with empty test logs (part 1 snapshot).
export const TEST_WORKSPACE_RENTAL: TestRental = {
  synthetic: true,
  label: 'SYNTHETIC TEST TENANCY — not a real lease, no real tenant, no real rent',
  tenantName: 'Quinn QA Tenant (synthetic)',
  monthlyRentCents: 190_000,
  depositCents: 190_000,
  leaseStart: '2026-12-01',
  leaseMonths: 12,
  status: 'active',
};

function syntheticLot(db: DB, tenantId: string): LotRecord {
  assertTestWorkspaceEnabled();
  const lot = findTestWorkspaceLot(db, tenantId);
  if (!lot) throw new HttpError(404, 'test_workspace_not_seeded');
  if (!lot.testWorkspace?.synthetic) throw new HttpError(400, 'not_a_test_workspace');
  return lot;
}

export function testWorkspaceRentalView(db: DB, tenantId: string) {
  const lot = syntheticLot(db, tenantId);
  if (!lot.testRental) throw new HttpError(404, 'test_rental_not_seeded');
  return {
    lotId: lot.id, label: TEST_WORKSPACE_LABEL, rental: lot.testRental,
    note: 'Synthetic tenancy on the ONE spine lot record — the rentals/management QA seat reads this window; no real lease, tenant or rent exists.',
  };
}

export function recordTestNotification(db: DB, tenantId: string, o: {
  kind?: string; channel?: string; recipientSeat?: string; message?: string;
}, _actor: string): TestNotification {
  const lot = syntheticLot(db, tenantId);
  const channel = String(o.channel ?? 'test_only');
  if (channel !== 'test_only') {
    throw new HttpError(400, `test_notification_real_channel_refused: channel '${channel}' would leave the platform — test notifications are logged test-only, and receipts stay portal-only`);
  }
  const entry: TestNotification = {
    id: `testnotif_${(lot.testNotifications?.length ?? 0) + 1}_${lot.id.slice(-6)}`,
    kind: String(o.kind ?? 'general'), channel: 'test_only',
    recipientSeat: String(o.recipientSeat ?? 'builder'), message: String(o.message ?? ''),
    sent: false, recordedAt: now(),
  };
  lot.testNotifications = [...(lot.testNotifications ?? []), entry];
  saveLot(db, lot);
  return entry;
}

export function recordTestFunding(db: DB, tenantId: string, o: {
  label?: string; amountCents?: number; sourceDocument?: string;
}, _actor: string): TestFunding {
  const lot = syntheticLot(db, tenantId);
  const amountCents = Number(o.amountCents ?? 0);
  if (!Number.isFinite(amountCents) || amountCents <= 0) throw new HttpError(400, 'test_funding: amountCents must be a positive test amount');
  const sourceDocument = String(o.sourceDocument ?? '').trim();
  if (!sourceDocument) throw new HttpError(400, 'test_funding: every dollar names its source document — even a test dollar');
  const entry: TestFunding = {
    id: `testfund_${(lot.testFunding?.length ?? 0) + 1}_${lot.id.slice(-6)}`,
    label: String(o.label ?? 'test funding'), amountCents, sourceDocument,
    realMoney: false, recordedAt: now(),
  };
  lot.testFunding = [...(lot.testFunding ?? []), entry];
  saveLot(db, lot);
  return entry;
}

export function testWorkspaceTestOpsView(db: DB, tenantId: string) {
  const lot = syntheticLot(db, tenantId);
  const funding = lot.testFunding ?? [];
  return {
    lotId: lot.id, label: TEST_WORKSPACE_LABEL, synthetic: true as const,
    rental: lot.testRental ?? null,
    notifications: lot.testNotifications ?? [],
    funding,
    fundingTotalCents: funding.reduce((s, f) => s + f.amountCents, 0),
    realMoneyMovedCents: 0 as const,
    notes: [
      'Notifications are logged test-only (sent:false) — no email, SMS or push ever leaves this facility; receipts stay portal-only.',
      'Funding entries are test-only records (realMoney:false) — they never post to the lot ledger and never move real money.',
      'Reset restores the seeded rental and clears both test logs exactly (part 1 snapshot).',
    ],
  };
}

export function testWorkspaceQaAccess(db: DB, tenantId: string) {
  assertTestWorkspaceEnabled();
  const lot = findTestWorkspaceLot(db, tenantId);
  if (!lot) throw new HttpError(404, 'test_workspace_not_seeded');
  return {
    lotId: lot.id, label: TEST_WORKSPACE_LABEL, synthetic: true as const,
    seats: TEST_WORKSPACE_QA_SEATS,
    lender: { seat: 'lender', status: 'excluded' as const, reason: 'Gate 1: lender channel OFF (channel_disabled) — no lender login is packaged or created until Miguel opens the channel' },
    notes: ['No accounts or sessions are created by this package — accounts stay with module 08.', 'Every seat reads the SAME spine lot record; no seat gets a copy or a second database.', 'Test-only notifications and funding are NOT part of this package (Defect #26, part 3).'],
  };
}
