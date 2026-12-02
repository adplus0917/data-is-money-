// 50 — Intake + the Welcome Hub.
// (Kit module 47, renumbered in the v8 merge.)
// Whatever a visitor types on any public page (an address on Smart Land, a scenario on Lending,
// a role on the Welcome Hub) lands on ONE intake record. When they sign up or sign in, they claim
// it with the token the page kept, and the Welcome Hub opens on their next step — never a blank
// dashboard. Signed in, the full home intake (live module 40) carries on from there. Each page works alone; the intake record is how they connect.

import { all, one, run } from '../core/db.ts';
import { App, HttpError, bad, need, newId, now, requireFields, sha256 } from '../core/http.ts';
import { projectsFor, type ProjectRole } from '../core/members.ts';
import { journey } from './47-portals.ts';
import { randomBytes } from 'node:crypto';

const KINDS = ['land', 'lending', 'design', 'role', 'warranty', 'contact'];

// The next step per role, from where the project is on the journey. Keys are the platform's REAL
// stop names — the same STOPS list 47-portals reads the journey from (the kit's blueprint names
// 'Design', 'Schedule', 'Smart Camera', 'CFO', 'Warranty' matched nothing; fixed in the v8 merge).
const NEXT: Record<string, Partial<Record<ProjectRole, string>>> = {
  'Welcome Hub': { builder: 'Add the lot: run Smart Land on the address', homeowner: 'Your builder is setting up the lot' },
  'Smart Land': { builder: 'Design on the lot and get the buyer to approve it', homeowner: 'Make your design choices' },
  'Studio Design': { builder: 'Send the construction loan application', homeowner: 'Your builder is arranging the loan', lender: 'Review the application' },
  Lending: { builder: 'Submit the permit', homeowner: 'The budget is set — the permit comes next', lender: 'Budget frozen; watch for the permit' },
  'Permitting / Smart Path': { builder: 'Run the Smart Path walk and request the draw for the passed work', homeowner: 'Inspections are passing', lender: 'Review the draw evidence', sub: 'Upload photos for your completed work' },
  Build: { builder: 'Book the first inspection', homeowner: 'Construction has started', lender: 'Day 0 — first draw follows the first passed inspection', sub: 'Check your work orders' },
  'Your Personal CFO': { builder: 'Keep building; next draw after the next inspection', homeowner: 'A draw was funded', lender: 'Watch the holdback' },
  'Warranty & Service': { builder: 'Hand over the Home Record', homeowner: 'You have the keys — report anything through Warranty', lender: 'Final 5% can release with the CO' },
  'Home Record': { builder: 'Home Record handed over; warranty runs from here', homeowner: 'Your Home Record is live — the final walk comes at about 11.5 months' },
};

export function mount(app: App) {
  app.post('/intake', 'public', (c) => {
    requireFields(c.body, ['kind', 'data']);
    if (!KINDS.includes(c.body.kind)) throw bad(`kind must be one of ${KINDS.join(', ')}`);
    if (typeof c.body.data !== 'object' || Array.isArray(c.body.data)) throw bad('data must be an object');
    const json = JSON.stringify(c.body.data);
    if (json.length > 8000) throw bad('data is too large (8 KB max)');
    const email = typeof c.body.email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.body.email) ? c.body.email.toLowerCase() : null;
    const id = newId('intake'); const claimToken = 'clm_' + randomBytes(16).toString('hex');
    run(c.db, 'INSERT INTO intake_records (id, claim_hash, kind, data_json, email, created_at) VALUES (?,?,?,?,?,?)', id, sha256(claimToken), c.body.kind, json, email, now());
    return { intakeId: id, claimToken, next: 'Keep this token in the page; send it when the visitor signs up or signs in.' };
  });
  app.post('/intake/:id/claim', 'any', (c) => {
    if (c.auth.isAdmin) throw bad('Intake belongs to a person');
    requireFields(c.body, ['claimToken']);
    const r = need(one(c.db, 'SELECT * FROM intake_records WHERE id = ?', c.params[0]), 'Intake');
    if (r.claim_hash !== sha256(String(c.body.claimToken))) throw new HttpError(404, 'Intake not found');
    if (r.claimed_by && r.claimed_by !== c.auth.accountId) throw new HttpError(409, 'Already claimed');
    run(c.db, 'UPDATE intake_records SET claimed_by = ?, claimed_at = ? WHERE id = ?', c.auth.accountId, now(), r.id);
    return { intakeId: r.id, kind: r.kind, data: JSON.parse(r.data_json) };
  });

  // The Welcome Hub after sign-in: my projects with my role and next step, what I typed before, my inbox count.
  app.get('/welcome', 'any', (c) => {
    const projects = projectsFor(c.db, c.auth).map(({ projectId, role }) => {
      const j = journey(c.db, projectId);
      return { projectId, role, stage: j.current, nextStep: NEXT[j.current]?.[role] ?? 'Open the project', journey: j.stops };
    });
    const intake = c.auth.isAdmin ? [] : all(c.db, 'SELECT id, kind, data_json, created_at FROM intake_records WHERE claimed_by = ? ORDER BY created_at DESC LIMIT 20', c.auth.accountId)
      .map((r) => ({ intakeId: r.id, kind: r.kind, data: JSON.parse(r.data_json), at: r.created_at }));
    const unread = c.auth.isAdmin ? 0 : one(c.db, 'SELECT COUNT(*) AS n FROM inbox WHERE account_id = ? AND read_at IS NULL', c.auth.accountId).n;
    // Live module 40's signed-in home intake (budget, funding, proof) — the Welcome Hub picks it up.
    const hi = c.auth.isAdmin ? null : one(c.db, 'SELECT updated_at FROM home_intakes WHERE account_id = ?', c.auth.accountId);
    const start = !projects.length ? (intake[0] ? `Pick up where you left off: your ${intake[0].kind} from the public page` : 'Start with Smart Land: check your lot') : null;
    return { projects, intake, homeIntake: hi ? { started: true, updatedAt: hi.updated_at, open: 'GET /home-intake' } : { started: false }, unread, start };
  });
}
