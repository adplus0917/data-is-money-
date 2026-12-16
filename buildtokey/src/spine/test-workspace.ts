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
import type { LotRecord } from './types.ts';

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
