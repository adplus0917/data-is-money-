// 42 — The Spine (Clean Flow, Miguel Dec 1 2026). One lot record, one ledger,
// every module reading and writing the same record. This module owns the
// spine's HTTP surface: the INTAKE→LOT chain, the lot record + ledger +
// event log reads, the ledger write path (every dollar names its source
// document; the Anchor freezes), the reference-set lock, and the
// BUILD→VERIFY→MOVE→PAY loop as one transaction (spine/chains.ts).
// The public /land check stays public — the spine is the signed-in build flow.

import { App, BUILDER_ROLES, HttpError, bad, need, requireFields } from '../core/http.ts';
import { loadProject } from '../core/repo.ts';
import { addSettledPrePermit, beginSubEvidenceQc, createAssignment, decideClaim, dispatchClaim, ensureLotForProject, evaluateStall, eventsFor, fileClaim, fileWaiver, getLot, homeownerClaimView, homeownerDrawsView, homeownerHeadlineView, homeownerHomeRecordView, homeownerOwnView, homeownerProgressView, homeownerSelectionsView, homeownerVpoDetail, issueSubVpo, ledgerFor, lotByAccount, lotByAssignment, lotByClaim, lotByEvidence, lotByHomeownerDraw, lotByHomeownerVpo, lotByVpo, lotByWaiver, lotsByVendor, postLedger, proposeHomeownerVpo, recordBuilderProgressClaim, recordCertificateOfOccupancy, recordClosing, recordCompletionEstimate, recordHomeownerSelection, recordLotPurchased, recordSubBilling, recordSubPayment, requestWaiver, respondAssignment, recordHomeownerDraw, respondHomeownerVpo, respondSubVpo, reviewSubEvidence, revokeAssignment, runClaimCoverageCheck, saveLot, setHomeownerDrawState, setHomeownerSelectionStatus, setLotPin, setSubContract, setSubDrawSlice, subJobView, submitSubEvidence, verifyClaim } from '../spine/store.ts';
import { checkDrawLines, intakeToLot, lockReferenceSetForProject, removeIntakeLot, verifyFromSubEvidence, verifyMovePay } from '../spine/chains.ts';
import { findTestWorkspaceLot, recordTestFunding, recordTestNotification, resetTestWorkspace, seedTestWorkspace, testWorkspaceFingerprint, testWorkspaceQaAccess, testWorkspaceRentalView, testWorkspaceTestOpsView } from '../spine/test-workspace.ts';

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

  // The way back out (Defect #42): a wrongly accepted lot comes OFF the
  // record — envelope unwound, intake land side cleared, and the draft
  // project the intake sync opened is removed with it.
  app.post('/spine/intake-lot/remove', [...INTAKE_ROLES], (c) => removeIntakeLot(c));

  // The caller's own lot record, in the small shape the front doors need
  // to show "on your record" state without a second sign-in anywhere.
  app.get('/spine/my-lot', [...INTAKE_ROLES], (c) => {
    const lot = lotByAccount(c.db, c.auth.accountId);
    return { lot: lot ? { id: lot.id, stage: lot.stage, projectId: lot.projectId, hasEnvelope: !!lot.envelope } : null };
  });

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

  // ---------- Test workspace (Defect #26, part 1) ----------
  // One synthetic, resettable QA job per builder tenant, on the spine. The
  // facility is OFF unless BTK_TEST_WORKSPACE=1, and reset can only ever
  // touch the synthetic lot (see spine/test-workspace.ts). Builder-side only.
  app.post('/spine/test-workspace/seed', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['vendorTenantId', 'vendorName']);
    const r = seedTestWorkspace(c.db, {
      tenantId: c.auth.tenantId, homeownerAccountId: c.body.homeownerAccountId ?? null,
      vendorTenantId: String(c.body.vendorTenantId), vendorAccountId: c.body.vendorAccountId ?? null,
      vendorName: String(c.body.vendorName), actor: c.auth.accountId,
    });
    return { lot: r.lot, created: r.created, fingerprint: r.fingerprint };
  });
  app.get('/spine/test-workspace', BUILDER_ROLES, (c) => {
    const lot = findTestWorkspaceLot(c.db, c.auth.tenantId);
    if (!lot) throw new HttpError(404, 'test_workspace_not_seeded');
    return { lot, fingerprint: testWorkspaceFingerprint(lot) };
  });
  // Defect #26, part 2: the QA role-access package for the synthetic job —
  // the named seats, their real platform roles, and their windows on the
  // SAME record. Lender seat excluded by name (Gate 1 stays OFF).
  app.get('/spine/test-workspace/qa-access', BUILDER_ROLES, (c) => testWorkspaceQaAccess(c.db, c.auth.tenantId));
  // Defect #26, part 3: the synthetic rental + test-only operations on the
  // synthetic lot. Notifications are logged test-only (never sent, real
  // channels refused); funding is test-only (never a ledger posting, never
  // real money). Builder-side only, same facility gate.
  app.get('/spine/test-workspace/rental', BUILDER_ROLES, (c) => testWorkspaceRentalView(c.db, c.auth.tenantId));
  app.get('/spine/test-workspace/test-ops', BUILDER_ROLES, (c) => testWorkspaceTestOpsView(c.db, c.auth.tenantId));
  app.post('/spine/test-workspace/test-notifications', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['kind', 'recipientSeat', 'message']);
    return { notification: recordTestNotification(c.db, c.auth.tenantId, {
      kind: String(c.body.kind), channel: c.body.channel === undefined ? undefined : String(c.body.channel),
      recipientSeat: String(c.body.recipientSeat), message: String(c.body.message),
    }, c.auth.accountId) };
  });
  app.post('/spine/test-workspace/test-funding', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['label', 'amountCents', 'sourceDocument']);
    return { funding: recordTestFunding(c.db, c.auth.tenantId, {
      label: String(c.body.label), amountCents: Number(c.body.amountCents), sourceDocument: String(c.body.sourceDocument),
    }, c.auth.accountId) };
  });
  app.post('/spine/test-workspace/reset', BUILDER_ROLES, (c) => {
    const lot = findTestWorkspaceLot(c.db, c.auth.tenantId);
    if (!lot) throw new HttpError(404, 'test_workspace_not_seeded');
    const r = resetTestWorkspace(c.db, lot.id, c.auth.accountId);
    return { lot: r.lot, fingerprint: r.fingerprint };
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

  // ---------- Homeowner selections + homeowner VPOs (other side §3.4) ----------
  // The builder records a selection on the lot record (its price effect is
  // the builder's own recorded number — never a platform price) and moves
  // its status selected → ordered → installed, each write naming the human.
  app.post('/spine/lots/:id/selections', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['name', 'category', 'taskKey', 'priceEffectCents', 'recordedBy']);
    return { selection: recordHomeownerSelection(c.db, lot, { name: String(c.body.name), category: String(c.body.category), taskKey: String(c.body.taskKey), priceEffectCents: c.body.priceEffectCents }, c.auth.accountId, String(c.body.recordedBy)) };
  });
  app.post('/spine/lots/:id/selections/:sid/status', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['status', 'changedBy']);
    return { selection: setHomeownerSelectionStatus(c.db, lot, c.params[1], { status: String(c.body.status) }, c.auth.accountId, String(c.body.changedBy)) };
  });

  // My Selections (§3.4): the homeowner bound to the lot (and builder/admin
  // readers, per the homeowner-window rule) reads every selection with its
  // status and recorded price effect, plus the Selling Budget projection.
  app.get('/spine/lots/:id/selections', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    return homeownerSelectionsView(c.db, lot);
  });

  // A selection change after the Anchor freeze is a Variance: the builder
  // proposes it as a homeowner VPO carrying its price effect and the new
  // Selling Budget total. A stage verified complete locks its selections —
  // the store refuses the proposal naming the lock.
  app.post('/spine/lots/:id/homeowner-vpos', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['selectionId', 'label', 'amountCents']);
    const vpo = proposeHomeownerVpo(c.db, lot, { selectionId: String(c.body.selectionId), label: String(c.body.label), amountCents: c.body.amountCents }, c.auth.accountId);
    return { vpo, detail: homeownerVpoDetail(c.db, getLot(c.db, lot.id)!, vpo) };
  });

  // The homeowner reads a pending VPO BEFORE confirming: its price effect
  // and the new Selling Budget total are on this view (§3.4). Only the
  // homeowner bound to the lot, or a builder/admin reader of that lot.
  const homeownerVpoLot = (c: any) => {
    const lot = lotByHomeownerVpo(c.db, c.params[0]);
    if (!lot) throw new HttpError(404, 'Homeowner VPO not found');
    if (c.auth.isAdmin) return lot;
    if (c.auth.role === 'homeowner' && lot.accountId === c.auth.accountId) return lot;
    if (BUILDER_ROLES.includes(c.auth.role) && lot.tenantId === c.auth.tenantId) return lot;
    throw new HttpError(404, 'Homeowner VPO not found');
  };
  app.get('/spine/homeowner-vpos/:id', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = homeownerVpoLot(c);
    const v = (lot.homeownerVpos ?? []).find((x) => x.id === c.params[0])!;
    return { vpo: v, detail: homeownerVpoDetail(c.db, lot, v) };
  });

  // Homeowner confirmation — a receipt-class action, PORTAL ONLY (ruling
  // 3), mirroring the sub VPO receipt route's discipline. ONLY the
  // homeowner account bound to the lot may confirm: a different homeowner
  // gets 404, a sub gets 404. Accept/decline are final; decline needs a
  // reason. The response returns the price effect + new Selling Budget.
  app.post('/spine/homeowner-vpos/:id/receipt', ['homeowner', 'sub', 'vendor', 'supplier', ...BUILDER_ROLES], (c) => {
    requireFields(c.body, ['action', 'confirmedBy']);
    const lot = lotByHomeownerVpo(c.db, c.params[0]);
    if (!lot || c.auth.role !== 'homeowner' || lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Homeowner VPO not found');
    const vpo = respondHomeownerVpo(c.db, lot, c.params[0], { action: String(c.body.action), channel: c.body.channel, reason: c.body.reason }, c.auth.accountId, String(c.body.confirmedBy));
    return { vpo, detail: homeownerVpoDetail(c.db, getLot(c.db, lot.id)!, vpo) };
  });

  // ---------- Homeowner draw transparency (other side §3.6) ----------
  // The builder records a draw on the lot record; the SOV check runs at
  // record time (ruling 3) and its verdicts freeze onto the draw, so the
  // homeowner sees every rejected line with its reason.
  app.post('/spine/lots/:id/homeowner-draws', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['label', 'lines']);
    if (!Array.isArray(c.body.lines) || !c.body.lines.length) throw bad('lines must be a non-empty array');
    const verdicts = checkDrawLines(c.db, lot, c.body.lines);
    const draw = recordHomeownerDraw(c.db, lot, { label: String(c.body.label), lines: c.body.lines, verdicts, finalHoldback: c.body.finalHoldback === true, overrideReasonCategory: c.body.overrideReasonCategory ?? null }, c.auth.accountId);
    return { draw, view: homeownerDrawsView(c.db, getLot(c.db, lot.id)!) };
  });
  app.post('/spine/homeowner-draws/:id/state', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['state']);
    const lot = lotByHomeownerDraw(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Draw not found');
    return { draw: setHomeownerDrawState(c.db, lot, c.params[0], { state: String(c.body.state) }, c.auth.accountId) };
  });
  // The CO: the final 5% holdback's single release condition (§3.6).
  app.post('/spine/lots/:id/co', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['ref']);
    return { co: recordCertificateOfOccupancy(c.db, lot, { ref: String(c.body.ref) }, c.auth.accountId) };
  });
  // The homeowner's draw window (§3.6): full draws, line detail, money,
  // Anchor + generations, holdback — bound to the lot's homeowner account.
  app.get('/spine/lots/:id/homeowner-draws', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    return homeownerDrawsView(c.db, lot);
  });

  // ---------- After closing: the pivot to own (other side §3.7/§3.8) ----------
  // The builder records the closing (date) on the lot record; the cadence
  // of the preloaded maintenance program mirrors onto the record with it.
  app.post('/spine/lots/:id/closing', BUILDER_ROLES, (c) => {
    const lot = ownLot(c, c.params[0]);
    requireFields(c.body, ['closingDate', 'recordedBy']);
    return { closing: recordClosing(c.db, lot, { closingDate: String(c.body.closingDate) }, c.auth.accountId, String(c.body.recordedBy)) };
  });

  // The homeowner's ownership window (§3.7): mode build → own at closing,
  // the service calendar with due dates from the closing date, the 1-2-10
  // windows + the two walks as dated items, and the claims (split-free).
  app.get('/spine/lots/:id/home-own', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    return homeownerOwnView(lot, c.url.searchParams.get('from') ?? undefined);
  });

  // The Home Record lifetime view (§3.8): the lot record's accumulated
  // history in owner language — a read projection, no new store.
  app.get('/spine/lots/:id/home-record-view', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    return homeownerHomeRecordView(c.db, lot);
  });

  // Claims (§3.7): ONLY the homeowner account bound to the lot files and
  // verifies — a stranger homeowner gets 404, a sub gets no claim window.
  app.post('/spine/lots/:id/claims', ['homeowner'], (c) => {
    requireFields(c.body, ['category', 'description', 'filedBy']);
    const lot = ownLotForHomeownerWindow(c, c.params[0]);
    if (lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Lot record not found');
    return { claim: homeownerClaimView(fileClaim(c.db, lot, { category: String(c.body.category), description: String(c.body.description) }, c.auth.accountId, String(c.body.filedBy))) };
  });
  const builderClaimLot = (c: any) => {
    const lot = lotByClaim(c.db, c.params[0]);
    if (!lot || (!c.auth.isAdmin && lot.tenantId !== c.auth.tenantId)) throw new HttpError(404, 'Claim not found');
    return lot;
  };
  // The coverage check runs FIRST — a decision before it is rejected in
  // the store (coverage_check_required).
  app.post('/spine/claims/:id/coverage-check', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['checkedBy']);
    const cl = runClaimCoverageCheck(c.db, builderClaimLot(c), c.params[0], { asOf: c.body.asOf }, c.auth.accountId, String(c.body.checkedBy));
    return { claim: cl };
  });
  app.post('/spine/claims/:id/decision', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['decision', 'decidedBy']);
    const cl = decideClaim(c.db, builderClaimLot(c), c.params[0], { decision: String(c.body.decision), note: c.body.note ?? null }, c.auth.accountId, String(c.body.decidedBy));
    return { claim: cl };
  });
  // Dispatch records the trade + the price; the 1/3–2/3 split lands on the
  // record here — the homeowner projection never carries it.
  app.post('/spine/claims/:id/dispatch', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['vendorTenantId', 'priceCents', 'dispatchedBy']);
    const cl = dispatchClaim(c.db, builderClaimLot(c), c.params[0], { vendorTenantId: String(c.body.vendorTenantId), priceCents: c.body.priceCents }, c.auth.accountId, String(c.body.dispatchedBy));
    return { claim: cl };
  });
  // Homeowner verification — confirmation-class, portal only (ruling 3),
  // bound homeowner only — is the only act that closes a claim.
  app.post('/spine/claims/:id/verify', ['homeowner', 'sub', 'vendor', 'supplier', ...BUILDER_ROLES], (c) => {
    requireFields(c.body, ['verifiedBy']);
    const lot = lotByClaim(c.db, c.params[0]);
    if (!lot || c.auth.role !== 'homeowner' || lot.accountId !== c.auth.accountId) throw new HttpError(404, 'Claim not found');
    const cl = verifyClaim(c.db, lot, c.params[0], { channel: c.body.channel, note: c.body.note ?? null }, c.auth.accountId, String(c.body.verifiedBy));
    return { claim: homeownerClaimView(cl) };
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
