// Stage 3 for tests: a manufacturer lists real products, the builder calls them out, the
// energy pre-check runs on them, and the engineer seals civil, truss and energy.
type Call = (key: string | null, method: string, path: string, body?: unknown, raw?: any) => Promise<{ status: number; json: any }>;

export async function stage3(o: { call: Call; admin: string; owner: string; engKey: string; engId: string; pid: string; parcelId: string; tag: string }) {
  const ok = (r: { status: number; json: any }, m = '') => { if (r.status >= 300) throw new Error(`${m} ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
  const { call, admin, owner, engKey, engId, pid, tag } = o;
  const mk = ok(await call(admin, 'POST', '/admin/tenants', { name: `Window Co ${tag}`, kind: 'manufacturer', ownerEmail: `mk-${tag}@windows.demo` }));
  const MK = mk.owner.apiKey;
  ok(await call(MK, 'POST', '/consents', { consentKey: 'platform_terms', version: '2026-11-29' }));
  const prod = async (category: string, specs: any, extra: any = {}) => ok(await call(MK, 'POST', '/products', { category, name: `${category} ${tag}`, specs, ...extra }), category).id;
  const ids = {
    windows: await prod('windows', { uFactor: 0.32, shgc: 0.22 }, { lifeYears: 25, lifeSource: 'TEST maker spec', maintenance: [{ task: 'Re-caulk exterior', everyMonths: 36, service: 'maintenance_exterior' }] }),
    exterior_doors: await prod('exterior_doors', { uFactor: 0.30 }),
    wall_assembly: await prod('wall_assembly', { rValue: 15 }),
    ceiling_assembly: await prod('ceiling_assembly', { rValue: 38 }),
  };
  const muni = ok(await call(owner, 'GET', `/parcels/${o.parcelId}/intel`)).parcel.municipalityId;
  ok(await call(admin, 'POST', '/admin/energy-limits', { jurisdiction: muni, source: 'TEST limits (not code)', sourceAsOf: '2026-11-01',
    limits: { fenestrationMaxU: 0.40, fenestrationMaxShgc: 0.25, doorMaxU: 0.40, wallMinR: 13, ceilingMinR: 30 } }));
  for (const [category, productId] of Object.entries(ids)) ok(await call(owner, 'PUT', `/projects/${pid}/products`, { category, productId }));
  const energy = ok(await call(owner, 'POST', `/projects/${pid}/energy-check`, { windowAreaSqFt: 400, doorAreaSqFt: 60 }));
  if (!energy.pass) throw new Error('energy pre-check should pass: ' + JSON.stringify(energy.reasons));
  for (const discipline of ['civil', 'truss', 'energy']) {
    const r = ok(await call(owner, 'POST', `/projects/${pid}/seal-requests`, { discipline, engineerAccountId: engId }));
    const f = ok(await call(engKey, 'POST', '/files', undefined, { data: Buffer.from(`SEALED ${discipline} ${tag}`), type: 'application/pdf', headers: { 'x-file-name': `${discipline}.pdf` } }));
    ok(await call(engKey, 'POST', `/seal-requests/${r.id}/seal`, { licenseNumber: 'PE1', sealedSha256: f.sha256 }), discipline);
  }
  return { productIds: ids, manufacturer: mk, mkKey: MK, energy };
}
