// AGENT TOOLS — CFO (Dec 4, 2026): the in-page Personal CFO agent runs
// over the REAL signed-in books (module 27 — job cost vs budget, bills
// due, margin). (a) Public brain-chat on /cfo with the watchdog's
// bills-due / job-cost question answers AS the CFO agent (hub "cfo")
// with the honest signed-out fallback — never the generic guide, never
// invented figures. (b) Signed in, POST /cfo/agent/command returns the
// REAL books read (module 27's jobCost per job + the tenant's open
// bills): the figures in its reply equal the read, the seeded bill is
// named in bills due, and margin comes from invoiced vs billed.
// (c) A drafted book entry is propose -> confirm: the command posts NO
// entry; only POST /cfo/agent/proposals/:id/confirm posts it through
// module 27's own bill path; second confirm 409; signed-out command 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { seedDemo } from '../src/demo.ts';
import { parseCfoBillDraft, cfoBooksAnswer } from '../src/modules/27-accounting.ts';

const ADMIN = 'test-admin-key-0123456789';
const V = '2026-11-29';
const WATCHDOG_Q = 'What bills are due and how is job cost vs budget tracking?';

test('cfo agent: real books answers, bills due, margin, draft entry propose -> confirm', async () => {
  const d = parseCfoBillDraft('Draft a bill: vendor Glass Co, $2,500.00, invoice G-9, code GLZ, dated 2026-12-02, due 2026-12-20');
  assert.equal(d?.entry?.vendor, 'Glass Co');
  assert.equal(d?.entry?.amountCents, 250000);
  assert.equal(d?.entry?.invoiceNo, 'G-9');
  assert.equal(d?.entry?.costCode, 'GLZ');
  assert.equal(d?.entry?.invoiceDate, '2026-12-02');
  assert.equal(d?.entry?.dueDate, '2026-12-20');
  assert.equal(parseCfoBillDraft(WATCHDOG_Q), null);
  assert.match(cfoBooksAnswer({ jobs: [], billsDue: [], totals: { budgetCents: 0, billedCents: 0, paidCents: 0, invoicedCents: 0, receivedCents: 0, grossProfitCents: 0, marginPct: null, billsDueCents: 0 } }), /no open bills/);

  const saved = process.env.CP_SITE_MODE;
  process.env.CP_SITE_MODE = 'public';
  const dir = mkdtempSync(join(tmpdir(), 'btk-cfo-agent-'));
  const a = createApp({ dbPath: join(dir, 'db'), blobDir: join(dir, 'b'), adminKey: ADMIN });
  await new Promise<void>((r) => a.server.listen(0, r));
  const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}/api/v1`;
  const call = async (key: string | null, m: string, p: string, b?: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const res = await fetch(base + p, { method: m, headers, body: b ? JSON.stringify(b) : undefined });
    return { status: res.status, json: (await res.json()) as any };
  };
  const ok = (r: { status: number; json: any }) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  try {
    // (a) The watchdog's exact failing question, page + path spellings.
    for (const body of [{ question: WATCHDOG_Q, page: 'cfo', path: '/cfo' }, { question: WATCHDOG_Q, page: 'cfo' }]) {
      const chat = ok(await call(null, 'POST', '/public/brain-chat', body));
      assert.equal(chat.hub, 'cfo', 'hub is the page’s own agent');
      assert.match(chat.answer, /Personal CFO agent/);
      assert.match(chat.answer, /job cost against the takeoff budget/, 'the real books read is named');
      assert.match(chat.answer, /will not invent figures/, 'honest signed-out fallback — no invented figures');
      assert.match(chat.answer, /Sign in/, 'signed-out fallback names the signed-in path');
      assert.doesNotMatch(chat.answer, /Packages and what each one includes are on the Pricing page/, 'not the generic guide');
    }
    // Signed-out command refused — no fake books, no fake entry.
    assert.equal((await call(null, 'POST', '/cfo/agent/command', { text: WATCHDOG_Q })).status, 401, 'signed-out command refused');

    // Seed a builder, one job, one open bill with a due date.
    const { ownerKey: O } = seedDemo(a.db);
    ok(await call(O, 'POST', '/consents', { consentKey: 'platform_terms', version: V }));
    const p = ok(await call(O, 'POST', '/projects', { budgetCents: 100_000_000, area: 'south-tampa', contact: { name: 'CfoAgent Buyer ZQ', email: 'c@x.com', phone: '1' } }));
    const pid = p.project.id;
    ok(await call(O, 'POST', `/projects/${pid}/bills`, { vendor: 'Window Co', costCode: 'WIN', invoiceNo: 'W1', amountCents: 1_000_000, invoiceDate: '2026-12-01', dueDate: '2026-12-15' }));
    // Approve the job and invoice it, so margin is real (invoiced vs billed).
    ok(await call(O, 'POST', `/projects/${pid}/select`, { parcelId: 'p-a' }));
    ok(await call(O, 'POST', `/projects/${pid}/select`, { planId: 'pl-1' }));
    ok(await call(O, 'POST', `/projects/${pid}/configure`, { category: 'stairs', itemId: 'stairs-regular', confirm: true }));
    ok(await call(O, 'POST', '/prices', { kind: 'plan', id: 'pl-1', priceCents: 60_000_000, specSheetRef: 'TEST spec' }));
    ok(await call(O, 'POST', `/projects/${pid}/structure`, { system: 'stick_built' }));
    ok(await call(O, 'POST', `/projects/${pid}/approve`, {}));
    ok(await call(O, 'POST', `/projects/${pid}/invoices`, { description: 'Draw 1', amountCents: 2_000_000, billTo: 'buyer' }));

    // (b) The signed-in command returns the REAL books read.
    const ans = ok(await call(O, 'POST', '/cfo/agent/command', { text: WATCHDOG_Q }));
    assert.equal(ans.books.jobs.length, 1, 'one job on this tenant’s books');
    assert.equal(ans.books.totals.billedCents, 1_000_000, 'billed equals the seeded bill');
    assert.equal(ans.books.totals.invoicedCents, 2_000_000, 'invoiced equals the seeded invoice');
    assert.equal(ans.books.billsDue.length, 1, 'the one open bill is due');
    assert.equal(ans.books.billsDue[0].vendor, 'Window Co');
    assert.match(ans.reply, /Job cost vs budget: billed \$10,000\.00/, 'reply figures equal the read');
    assert.match(ans.reply, /Bills due: 1 open bill totaling \$10,000\.00 — Window Co \$10,000\.00 \(invoice W1, due 2026-12-15\)/, 'the due bill is named from the books');
    assert.match(ans.reply, /gross profit to date \$10,000\.00 — a 50% margin/, 'margin from invoiced vs billed');

    // An incomplete draft asks for exactly what is missing, enters nothing.
    const inc = ok(await call(O, 'POST', '/cfo/agent/command', { text: 'Draft a bill for $500' }));
    assert.equal(inc.needsConfirmation, false);
    assert.match(inc.reply, /the vendor/);
    assert.equal(ok(await call(O, 'GET', `/projects/${pid}/bills`)).length, 1, 'incomplete draft entered nothing');

    // (c) Draft entry: propose -> confirm only.
    const prop = ok(await call(O, 'POST', '/cfo/agent/command', { text: 'Draft a bill: vendor Glass Co, $2,500.00, invoice G-9, code GLZ, dated 2026-12-02, due 2026-12-20', projectId: pid }));
    assert.equal(prop.needsConfirmation, true);
    assert.equal(prop.sent, false);
    assert.ok(prop.proposalId);
    assert.equal(ok(await call(O, 'GET', `/projects/${pid}/bills`)).length, 1, 'propose posts NOTHING to the books');
    const conf = ok(await call(O, 'POST', `/cfo/agent/proposals/${prop.proposalId}/confirm`, {}));
    assert.equal(conf.confirmed, true);
    assert.ok(conf.billId);
    const bills = ok(await call(O, 'GET', `/projects/${pid}/bills`));
    assert.equal(bills.length, 2, 'confirm posts the entry on the books');
    assert.equal(bills.find((b: any) => b.id === conf.billId)?.vendor, 'Glass Co');
    const jc = ok(await call(O, 'GET', `/projects/${pid}/job-cost`));
    assert.equal(jc.totals.billedCents, 1_250_000, 'job cost vs budget now includes the confirmed entry');
    assert.equal((await call(O, 'POST', `/cfo/agent/proposals/${prop.proposalId}/confirm`, {})).status, 409, 'no double entry');
  } finally {
    a.server.close(); a.db.close();
    if (saved === undefined) delete process.env.CP_SITE_MODE; else process.env.CP_SITE_MODE = saved;
  }
});
