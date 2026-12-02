// 05 — Configurator + Builder Library + the Register (R1–R7).
// Builders load their own items and their own prices; every price names its spec sheet.

import { envelope, planFits, planFitsUnder } from '../core/envelope.ts';
import { configure, previewChange, registerFor, removeOption, tradeoffs, canApprove } from '../core/register.ts';
import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, cents, need, newId, now, requireFields } from '../core/http.ts';
import { catalogFor, loadProject, observe, saveProject, tenantSettings } from '../core/repo.ts';
import type { Intake, Level, Project } from '../core/types.ts';
import { assertFreeLimit } from './34-free.ts';
import { onSelectionChanged } from './37-design.ts';

const LEVELS: Level[] = ['entry', 'mid', 'high'];

export function setPrice(c: { db: any; auth: any }, b: any) {
  requireFields(b, ['kind', 'id']);
  const price = b.priceCents === null ? null : cents(b.priceCents, 'priceCents');
  const ref = typeof b.specSheetRef === 'string' ? b.specSheetRef.trim() : '';
  if (price !== null && !ref) throw bad('specSheetRef is required — every price needs its source (R6)');
  const t = c.auth.tenantId;
  return tx(c.db, () => {
    if (b.kind === 'item' || b.kind === 'plan') {
      const table = b.kind === 'item' ? 'library_items' : 'plans';
      need(one(c.db, `SELECT 1 FROM ${table} WHERE id = ? AND tenant_id = ?`, b.id, t), b.kind);
      run(c.db, `UPDATE ${table} SET price_cents = ?, spec_sheet_ref = ?, price_state = ? WHERE id = ? AND tenant_id = ?`, price, price === null ? null : ref, price === null ? 'unset' : 'builder_set', b.id, t);
    } else if (b.kind === 'cost') {
      need(one(c.db, 'SELECT 1 FROM cost_items WHERE id = ? AND tenant_id = ?', b.id, t), 'cost');
      run(c.db, 'UPDATE cost_items SET cost_cents_per_unit = ?, spec_sheet_ref = ? WHERE id = ? AND tenant_id = ?', price, price === null ? null : ref, b.id, t);
    } else if (b.kind === 'demolition') {
      const s = tenantSettings(c.db, t);
      s.parcelOverrides = { ...(s.parcelOverrides ?? {}), [b.id]: { demolitionPriceCents: price, specSheetRef: ref || null } };
      run(c.db, 'UPDATE tenants SET settings_json = ? WHERE id = ?', JSON.stringify(s), t);
    } else throw bad('kind must be item, plan, cost or demolition');
    history(c, b.kind, b.id, price, ref || null, price === null ? 'unset' : 'builder_set', 'set');
    return { kind: b.kind, id: b.id, priceCents: price, specSheetRef: ref || null, priceState: price === null ? 'unset' : 'builder_set' };
  });
}

function history(c: any, kind: string, id: string, price: number | null, ref: string | null, state: string, action: string) {
  run(c.db, 'INSERT INTO price_history (tenant_id, target_kind, target_id, price_cents, spec_sheet_ref, price_state, action, set_by, set_at) VALUES (?,?,?,?,?,?,?,?,?)',
    c.auth.tenantId, kind, id, price, ref, state, action, c.auth.accountId, now());
}

// A suggestion is labeled preliminary, can never freeze a register, and never overwrites a builder's price.
export function suggestPrice(c: { db: any; auth: any }, kind: 'item' | 'plan', id: string, priceCents: number, basis: string) {
  const table = kind === 'item' ? 'library_items' : 'plans';
  const row = need(one(c.db, `SELECT price_state FROM ${table} WHERE id = ? AND tenant_id = ?`, id, c.auth.tenantId), kind);
  if (row.price_state === 'builder_set') return { kind, id, skipped: 'builder already set this price' };
  const ref = `SUGGESTED (preliminary): ${basis}`.slice(0, 200);
  run(c.db, `UPDATE ${table} SET price_cents = ?, spec_sheet_ref = ?, price_state = 'suggested' WHERE id = ? AND tenant_id = ?`, cents(priceCents, 'priceCents'), ref, id, c.auth.tenantId);
  history(c, kind, id, priceCents, ref, 'suggested', 'suggest');
  return { kind, id, priceCents, priceState: 'suggested', label: 'Preliminary — confirm before it can be approved' };
}

// Builder's margin as a free entry: markup on cost, or margin on price; blank = cost only.
export function priceFromCost(costCents: number, margin: { basis: string | null; targetPct: number | null } | null): number {
  const pct = margin?.targetPct ?? null;
  if (!margin?.basis || pct === null) return costCents;
  if (margin.basis === 'markup') return Math.round(costCents * (1 + pct / 100));
  if (pct >= 100) throw bad('A margin on price must be under 100%');
  return Math.round(costCents / (1 - pct / 100));
}

function withRegister(c: { db: any }, p: Project) {
  const cat = catalogFor(c.db, p);
  const r = registerFor(p, cat);
  return { project: p, register: r, approval: canApprove(p, cat), tradeoffs: r.overBudget ? tradeoffs(p, cat) : [] };
}

function assertDraft(p: Project) {
  if (p.status !== 'draft') throw new HttpError(409, 'R7: approved project is frozen — open a change order');
}

export function mount(app: App) {
  // ---------- Library (§7D) ----------
  app.post('/library', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['category', 'section', 'name', 'level']);
    if (!LEVELS.includes(c.body.level)) throw bad('level must be entry, mid or high');
    if (c.body.priceCents !== undefined) throw bad('Set prices through /prices so the source is recorded');
    const id = c.body.id ?? newId('item');
    run(c.db, 'INSERT INTO library_items (id, tenant_id, category, json) VALUES (?,?,?,?)', id, c.auth.tenantId, c.body.category,
      JSON.stringify({ section: c.body.section, name: c.body.name, level: c.body.level, isDefault: !!c.body.isDefault }));
    return { id };
  });
  app.get('/library', [...BUILDER_ROLES, 'homeowner'], (c) => {
    const items = [...catalogFor(c.db, { builderId: c.auth.tenantId, parcelId: null } as any).library.values()];
    const byCat: Record<string, typeof items> = {};
    for (const i of items) (byCat[i.category] ??= []).push(i);
    return Object.entries(byCat).map(([category, list]) => ({ category, items: list.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)) }));
  });
  app.post('/prices', BUILDER_ROLES, (c) => setPrice(c, c.body));
  app.post('/prices/suggest', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['kind', 'id', 'priceCents', 'basis']);
    if (!['item', 'plan'].includes(c.body.kind)) throw bad('kind must be item or plan');
    return suggestPrice(c, c.body.kind, c.body.id, c.body.priceCents, String(c.body.basis));
  });
  // Confirmation turns a suggestion into the builder's price, written to the audit history.
  app.post('/prices/confirm', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['kind', 'id']);
    const table = c.body.kind === 'item' ? 'library_items' : c.body.kind === 'plan' ? 'plans' : null;
    if (!table) throw bad('kind must be item or plan');
    const row = need(one(c.db, `SELECT price_cents, price_state FROM ${table} WHERE id = ? AND tenant_id = ?`, c.body.id, c.auth.tenantId), c.body.kind);
    if (row.price_state !== 'suggested') throw new HttpError(409, `Nothing to confirm — price is ${row.price_state}`);
    const ref = (typeof c.body.specSheetRef === 'string' && c.body.specSheetRef.trim()) || `Confirmed by builder ${now().slice(0, 10)}`;
    run(c.db, `UPDATE ${table} SET spec_sheet_ref = ?, price_state = 'builder_set' WHERE id = ? AND tenant_id = ?`, ref, c.body.id, c.auth.tenantId);
    history(c, c.body.kind, c.body.id, row.price_cents, ref, 'builder_set', 'confirm');
    return { kind: c.body.kind, id: c.body.id, priceCents: row.price_cents, priceState: 'builder_set', specSheetRef: ref };
  });
  // Suggested sell prices from the builder's OWN cost book + OWN margin. Never touches a builder-set price.
  app.post('/prices/suggest-from-costs', BUILDER_ROLES, (c) => {
    const margin = tenantSettings(c.db, c.auth.tenantId).margin ?? null;
    const costs = c.db.prepare('SELECT json, cost_cents_per_unit FROM cost_items WHERE tenant_id = ? AND cost_cents_per_unit IS NOT NULL').all(c.auth.tenantId)
      .map((r: any) => ({ ...JSON.parse(r.json), cost: r.cost_cents_per_unit })).filter((x: any) => x.unit === 'per_option' && x.libraryItemId);
    const out = costs.map((x: any) => suggestPrice(c, 'item', x.libraryItemId, priceFromCost(x.cost, margin), margin?.basis ? `cost + ${margin.targetPct}% ${margin.basis}` : 'cost only (no margin set)'));
    return { margin, results: out };
  });
  app.get('/prices/history', BUILDER_ROLES, (c) =>
    c.db.prepare('SELECT target_kind, target_id, price_cents, spec_sheet_ref, price_state, action, set_by, set_at FROM price_history WHERE tenant_id = ? ORDER BY id DESC LIMIT 500').all(c.auth.tenantId));

  // ---------- Projects: intake → select → configure ----------
  app.post('/projects', BUILDER_ROLES, (c) => {
    assertFreeLimit(c.db, c.auth.tenantId);
    const b = c.body as Intake;
    requireFields(b, ['budgetCents', 'area', 'contact']);
    cents(b.budgetCents, 'budgetCents');
    if (b.budgetCents === 0) throw bad('budgetCents must be above zero');
    const p: Project = {
      id: newId('prj'), builderId: c.auth.tenantId,
      intake: { intent: 'new_construction', ownsLand: false, timeline: '', financing: 'not_sure', homeFor: '', builtBefore: false, ...(b as Partial<Intake>) } as Intake,
      parcelId: null, planId: null, elevation: null, structuralSystem: 'wood_panel', selections: {},
      status: 'draft', approvedRegister: null, approvedAt: null, approvalHash: null,
    };
    saveProject(c.db, p);
    return withRegister(c, p);
  });

  app.get('/projects', BUILDER_ROLES, (c) =>
    c.db.prepare(`SELECT id, status, parent_id, json, updated_at FROM projects ${c.auth.isAdmin ? '' : 'WHERE tenant_id = ?'} ORDER BY updated_at DESC LIMIT 200`).all(...(c.auth.isAdmin ? [] : [c.auth.tenantId])).map((r: any) => {
      const p = JSON.parse(r.json);
      return { id: r.id, status: r.status, parentId: r.parent_id, updatedAt: r.updated_at, buyer: p.intake?.contact?.name ?? '', budgetCents: p.intake?.budgetCents, parcelId: p.parcelId, planId: p.planId, approvedTotalCents: p.approvedRegister?.totalCents ?? null };
    }));
  app.get('/projects/:id', [...BUILDER_ROLES], (c) => withRegister(c, loadProject(c.db, c.auth, c.params[0])));

  app.post('/projects/:id/select', BUILDER_ROLES, (c) => {
    let p: Project = loadProject(c.db, c.auth, c.params[0]);
    assertDraft(p);
    const b = c.body;
    if (b.parcelId) {
      const cat = catalogFor(c.db, { ...p, parcelId: b.parcelId });
      const parcel = need(cat.parcels.get(b.parcelId), 'Parcel');
      const env = envelope(parcel);
      if (!env.buildable) throw new HttpError(422, 'Parcel not buildable: ' + env.blockers.join(' '));
      if (parcel.listPriceCents !== null && parcel.listPriceCents >= p.intake.budgetCents) throw new HttpError(422, 'Land alone is over the budget');
      p = { ...p, parcelId: b.parcelId, planId: null, elevation: null };
    }
    if (b.planId) {
      const cat = catalogFor(c.db, p);
      const parcel = cat.parcels.get(p.parcelId ?? '');
      const plan = need(cat.plans.get(b.planId), 'Plan');
      if (!parcel) throw bad('Pick land first');
      const fit = planFitsUnder(plan, envelope(parcel), parcel, tenantSettings(c.db, p.builderId).systemRules?.[p.structuralSystem]);
      if (!fit.fits) throw new HttpError(422, 'Plan does not fit this parcel', fit.reasons);
      p = { ...p, planId: b.planId, elevation: fit.allowedElevations.includes(p.elevation ?? '') ? p.elevation : fit.allowedElevations[0] };
    }
    if (b.elevation) {
      const cat = catalogFor(c.db, p);
      const parcel = cat.parcels.get(p.parcelId ?? ''), plan = cat.plans.get(p.planId ?? '');
      if (!parcel || !plan) throw bad('Pick land and a house first');
      if (!planFits(plan, envelope(parcel), parcel).allowedElevations.includes(b.elevation)) throw new HttpError(422, 'Style not allowed here');
      p = { ...p, elevation: b.elevation };
    }
    saveProject(c.db, p);
    const design = onSelectionChanged(c.db, c.auth.tenantId, p.id);
    return { ...withRegister(c, p), design };
  });

  // R3: preview (confirm=false) then land it (confirm=true).
  app.post('/projects/:id/configure', BUILDER_ROLES, (c) => {
    let p: Project = loadProject(c.db, c.auth, c.params[0]);
    assertDraft(p);
    requireFields(c.body, ['category']);
    const cat = catalogFor(c.db, p);
    if (c.body.itemId === null) {
      p = removeOption(p, c.body.category);
      saveProject(c.db, p);
      return withRegister(c, p);
    }
    if (c.body.category === 'pool' && p.parcelId && !envelope(need(cat.parcels.get(p.parcelId), 'Parcel')).poolFits) throw new HttpError(422, 'No room for a pool on this parcel');
    if (c.body.category === 'build_path') throw bad('Choose the build path in the build-path step (structure)');
    const preview = previewChange(p, cat, c.body.category, c.body.itemId);
    if (!c.body.confirm) return { preview };
    p = configure(p, cat, c.body.category, c.body.itemId);
    saveProject(c.db, p);
    const item = cat.library.get(c.body.itemId)!;
    observe(c.db, c.auth.tenantId, 'design_choice', p.intake.area, { category: item.category, level: item.level, style: p.elevation });
    // The selection loop: the model versions up, older renders are SUPERSEDED, a re-render is queued.
    const design = onSelectionChanged(c.db, c.auth.tenantId, p.id);
    return { preview, ...withRegister(c, p), design };
  });

  // Trim package: a starting bundle at one level, never a lock. Preview first.
  app.post('/projects/:id/package', BUILDER_ROLES, (c) => {
    let p: Project = loadProject(c.db, c.auth, c.params[0]);
    assertDraft(p);
    const cat = catalogFor(c.db, p);
    let next = p;
    const set: string[] = [];
    let packageName: string | null = null;
    if (c.body.packageId) {
      // Builder-defined named package (names and contents are the builder's — settings.packages).
      const pk = (tenantSettings(c.db, p.builderId).packages ?? []).find((x: any) => x.id === c.body.packageId);
      if (!pk) throw bad('Unknown package');
      packageName = pk.name;
      for (const id of pk.itemIds) {
        const item = cat.library.get(id);
        if (item && item.category !== 'build_path') { next = configure(next, cat, item.category, item.id); set.push(item.id); }
      }
    } else {
      if (!LEVELS.includes(c.body.level)) throw bad('Pick a package, or a level (entry, mid or high)');
      const cats = (Array.isArray(c.body.categories) ? c.body.categories : [...new Set([...cat.library.values()].map((i) => i.category))]).filter((k: string) => k !== 'build_path');
      for (const category of cats) {
        const item = [...cat.library.values()].find((i) => i.category === category && i.level === c.body.level);
        if (item) { next = configure(next, cat, category, item.id); set.push(item.id); }
      }
    }
    const before = registerFor(p, cat), after = registerFor(next, cat);
    const pending = set.filter((id) => cat.library.get(id)!.priceCents === null).length;
    const preview = { packageName, itemsSet: set.length, pendingItems: pending, deltaCents: pending ? null : after.totalCents - before.totalCents };
    if (!c.body.confirm) return { preview };
    saveProject(c.db, next);
    return { preview, ...withRegister(c, next) };
  });

  app.get('/packages', BUILDER_ROLES, (c) => {
    const lib = new Map(all(c.db, 'SELECT id, json FROM library_items WHERE tenant_id = ?', c.auth.tenantId).map((r) => [r.id, JSON.parse(r.json).name]));
    return (tenantSettings(c.db, c.auth.tenantId).packages ?? []).map((x: any) => ({ ...x, items: x.itemIds.map((id: string) => ({ id, name: lib.get(id) ?? null })) }));
  });

  app.get('/projects/:id/register', BUILDER_ROLES, (c) => withRegister(c, loadProject(c.db, c.auth, c.params[0])));
}
