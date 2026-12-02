// 42 — The Spine (Clean Flow, Miguel Dec 1 2026). One lot record, one ledger,
// every module reading and writing the same record. This module owns the
// spine's HTTP surface: the INTAKE→LOT chain, the lot record + ledger +
// event log reads, the ledger write path (every dollar names its source
// document; the Anchor freezes), the reference-set lock, and the
// BUILD→VERIFY→MOVE→PAY loop as one transaction (spine/chains.ts).
// The public /land check stays public — the spine is the signed-in build flow.

import { App, BUILDER_ROLES, HttpError, bad, need, requireFields } from '../core/http.ts';
import { loadProject } from '../core/repo.ts';
import { addSettledPrePermit, beginSubEvidenceQc, createAssignment, ensureLotForProject, evaluateStall, eventsFor, fileWaiver, getLot, homeownerHeadlineView, homeownerProgressView, issueSubVpo, ledgerFor, lotByAssignment, lotByEvidence, lotByVpo, lotByWaiver, lotsByVendor, postLedger, recordBuilderProgressClaim, recordCompletionEstimate, recordLotPurchased, recordSubBilling, recordSubPayment, requestWaiver, respondAssignment, respondSubVpo, reviewSubEvidence, revokeAssignment, saveLot, setLotPin, setSubContract, setSubDrawSlice, subJobView, submitSubEvidence } from '../spine/store.ts';
import { checkDrawLines, intakeToLot, lockReferenceSetForProject, verifyFromSubEvidence, verifyMovePay } from '../spine/chains.ts';

const INTAKE_ROLES = ['homeowner', 'builder_owner', 'builder_staff'] as const;

const ownLot = (c: any, id: string) => {
  const lot = need(getLot(c.db, id), 'Lot record');
  if (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId && lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Lot record not found');
  return lot;
};

// Homeowner windows (§1.3/§4): a homeowner's connection is born in intake and
// binds to THEIR account — sharing the builder's tenant is not a window into
// a lot. Builders/admin keep the tenant rule above.
const ownLotForHomeownerWindow = (c: any, id: string) => {
  const lot = ownLot(c, id);
  if (!c.auth.isAdmin && c.auth.role === 'homeowner' && lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Lot record not found');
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
  // The stall watch is evaluated on read (15/30/45, ruling 4).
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

  // ---------- The other side of the fence: sub assignments (design §1.2/§2) ----------
  // The builder assigns a stage to a vendor ON the project's lot record.
  // No assignment = no window into the lot, at all.
  app.post('/projects/:id/spine/assignments', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    requireFields(c.body, ['taskKey', 'vendorTenantId']);
    const lot = ensureLotForProject(c.db, p.builderId, p.id);
    return { assignment: createAssignment(c.db, lot, { taskKey: String(c.body.taskKey), vendorTenantId: String(c.body.vendorTenantId), vendorAccountId: c.body.vendorAccountId ?? null }, c.auth.accountId) };
  });

  // The sub's portal inbox action: acknowledge / accept / decline / counter —
  // portal only (ruling 3), and the receipt names the human confirming it.
  app.post('/spine/assignments/:id/receipt', ['sub', 'vendor', 'supplier'], (c) => {
    requireFields(c.body, ['action', 'confirmedBy']);
    const lots = lotsByVendor(c.db, c.auth.tenantId);
    const lot = lots.find((l) => (l.assignments ?? []).some((a) => a.id === c.params[0]));
    if (!lot) throw new HttpError(404, 'Assignment not found');
    return { assignment: respondAssignment(c.db, lot, c.params[0], { action: String(c.body.action), channel: c.body.channel, reason: c.body.reason }, c.auth.accountId, String(c.body.confirmedBy)) };
  });

  // Builder revokes an assignment: the sub's write access to the lot closes
  // immediately; their read access to their own history remains (my-jobs).
  app.post('/spine/assignments/:id/revoke', BUILDER_ROLES, (c) => {
    const lot = lotByAssignment(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Assignment not found');
    return { assignment: revokeAssignment(c.db, lot, c.params[0], c.auth.accountId) };
  });

  // My Jobs — the sub's home (§2.1): their assignments across lots, own-slice
  // projection only. No assignment on a lot = that lot does not exist here.
  app.get('/spine/my-jobs', ['sub', 'vendor', 'supplier'], (c) => {
    return { jobs: lotsByVendor(c.db, c.auth.tenantId).flatMap((l) => subJobView(l, c.auth.tenantId)) };
  });

  // The lot's GPS pin (Smart Land, module 01, writes it through the builder
  // side): sub evidence is checked against this pin and no other (§2.4).
  app.post('/projects/:id/spine/lot-pin', BUILDER_ROLES, (c) => {
    const p = loadProject(c.db, c.auth, c.params[0]);
    requireFields(c.body, ['lat', 'lon']);
    const lot = ensureLotForProject(c.db, p.builderId, p.id);
    return { lot: setLotPin(c.db, lot, { lat: Number(c.body.lat), lon: Number(c.body.lon) }, c.auth.accountId) };
  });

  // Sub evidence upload (§2.4): the assigned sub submits GPS-carrying
  // evidence against their ACCEPTED assignment. The pin check runs on the
  // spine at submission; the submission lands on the same lot record the
  // builder reads. It never writes a verified % — only 23 verifies.
  app.post('/spine/assignments/:id/evidence', ['sub', 'vendor', 'supplier'], (c) => {
    requireFields(c.body, ['ref', 'submittedBy']);
    const lots = lotsByVendor(c.db, c.auth.tenantId);
    const lot = lots.find((l) => (l.assignments ?? []).some((a) => a.id === c.params[0]));
    if (!lot) throw new HttpError(404, 'Assignment not found');
    return { evidence: submitSubEvidence(c.db, lot, c.params[0], { kind: c.body.kind, ref: String(c.body.ref), gps: c.body.gps ?? null }, c.auth.accountId, String(c.body.submittedBy)) };
  });

  // ---------- Lien waivers (other side §2.5) ----------
  // The builder requests a per-payment waiver on an accepted assignment,
  // naming the draw it unlocks. The request lands in the sub's My Jobs
  // strip with its blocked consequence in plain words.
  app.post('/spine/assignments/:id/waivers', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['paymentLabel', 'paymentCents']);
    const lot = lotByAssignment(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Assignment not found');
    return { waiver: requestWaiver(c.db, lot, c.params[0], { paymentLabel: String(c.body.paymentLabel), paymentCents: c.body.paymentCents, period: c.body.period ?? null, drawLabel: c.body.drawLabel ?? null }, c.auth.accountId) };
  });

  // The assigned sub files the waiver (its signed source-document ref).
  // Only the vendor tenant on the request can file it — another sub gets 404.
  app.post('/spine/waivers/:id/file', ['sub', 'vendor', 'supplier'], (c) => {
    requireFields(c.body, ['ref', 'filedBy']);
    const lot = lotByWaiver(c.db, c.params[0]);
    if (!lot) throw new HttpError(404, 'Waiver request not found');
    const w = (lot.waivers ?? []).find((x) => x.id === c.params[0]);
    if (!w || w.vendorTenantId !== c.auth.tenantId) throw new HttpError(404, 'Waiver request not found');
    return { waiver: fileWaiver(c.db, lot, c.params[0], { ref: String(c.body.ref) }, c.auth.accountId, String(c.body.filedBy)) };
  });

  // ---------- Payment view against verified % (other side §2.6/§2.7) ----------
  // The builder sets the sub's own PO on an accepted assignment; VPOs ride
  // it and count only once the sub accepts in the portal; billing claims are
  // capped at the verified %; payments name a source document and can never
  // pass the billable cap; the draw slice is the sub's own amount + state.
  const builderAssignmentLot = (c: any) => {
    const lot = lotByAssignment(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Assignment not found');
    return lot;
  };
  app.post('/spine/assignments/:id/contract', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['poNumber', 'scope', 'amountCents']);
    return { contract: setSubContract(c.db, builderAssignmentLot(c), c.params[0], { poNumber: String(c.body.poNumber), scope: String(c.body.scope), costCodeName: c.body.costCodeName ?? null, amountCents: c.body.amountCents }, c.auth.accountId) };
  });
  app.post('/spine/assignments/:id/vpos', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['label', 'amountCents']);
    return { vpo: issueSubVpo(c.db, builderAssignmentLot(c), c.params[0], { label: String(c.body.label), amountCents: c.body.amountCents }, c.auth.accountId) };
  });
  app.post('/spine/vpos/:id/receipt', ['sub', 'vendor', 'supplier'], (c) => {
    requireFields(c.body, ['action', 'confirmedBy']);
    const lot = lotByVpo(c.db, c.params[0]);
    const v = lot?.vpos?.find((x) => x.id === c.params[0]);
    if (!lot || !v || v.vendorTenantId !== c.auth.tenantId) throw new HttpError(404, 'VPO not found');
    return { vpo: respondSubVpo(c.db, lot, c.params[0], { action: String(c.body.action), channel: c.body.channel }, c.auth.accountId, String(c.body.confirmedBy)) };
  });
  app.post('/spine/assignments/:id/billing', [...BUILDER_ROLES, 'sub', 'vendor', 'supplier'], (c) => {
    requireFields(c.body, ['claimedPct', 'claimedBy']);
    let lot: any;
    if (BUILDER_ROLES.includes(c.auth.role as any) || c.auth.isAdmin) lot = builderAssignmentLot(c);
    else {
      lot = lotsByVendor(c.db, c.auth.tenantId).find((l) => (l.assignments ?? []).some((a) => a.id === c.params[0]));
      if (!lot) throw new HttpError(404, 'Assignment not found');
    }
    return { claim: recordSubBilling(c.db, lot, c.params[0], { claimedPct: c.body.claimedPct, lineKey: c.body.lineKey ?? null }, c.auth.accountId, String(c.body.claimedBy)) };
  });
  app.post('/spine/assignments/:id/payments', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['amountCents', 'sourceDocument']);
    return { payment: recordSubPayment(c.db, builderAssignmentLot(c), c.params[0], { amountCents: c.body.amountCents, sourceDocument: String(c.body.sourceDocument), drawLabel: c.body.drawLabel ?? null }, c.auth.accountId) };
  });
  app.post('/spine/assignments/:id/draw-slice', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['drawLabel', 'amountCents', 'state']);
    return { slice: setSubDrawSlice(c.db, builderAssignmentLot(c), c.params[0], { drawLabel: String(c.body.drawLabel), amountCents: c.body.amountCents, state: String(c.body.state) }, c.auth.accountId) };
  });

  // ---------- The verification bridge (other side §2.4: 31→13→23) ----------
  // QC start + the reference-set match on a pinned sub submission. Builder
  // side only, second person only (enforced in the store). QC writes no %.
  const bridgeLot = (c: any) => {
    const lot = lotByEvidence(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Evidence not found');
    return lot;
  };
  app.post('/spine/evidence/:id/qc-start', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['reviewedBy']);
    return { evidence: beginSubEvidenceQc(c.db, bridgeLot(c), c.params[0], c.auth.accountId, String(c.body.reviewedBy)) };
  });
  app.post('/spine/evidence/:id/qc-review', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['verdict', 'reviewedBy']);
    return { evidence: reviewSubEvidence(c.db, bridgeLot(c), c.params[0], { verdict: String(c.body.verdict), note: c.body.note }, c.auth.accountId, String(c.body.reviewedBy)) };
  });

  // 23 verifies from matched sub evidence: the verified % lands on the ONE
  // lot record — the sub's My Jobs and the homeowner headline read it there.
  app.post('/spine/lots/:id/verify-from-sub-evidence', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['taskKey']);
    return verifyFromSubEvidence(c, c.params[0], { taskKey: String(c.body.taskKey) });
  });

  // The homeowner headline (§3.1/§3.3): verified % only, per stage + flags.
  app.get('/spine/lots/:id/home-headline', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    evaluateStall(c.db, lot); saveLot(c.db, lot);
    return homeownerHeadlineView(lot);
  });

  // Builder-reported % for a stage (§3.3): the builder's own claim, recorded
  // by name. It writes NO verified % — the homeowner window shows it second,
  // labeled, and verification remains what releases payment.
  app.post('/spine/lots/:id/progress-claims', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['taskKey', 'claimedPct', 'claimedBy']);
    return { claim: recordBuilderProgressClaim(c.db, lot, { taskKey: String(c.body.taskKey), claimedPct: c.body.claimedPct }, c.auth.accountId, String(c.body.claimedBy)) };
  });

  // The completion estimate (§3.2): first set records the starting date;
  // every change names its reason in plain words on the chain — no silent
  // date changes reach the homeowner's timeline.
  app.post('/spine/lots/:id/completion-estimate', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['date']);
    return { estimate: recordCompletionEstimate(c.db, lot, { date: String(c.body.date), reason: c.body.reason ?? null }, c.auth.accountId) };
  });

  // The homeowner progress window (§3.1/§3.2/§3.3): then vs now per stage
  // (locked reference vs latest reviewed evidence), verified % as the only
  // headline with the claimed % labeled second, and the timeline with its
  // plain-words change log. Same lot record the builder and sub windows read.
  app.get('/spine/lots/:id/home-progress', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    evaluateStall(c.db, lot); saveLot(c.db, lot);
    return homeownerProgressView(lot, eventsFor(c.db, lot.id));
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
