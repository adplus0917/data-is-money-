// The register — rules R1–R7 from the master package.
// R1 every pick priced at the click     R2 running total vs budget, remaining shown
// R3 +$X / −$X shown before it lands    R4 nothing added the buyer didn't pick
// R5 over budget = tradeoffs offered    R6 one price source; null = pending, blocks approval
// R7 approval freezes the register; it is the first Home Record entry

import { createHash } from 'node:crypto';
import type { LibraryItem, Money, Parcel, Plan, Project, Register, RegisterLine, Tradeoff } from './types.ts';

export interface Catalog {
  parcels: Map<string, Parcel>;
  plans: Map<string, Plan>;
  library: Map<string, LibraryItem>;
}

// Categories the buyer MUST pick before signing, given the house.
// Not auto-added (R4): the buyer is asked, and approval waits until they answer.
export function requiredCategories(plan: Plan | undefined): string[] {
  const req: string[] = [];
  if (plan && plan.stories > 1) req.push('stairs');
  return req;
}

export function computeRegister(projectId: string, lines: RegisterLine[], budgetCents: Money, frozen = false): Register {
  const pending = lines.filter((l) => l.priceCents === null);
  const preliminary = lines.filter((l) => l.preliminary);
  const totalCents = lines.reduce((s, l) => s + (l.priceCents ?? 0), 0);
  return {
    projectId,
    lines,
    totalCents,
    finalTotalCents: pending.length || preliminary.length ? null : totalCents,
    preliminaryTotalCents: preliminary.length ? totalCents : null,
    pendingCount: pending.length,
    pendingLabels: pending.map((l) => l.label),
    preliminaryLabels: preliminary.map((l) => l.label),
    budgetCents,
    remainingCents: budgetCents - totalCents,
    overBudget: totalCents > budgetCents,
    frozen,
  };
}

export function buildLines(project: Project, cat: Catalog): RegisterLine[] {
  const lines: RegisterLine[] = [];
  const parcel = project.parcelId ? cat.parcels.get(project.parcelId) : undefined;
  const plan = project.planId ? cat.plans.get(project.planId) : undefined;

  if (parcel) {
    lines.push({ kind: 'land', label: `Land — ${parcel.address}`, priceCents: parcel.listPriceCents });
    if (parcel.isTeardown) {
      lines.push({ kind: 'demolition', label: 'Demolition of existing house', priceCents: parcel.demolitionPriceCents });
    }
  }
  if (plan) {
    lines.push({
      kind: 'base_build',
      label: `Base build — ${plan.name}${project.elevation ? ` (${project.elevation} exterior)` : ''}`,
      priceCents: plan.baseBuildPriceCents,
      ...(plan.priceState === 'suggested' ? { preliminary: true, note: 'Suggested price — the builder must confirm it' } : {}),
    });
    // R4: code / parcel-required items live INSIDE base build, shown as included, $0 line.
    if (parcel) {
      if (/^(A|AE|AH|AO|V|VE)/.test(parcel.floodZone) && parcel.baseFloodElevationFt !== null) {
        lines.push({ kind: 'included', label: `Raised foundation to flood elevation (${parcel.floodZone})`, priceCents: 0, note: 'Required by code — included in base build' });
      }
      if (parcel.water === 'well_required') lines.push({ kind: 'included', label: 'Water well', priceCents: 0, note: 'Required — included in base build' });
      if (parcel.sewer === 'septic_feasible') lines.push({ kind: 'included', label: 'Septic system', priceCents: 0, note: 'Required — included in base build' });
    }
  }
  // Options, in a stable order.
  for (const category of Object.keys(project.selections).sort()) {
    const item = cat.library.get(project.selections[category]);
    if (!item) throw new Error(`Unknown library item ${project.selections[category]}`);
    lines.push({
      kind: 'option',
      label: `${item.name} (${item.level})`,
      category,
      itemId: item.id,
      level: item.level,
      priceCents: item.priceCents,
      ...(item.priceState === 'suggested' ? { preliminary: true, note: 'Suggested price — the builder must confirm it' } : {}),
    });
  }
  return lines;
}

export function registerFor(project: Project, cat: Catalog): Register {
  if (project.status === 'approved' && project.approvedRegister) return project.approvedRegister;
  return computeRegister(project.id, buildLines(project, cat), project.intake.budgetCents);
}

export interface Preview {
  category: string;
  fromItemId: string | null;
  toItemId: string;
  deltaCents: Money | null; // null when either side is price pending
  deltaLabel: string;
  newTotalCents: Money;
  newRemainingCents: Money;
}

// R3 — show the change before it lands.
export function previewChange(project: Project, cat: Catalog, category: string, toItemId: string): Preview {
  assertDraft(project);
  const to = cat.library.get(toItemId);
  if (!to) throw new Error(`Unknown item ${toItemId}`);
  if (to.category !== category) throw new Error(`${toItemId} is not a ${category} item`);
  if (to.builderId !== project.builderId) throw new Error('Item belongs to another builder');
  const fromId = project.selections[category] ?? null;
  const from = fromId ? cat.library.get(fromId) : undefined;
  const fromPrice = from ? from.priceCents : 0;
  const deltaCents = to.priceCents === null || fromPrice === null ? null : to.priceCents - fromPrice;
  const next = { ...project, selections: { ...project.selections, [category]: toItemId } };
  const r = registerFor(next, cat);
  return {
    category,
    fromItemId: fromId,
    toItemId,
    deltaCents,
    deltaLabel: deltaCents === null ? 'price pending — from spec sheet' : (deltaCents >= 0 ? '+' : '−') + '$' + (Math.abs(deltaCents) / 100).toLocaleString('en-US'),
    newTotalCents: r.totalCents,
    newRemainingCents: r.remainingCents,
  };
}

export function configure(project: Project, cat: Catalog, category: string, toItemId: string): Project {
  previewChange(project, cat, category, toItemId); // validates
  return { ...project, selections: { ...project.selections, [category]: toItemId } };
}

export function removeOption(project: Project, category: string): Project {
  assertDraft(project);
  const s = { ...project.selections };
  delete s[category];
  return { ...project, selections: s };
}

// A trim package is a starting bundle, not a lock: it sets many picks at once,
// each of which can still be moved up or down individually afterwards.
export function applyPackage(project: Project, cat: Catalog, itemIds: string[]): Project {
  let p = project;
  for (const id of itemIds) {
    const it = cat.library.get(id);
    if (!it) throw new Error(`Unknown item ${id}`);
    p = configure(p, cat, it.category, id);
  }
  return p;
}

// R5 — over budget is a conversation: offer priced step-downs, never trim silently.
export function tradeoffs(project: Project, cat: Catalog): Tradeoff[] {
  const out: Tradeoff[] = [];
  for (const [category, itemId] of Object.entries(project.selections)) {
    const cur = cat.library.get(itemId);
    if (!cur || cur.priceCents === null) continue;
    for (const alt of cat.library.values()) {
      if (alt.builderId !== project.builderId || alt.category !== category || alt.id === cur.id || alt.priceCents === null) continue;
      if (alt.priceCents < cur.priceCents) out.push({ category, from: cur.name, to: alt.name, savesCents: cur.priceCents - alt.priceCents });
    }
  }
  return out.sort((a, b) => b.savesCents - a.savesCents);
}

export interface ApprovalCheck {
  ok: boolean;
  problems: string[];
}

export function canApprove(project: Project, cat: Catalog, opts: { acknowledgeOverBudget?: boolean } = {}): ApprovalCheck {
  const problems: string[] = [];
  if (project.status === 'approved') problems.push('Already approved and frozen.');
  if (!project.parcelId) problems.push('No land picked.');
  if (!project.planId) problems.push('No house picked.');
  if (!project.elevation) problems.push('No exterior style picked.');
  const plan = project.planId ? cat.plans.get(project.planId) : undefined;
  for (const c of requiredCategories(plan)) if (!project.selections[c]) problems.push(`Pick your ${c} — this house needs it.`);
  const r = registerFor(project, cat);
  // R6: zero "price pending" lines at signing.
  for (const label of r.pendingLabels) problems.push(`Price pending — from spec sheet: ${label}`);
  for (const label of r.preliminaryLabels) problems.push(`Suggested price not yet confirmed by the builder: ${label}`);
  if (r.overBudget && !opts.acknowledgeOverBudget) problems.push('Over budget — review the tradeoffs or confirm the new total.');
  return { ok: problems.length === 0, problems };
}

// R7 — freeze. The frozen register is immutable and hashed; it feeds takeoff
// comparison and becomes the first Home Record entry.
export function approve(project: Project, cat: Catalog, opts: { acknowledgeOverBudget?: boolean; now?: string } = {}): Project {
  const check = canApprove(project, cat, opts);
  if (!check.ok) throw new ApprovalBlocked(check.problems);
  const r = registerFor(project, cat);
  const frozen = deepFreeze({ ...r, lines: r.lines.map((l) => ({ ...l })), frozen: true });
  const hash = createHash('sha256').update(JSON.stringify(frozen)).digest('hex');
  return {
    ...project,
    status: 'approved',
    approvedRegister: frozen,
    approvedAt: opts.now ?? new Date().toISOString(),
    approvalHash: hash,
  };
}

export class ApprovalBlocked extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super('Approval blocked: ' + problems.join(' | '));
    this.problems = problems;
  }
}

function assertDraft(p: Project) {
  if (p.status !== 'draft') throw new Error('Register is frozen — a change after approval needs a new buyer approval (change order).');
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}
