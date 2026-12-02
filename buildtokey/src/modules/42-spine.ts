// 42 — The Spine (Clean Flow, Miguel Dec 1 2026). One lot record, one ledger,
// every module reading and writing the same record. This module owns the
// spine's HTTP surface: the INTAKE→LOT chain, the lot record + ledger +
// event log reads, the ledger write path (every dollar names its source
// document; the Anchor freezes), the reference-set lock, and the
// BUILD→VERIFY→MOVE→PAY loop as one transaction (spine/chains.ts).
// The public /land check stays public — the spine is the signed-in build flow.

import { App, BUILDER_ROLES, HttpError, bad, need, requireFields } from '../core/http.ts';
import { loadProject } from '../core/repo.ts';
import { addSettledPrePermit, ensureLotForProject, evaluateStall, eventsFor, getLot, ledgerFor, postLedger, recordLotPurchased, saveLot } from '../spine/store.ts';
import { checkDrawLines, intakeToLot, lockReferenceSetForProject, verifyMovePay } from '../spine/chains.ts';

const INTAKE_ROLES = ['homeowner', 'builder_owner', 'builder_staff'] as const;

const ownLot = (c: any, id: string) => {
  const lot = need(getLot(c.db, id), 'Lot record');
  if (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId && lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Lot record not found');
  return lot;
};

export function mount(app: App) {
  // INTAKE→LOT: the cap from the caller's Welcome Hub intake is written into
  // their lot record; the envelope they checked is attached, capped. A
  // waiting intake returns its waiting state; a cap-less intake stops here.
  app.post('/spine/intake-to-lot', [...INTAKE_ROLES], (c) => intakeToLot(c));

  app.get('/spine/lots/:id', [...BUILDER_ROLES, 'homeowner', 'lender'], (c) => {
    const lot = ownLot(c, c.params[0]);
    return { lot, ledger: ledgerFor(c.db, lot.id), events: eventsFor(c.db, lot.id) };
  });

  // The ledger write path. Generations and buckets are the caller's; the
  // store enforces the source-document rule and the Anchor freeze.
  app.post('/spine/lots/:id/ledger', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['costCode', 'generation', 'bucket', 'amountCents', 'sourceDocument']);
    if (!c.body.costCode?.major || !c.body.costCode?.minor) throw bad('costCode needs major and minor');
    return postLedger(c.db, c.auth.tenantId, {
      lotId: lot.id, costCode: { major: String(c.body.costCode.major), minor: String(c.body.costCode.minor) },
      generation: c.body.generation, bucket: c.body.bucket, amountCents: c.body.amountCents,
      sourceDocument: String(c.body.sourceDocument),
    });
  });

  // BUILD→VERIFY→MOVE→PAY as one transaction (see spine/chains.ts).
  app.post('/projects/:id/spine/verify-move-pay', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['taskKey']);
    return verifyMovePay(c, c.params[0], c.body);
  });

  // The project's spine view: lot record, verified %, ledger, event chain.
  // The stall watch is evaluated on read (15/20/30, ruling 4).
  app.get('/projects/:id/spine', [...BUILDER_ROLES, 'lender'], (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const lot = ensureLotForProject(c.db, p.builderId, p.id);
    evaluateStall(c.db, lot);
    saveLot(c.db, lot);
    return { lot, ledger: ledgerFor(c.db, lot.id), events: eventsFor(c.db, lot.id) };
  });

  // Lot purchase confirmation — the second half of the anchor freeze
  // (ruling 2). With loan approval (module 39 records it), the Lot Anchor
  // Budget freezes. The confirmation names its source document.
  app.post('/projects/:id/spine/lot-purchase', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    requireFields(c.body, ['sourceDocument']);
    const lot = ensureLotForProject(c.db, p.builderId, p.id);
    return { lot: recordLotPurchased(c.db, lot, String(c.body.sourceDocument), c.auth.accountId) };
  });

  // A cost settled upfront before the permit (ruling 3) — recorded with its
  // source document; draw lines matching it are rejected forever after.
  app.post('/spine/lots/:id/settled-pre-permit', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['lineKey', 'amountCents', 'sourceDocument']);
    return { lot: addSettledPrePermit(c.db, lot, { lineKey: String(c.body.lineKey), amountCents: c.body.amountCents, sourceDocument: String(c.body.sourceDocument) }) };
  });

  // The SOV draw check on its own (ruling 3): per-line verdicts for a
  // proposed draw, against the lot's settled record and permit phase.
  app.post('/projects/:id/spine/draw-check', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (!Array.isArray(c.body?.lines) || !c.body.lines.length) throw bad('lines must be a non-empty array');
    const lot = ensureLotForProject(c.db, p.builderId, p.id);
    return { verdicts: checkDrawLines(c.db, lot, c.body.lines) };
  });

  // Reference-set lock (also fired automatically by module 09 at issuance;
  // this route backfills projects permitted before the spine existed).
  app.post('/projects/:id/spine/reference-set/lock', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    const permit = (c.db as any).prepare('SELECT json FROM permit_packages WHERE project_id = ?').get(p.id);
    if (!permit || JSON.parse(permit.json).status !== 'issued') throw new HttpError(409, 'The reference set locks at permit issuance — this project has no issued permit yet');
    return lockReferenceSetForProject(c.db, c.auth.tenantId, p.id, c.auth.accountId);
  });
}
