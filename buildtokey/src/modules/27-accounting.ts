// 27 — Accounting core (G2): bills, bill pay, invoices, receipts, job costing —
// on a double-entry journal that is append-only in the database (corrections are
// reversing entries, never edits). The PO (module 26), the bill and the job cost
// are one chain; draws, invoices and payments reconcile on the same project record
// the lender verifies. Payments are RECORDED here (method + reference); the platform
// does not move money.

import { all, one, run, tx } from '../core/db.ts';
import { App, BUILDER_ROLES, HttpError, bad, cents, need, newId, now, requireFields } from '../core/http.ts';
import { assertTenantHasBlob, loadProject } from '../core/repo.ts';
import { loadPo } from './26-purchasing.ts';
import { accrueRebate } from '../core/payments.ts';

export const ACCOUNTS = ['Cash', 'Accounts Receivable', 'Accounts Payable', 'Revenue', 'Job Cost'] as const;
type Account = (typeof ACCOUNTS)[number];
interface Line { account: Account; costCode?: string | null; debit?: number; credit?: number; memo?: string }

export function post(db: any, tenantId: string, projectId: string | null, lines: Line[], refKind: string, refId: string) {
  const d = lines.reduce((s, l) => s + (l.debit ?? 0), 0), cr = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
  if (d !== cr || d <= 0) throw new Error(`Ledger: entry does not balance (${d} vs ${cr})`);
  const entry = newId('je');
  for (const l of lines) {
    run(db, 'INSERT INTO journal (tenant_id, project_id, entry_id, account, cost_code, debit_cents, credit_cents, memo, ref_kind, ref_id, at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      tenantId, projectId, entry, l.account, l.costCode ?? null, l.debit ?? 0, l.credit ?? 0, (l.memo ?? '').slice(0, 200), refKind, refId, now());
  }
  return entry;
}

const getBill = (c: any, id: string) => {
  const r = need(one(c.db, 'SELECT id, project_id, po_id, status, json FROM bills WHERE id = ? AND tenant_id = ?', id, c.auth.tenantId), 'Bill');
  return { id: r.id, projectId: r.project_id, poId: r.po_id, status: r.status, b: JSON.parse(r.json) };
};
const getInv = (c: any, id: string) => {
  const r = need(one(c.db, 'SELECT id, project_id, status, json FROM invoices WHERE id = ? AND tenant_id = ?', id, c.auth.tenantId), 'Invoice');
  return { id: r.id, projectId: r.project_id, status: r.status, v: JSON.parse(r.json) };
};

function createBill(c: any, projectId: string, poId: string | null, costCode: string, vendor: string, body: any) {
  requireFields(body, ['invoiceNo', 'amountCents', 'invoiceDate']);
  const amount = cents(body.amountCents, 'amountCents');
  if (amount === 0) throw bad('amountCents must be above zero');
  if (body.docSha256) assertTenantHasBlob(c.db, c.auth.tenantId, body.docSha256);
  if (one(c.db, "SELECT 1 FROM bills WHERE tenant_id = ? AND json_extract(json,'$.vendor') = ? AND json_extract(json,'$.invoiceNo') = ? AND status <> 'void'", c.auth.tenantId, vendor, String(body.invoiceNo)))
    throw new HttpError(409, `Invoice ${body.invoiceNo} from ${vendor} is already entered`);
  let overPoCents = 0;
  if (poId) {
    const x = loadPo(c.db, c.auth.tenantId, poId);
    const billed = all(c.db, "SELECT json FROM bills WHERE po_id = ? AND status <> 'void'", poId).reduce((s, r) => s + JSON.parse(r.json).amountCents, 0);
    overPoCents = Math.max(0, billed + amount - (x.po.line.totalCents ?? 0));
  }
  const id = newId('bill');
  const b = { vendor, invoiceNo: String(body.invoiceNo), amountCents: amount, invoiceDate: String(body.invoiceDate), dueDate: body.dueDate ?? null, costCode, docSha256: body.docSha256 ?? null, overPoCents, payment: null as any, productId: body.productId ? String(body.productId) : null };
  return tx(c.db, () => {
    run(c.db, 'INSERT INTO bills (id, tenant_id, project_id, po_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)', id, c.auth.tenantId, projectId, poId, JSON.stringify(b), 'open', now(), now());
    post(c.db, c.auth.tenantId, projectId, [{ account: 'Job Cost', costCode, debit: amount, memo: `${vendor} ${b.invoiceNo}` }, { account: 'Accounts Payable', credit: amount, memo: vendor }], 'bill', id);
    return { id, status: 'open', ...b, flag: overPoCents ? `Over the PO by $${(overPoCents / 100).toLocaleString('en-US')} — needs approval` : null };
  });
}

export function jobCost(c: any, projectId: string) {
  const p = loadProject(c.db, c.auth, projectId);
  const tk = one(c.db, 'SELECT json FROM takeoffs WHERE project_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 1', p.id, c.auth.isAdmin ? ((p as any).builderId ?? c.auth.tenantId) : c.auth.tenantId);
  const budget = new Map<string, { name: string; cents: number | null }>();
  for (const l of tk ? JSON.parse(tk.json).lines : []) budget.set(l.code, { name: l.name, cents: l.totalCents });
  const pos = all(c.db, "SELECT json FROM purchase_orders WHERE project_id = ? AND status <> 'cancelled'", p.id).map((r) => JSON.parse(r.json).line);
  const bills = all(c.db, "SELECT status, json FROM bills WHERE project_id = ? AND status <> 'void'", p.id).map((r) => ({ status: r.status, ...JSON.parse(r.json) }));
  const codes = [...new Set([...budget.keys(), ...pos.map((x: any) => x.code), ...bills.map((b: any) => b.costCode)])];
  const rows = codes.map((code) => {
    const committed = pos.filter((x: any) => x.code === code).reduce((s: number, x: any) => s + (x.totalCents ?? 0), 0);
    const billed = bills.filter((b: any) => b.costCode === code).reduce((s: number, b: any) => s + b.amountCents, 0);
    const paid = bills.filter((b: any) => b.costCode === code && b.status === 'paid').reduce((s: number, b: any) => s + b.amountCents, 0);
    const bud = budget.get(code)?.cents ?? null;
    return { costCode: code, name: budget.get(code)?.name ?? code, budgetCents: bud, committedCents: committed, billedCents: billed, paidCents: paid, varianceCents: bud === null ? null : bud - billed };
  });
  const sum = (k: string) => rows.reduce((s, r: any) => s + (r[k] ?? 0), 0);
  const contract = p.approvedRegister ? p.approvedRegister.lines.filter((l: any) => l.kind !== 'land' && l.kind !== 'demolition').reduce((s: number, l: any) => s + (l.priceCents ?? 0), 0) : null;
  const inv = all(c.db, "SELECT status, json FROM invoices WHERE project_id = ? AND status <> 'void'", p.id).map((r) => ({ status: r.status, ...JSON.parse(r.json) }));
  const invoiced = inv.reduce((s, i: any) => s + i.amountCents, 0), received = inv.filter((i: any) => i.status === 'paid').reduce((s, i: any) => s + i.amountCents, 0);
  return {
    projectId: p.id, lines: rows,
    totals: { budgetCents: sum('budgetCents'), committedCents: sum('committedCents'), billedCents: sum('billedCents'), paidCents: sum('paidCents') },
    revenue: { contractCents: contract, invoicedCents: invoiced, receivedCents: received, leftToInvoiceCents: contract === null ? null : contract - invoiced },
    grossProfitToDateCents: invoiced - sum('billedCents'),
  };
}

export function mount(app: App) {
  // ---------- Bills (AP) ----------
  app.post('/purchase-orders/:id/bills', BUILDER_ROLES, (c) => {
    const x = loadPo(c.db, c.auth.tenantId, c.params[0]);
    if (x.status === 'draft' || x.status === 'cancelled') throw new HttpError(409, 'Bills attach to sent purchase orders');
    return createBill(c, x.projectId, x.id, x.po.line.code, x.po.vendor!.name, c.body);
  });
  app.post('/projects/:id/bills', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['vendor', 'costCode']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    return createBill(c, p.id, null, String(c.body.costCode), String(c.body.vendor).slice(0, 120), c.body);
  });
  app.post('/bills/:id/approve', ['builder_owner'], (c) => {
    const x = getBill(c, c.params[0]);
    if (x.status !== 'open') throw new HttpError(409, `Bill is ${x.status}`);
    run(c.db, "UPDATE bills SET status = 'approved', updated_at = ?, json = ? WHERE id = ?", now(), JSON.stringify({ ...x.b, approvedBy: c.auth.accountId }), x.id);
    return { id: x.id, status: 'approved' };
  });
  app.post('/bills/:id/pay', ['builder_owner'], (c) => {
    requireFields(c.body, ['paidOn', 'method', 'reference']);
    const x = getBill(c, c.params[0]);
    if (x.status !== 'approved') throw new HttpError(409, 'Approve the bill before paying it');
    return tx(c.db, () => {
      post(c.db, c.auth.tenantId, x.projectId, [{ account: 'Accounts Payable', debit: x.b.amountCents, memo: x.b.vendor }, { account: 'Cash', credit: x.b.amountCents, memo: `${c.body.method} ${c.body.reference}` }], 'bill_payment', x.id);
      x.b.payment = { paidOn: String(c.body.paidOn), method: String(c.body.method), reference: String(c.body.reference), by: c.auth.accountId };
      run(c.db, "UPDATE bills SET status = 'paid', updated_at = ?, json = ? WHERE id = ?", now(), JSON.stringify(x.b), x.id);
      const prod = x.b.productId ? one(c.db, 'SELECT tenant_id FROM products WHERE id = ?', x.b.productId) : null;
      const rebate = prod ? accrueRebate(c.db, { manufacturerTenantId: prod.tenant_id, productId: x.b.productId, purchaseCents: x.b.amountCents, refKind: 'bill', refId: x.id }) : null;
      return { id: x.id, status: 'paid', payment: x.b.payment, rebateAccrued: rebate };
    });
  });
  app.post('/bills/:id/void', ['builder_owner'], (c) => {
    const x = getBill(c, c.params[0]);
    if (!['open', 'approved'].includes(x.status)) throw new HttpError(409, 'Paid or void bills stay as they are — enter a credit instead');
    return tx(c.db, () => {
      post(c.db, c.auth.tenantId, x.projectId, [{ account: 'Accounts Payable', debit: x.b.amountCents, memo: 'void' }, { account: 'Job Cost', costCode: x.b.costCode, credit: x.b.amountCents, memo: `void ${x.b.invoiceNo}` }], 'bill_void', x.id);
      run(c.db, "UPDATE bills SET status = 'void', updated_at = ? WHERE id = ?", now(), x.id);
      return { id: x.id, status: 'void' };
    });
  });
  app.get('/projects/:id/bills', BUILDER_ROLES, (c) => {
    loadProject(c.db, c.auth, c.params[0]);
    return all(c.db, 'SELECT id, po_id, status, json FROM bills WHERE project_id = ? AND tenant_id = ? ORDER BY created_at', c.params[0], c.auth.tenantId).map((r) => ({ id: r.id, poId: r.po_id, status: r.status, ...JSON.parse(r.json) }));
  });

  // ---------- Invoices (AR) — to the buyer or the lender ----------
  app.post('/projects/:id/invoices', BUILDER_ROLES, (c) => {
    requireFields(c.body, ['description', 'amountCents', 'billTo']);
    const p = loadProject(c.db, c.auth, c.params[0]);
    if (p.status !== 'approved') throw new HttpError(409, 'Invoices follow a signed contract');
    if (!['buyer', 'lender'].includes(c.body.billTo)) throw bad('billTo must be buyer or lender');
    const amount = cents(c.body.amountCents, 'amountCents');
    if (amount === 0) throw bad('amountCents must be above zero');
    const id = newId('inv');
    const v = { description: String(c.body.description).slice(0, 300), amountCents: amount, billTo: c.body.billTo, drawRef: c.body.drawRef ?? null, receipt: null as any };
    return tx(c.db, () => {
      run(c.db, 'INSERT INTO invoices (id, tenant_id, project_id, json, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', id, c.auth.tenantId, p.id, JSON.stringify(v), 'sent', now(), now());
      post(c.db, c.auth.tenantId, p.id, [{ account: 'Accounts Receivable', debit: amount, memo: v.description }, { account: 'Revenue', credit: amount, memo: v.description }], 'invoice', id);
      return { id, status: 'sent', ...v };
    });
  });
  app.post('/invoices/:id/receive', ['builder_owner'], (c) => {
    requireFields(c.body, ['receivedOn', 'method', 'reference']);
    const x = getInv(c, c.params[0]);
    if (x.status !== 'sent') throw new HttpError(409, `Invoice is ${x.status}`);
    return tx(c.db, () => {
      post(c.db, c.auth.tenantId, x.projectId, [{ account: 'Cash', debit: x.v.amountCents, memo: `${c.body.method} ${c.body.reference}` }, { account: 'Accounts Receivable', credit: x.v.amountCents, memo: x.v.description }], 'invoice_receipt', x.id);
      x.v.receipt = { receivedOn: String(c.body.receivedOn), method: String(c.body.method), reference: String(c.body.reference) };
      run(c.db, "UPDATE invoices SET status = 'paid', updated_at = ?, json = ? WHERE id = ?", now(), JSON.stringify(x.v), x.id);
      return { id: x.id, status: 'paid' };
    });
  });

  // ---------- Reports ----------
  app.get('/projects/:id/job-cost', BUILDER_ROLES, (c) => jobCost(c, c.params[0]));
  app.get('/ledger/trial-balance', BUILDER_ROLES, (c) => {
    const pid = c.url.searchParams.get('projectId');
    if (pid) loadProject(c.db, c.auth, pid);
    const rows = all(c.db, `SELECT account, SUM(debit_cents) AS d, SUM(credit_cents) AS c FROM journal WHERE ${c.auth.isAdmin ? '1=1' : 'tenant_id = ?'} ${pid ? 'AND project_id = ?' : ''} GROUP BY account ORDER BY account`, ...(c.auth.isAdmin ? (pid ? [pid] : []) : (pid ? [c.auth.tenantId, pid] : [c.auth.tenantId])))
      .map((r) => ({ account: r.account, debitCents: Number(r.d), creditCents: Number(r.c), balanceCents: Number(r.d) - Number(r.c) }));
    const d = rows.reduce((s, r) => s + r.debitCents, 0), cr = rows.reduce((s, r) => s + r.creditCents, 0);
    return { accounts: rows, debitsCents: d, creditsCents: cr, balanced: d === cr };
  });
  app.get('/ledger/journal', BUILDER_ROLES, (c) => {
    const pid = c.url.searchParams.get('projectId');
    if (pid) loadProject(c.db, c.auth, pid);
    return all(c.db, `SELECT entry_id, account, cost_code, debit_cents, credit_cents, memo, ref_kind, ref_id, at FROM journal WHERE ${c.auth.isAdmin ? '1=1' : 'tenant_id = ?'} ${pid ? 'AND project_id = ?' : ''} ORDER BY id`, ...(c.auth.isAdmin ? (pid ? [pid] : []) : (pid ? [c.auth.tenantId, pid] : [c.auth.tenantId])));
  });
}
