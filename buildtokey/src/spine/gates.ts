// The Seven Gates as assertions (Clean Flow, Miguel Dec 1 2026). Each gate is a
// function that FAILS LOUDLY — a thrown error with the gate's name — never a
// comment, never a silent default. The test suite (test/spine.test.ts) holds
// one test per gate; the runtime paths call the same functions.

import { createHash } from 'node:crypto';

export class GateError extends Error {
  readonly gate: string;
  constructor(gate: string, message: string) { super(`gate:${gate}: ${message}`); this.gate = gate; }
}

// Gate 1 — Lender channel OFF until Miguel opens it. The spine mirrors module
// 39's switch exactly (SMARTLEND_CHANNEL_ENABLED=1 is the only way open).
export const lenderChannelEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  String(env.SMARTLEND_CHANNEL_ENABLED ?? '0').trim() === '1';
export function gateLenderChannel(env: NodeJS.ProcessEnv = process.env): 'channel_disabled' | 'open' {
  return lenderChannelEnabled(env) ? 'open' : 'channel_disabled';
}

// Gate 2 — NO platform pricing. Any sq-ft math in the chains must use a number
// the USER supplied (the homeowner's own planning $/sq ft, or a builder price
// book line). If no user number exists, the code must refuse — never invent.
export function requireUserCostPerSqFt(costPerSqFtCents: number | null | undefined): number {
  if (costPerSqFtCents === null || costPerSqFtCents === undefined || !(costPerSqFtCents > 0)) {
    throw new GateError('no_platform_pricing', 'a cost per sq ft must come from the homeowner or the builder price book — the platform never supplies one');
  }
  return costPerSqFtCents;
}

// Gate 3 — Engineers' + manufacturers' sections (06-structure, 14-manufacturer)
// are written only by their own modules. The spine never writes there.
export function assertNotProtectedSection(moduleId: string) {
  if (moduleId === '06' || moduleId === '14') {
    throw new GateError('protected_section', `module ${moduleId} is written only by its own module — the spine keeps its hands off`);
  }
  return true;
}

// Gate 4 — The public first page is unchanged. A content hash of the rendered
// public home page; any drift fails the suite loudly until Miguel approves it.
// Re-locked Dec 2, 2026 under Miguel's direct order: front page rebrand to
// BuildToKey/BTK with the new-logo slot (zero Coastal Pointe / CPH wording).
// Re-locked again Dec 2, 2026 under Miguel's orders the same day: the official
// black-and-teal emblem in the header and hero (the living circle — Land,
// Lending, Design, Build, Warranty around the Brain) and the land-first band
// with the three doors on the front page.
// Re-locked again Dec 2, 2026 (~4:41 PM ET) under Miguel's direct order to
// finish the whole coding: the recorded v11 design — Dusty Blue #5E7183
// ground, #6E8296 panels, pale gold #E9D193 accents, Sora/Inter type, the
// circular Brain emblem with gold ring — applied across every public page
// and the signed-in portal. This hash locks the NEW design.
// Re-locked again Dec 2, 2026 (~4:55 PM ET) under Miguel's correction: the
// logo placed by the visual finish was NOT the one he approved. The approved
// logo is the v11 sample's own smooth canvas animation — the living Brain
// (the AI) in the center with BuildToKey at the center and all eight hubs
// orbiting it — NOT the brain-orbit-moving.gif, a choppy capture Miguel
// rejected. The hero now carries that canvas emblem; this hash locks it.
// Re-locked again Dec 2, 2026 (~5:07 PM ET) under Miguel's branding fixes:
// the header logo on every page links to the homepage, the wordmark's "Key"
// carries its own color (gold) again, and the "One transparency platform."
// line is set at the same size as the BuildToKey wordmark — in the header
// lockup and in the front-page hero headline.
// Re-locked again Dec 2, 2026 (~10:25 PM ET) under Miguel's direct order on
// the live call ("Do the same thing for the warranty"): the Warranty &
// Service tab, homepage tiles and Brain-emblem hub now point at the new
// standalone Warranty page (/warranty-service, module 44 desk) instead of
// the old generic /warranty area page — the same wiring fix as the CFO tab
// earlier tonight. Only the Warranty links changed on the home page.
// Re-locked again Dec 3, 2026 under Miguel's page-by-page build order (all
// pages done by Friday Dec 4): the Welcome Hub tab, homepage tile and
// Brain-emblem hub now point at the new standalone Welcome Hub page
// (/welcome — three doors, the entry flow's front desk, the hub's own
// admin back page) instead of the signed-in shell at /app. Only the
// Welcome Hub links changed on the home page.
// Re-locked again Dec 3, 2026 under Miguel's explicit ruling the same night
// (one of the five Smart Land decisions): the home page's Smart Land panel
// tile and the Brain-emblem Smart Land hub now open the standalone Smart
// Land page (/smart-land, module 60) instead of the /land tab page. The
// Smart Land TAB still opens /land, and nothing else on the home page moved.
export const PUBLIC_HOME_SHA256 = '4995d49e76b7252162b425a712f91380a4962ecbfc69f4537d2a4769972cb78c';
export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
export function assertPublicHomeUnchanged(html: string, expected: string = PUBLIC_HOME_SHA256) {
  if (sha256Hex(html) !== expected) throw new GateError('public_page_changed', 'the public first page rendered differently than the locked hash — Miguel approves public page changes, not the build');
  return true;
}

// Gate 5 — Issues Box (38) is held out of the live build.
export function assertIssuesBoxAbsent(moduleIds: readonly string[]) {
  if (moduleIds.some((m) => m === '38' || m.startsWith('38-'))) {
    throw new GateError('issues_box_held', 'module 38 (Issues Box) is held out of live by Miguel — it must not be in the module set');
  }
  return true;
}

// Receipts are PORTAL-ONLY (Miguel's ruling, Dec 1 9:44 PM): trade-message
// receipt state lives in the platform portal/outbox only — no SMS channel, no
// email channel — so everything stays in one record, in our storage. Any
// future messaging wiring must assert through this door.
export function assertReceiptChannel(channel: string): 'portal' {
  if (channel !== 'portal') throw new GateError('receipts_portal_only', `receipt channel '${channel}' is forbidden — receipts live in the portal only (Miguel, Dec 1 9:44 PM)`);
  return 'portal';
}

// Gate 6 — Regrid is Miguel's purchase decision. Without his token, national
// parcels answer "no source" — the spine reports the state, never fakes data.
export const regridEnabled = (env: NodeJS.ProcessEnv = process.env) => Boolean(env.REGRID_TOKEN && String(env.REGRID_TOKEN).trim());

// Gate 7 — Deploy guard: a candidate build that DROPS any live module fails
// loudly. Packages are reference snapshots; they never deploy over the live
// repo, and a module set missing a live module is exactly how that accident
// would look.
export function assertModuleSetComplete(presentIds: readonly string[], requiredIds: readonly string[]) {
  const missing = requiredIds.filter((id) => !presentIds.includes(id));
  if (missing.length) throw new GateError('deploy_guard', `module set is missing live modules: ${missing.join(', ')} — never deploy a package over the live repo`);
  return true;
}

// The live module id set (01–41 + the spine's 42). Gate 5 + Gate 7 read it.
export const LIVE_MODULE_IDS = [
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16',
  '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32',
  '33', '34', '35', '36', '37', '39', '40', '41', '42',
] as const;
