/**
 * Official open government JSON API clients for Cloudflare Workers & Node 22+:
 * - EU TED v3 Public Procurement (api.ted.europa.eu/v3/notices/search)
 * - Norway Brønnøysundregistrene (Enhetsregisteret, Regnskapsregisteret, Roller)
 */

const UA = 'x402-Nordic-EU-API/1.0 (+https://github.com/bergvictor)';
const TED_URL = 'https://api.ted.europa.eu/v3/notices/search';
const BRREG_BASE = 'https://data.brreg.no';

const TED_FIELDS = [
  'publication-number',
  'publication-date',
  'notice-title',
  'buyer-name',
  'buyer-country',
  'classification-cpv',
  'deadline-receipt-tender-date-lot',
  'estimated-value-proc',
  'estimated-value-cur-proc',
];

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      'User-Agent': UA,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = (await res.text().catch(() => '')).slice(0, 250);
    throw new Error(`Upstream HTTP ${res.status}: ${txt}`);
  }
  return res.json();
}

function pickLocalized(val) {
  if (val == null) return null;
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return pickLocalized(val[0]);
  if (typeof val === 'object') {
    for (const lang of ['eng', 'nob', 'nor', 'swe', 'dan', 'deu', 'fra']) {
      if (val[lang]) return pickLocalized(val[lang]);
    }
    return pickLocalized(Object.values(val)[0]);
  }
  return String(val);
}

const firstVal = (v) => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

function sanitizeOrgNumber(raw) {
  const digits = String(raw || '').replace(/\s+/g, '');
  if (!/^\d{9}$/.test(digits)) {
    const err = new Error(`Invalid Norwegian organization number "${raw}": expected 9 digits.`);
    err.status = 400;
    throw err;
  }
  return digits;
}

export async function searchEuTenders({ keyword = '', country = '', cpv = '', publishedFrom = '', limit = 20 } = {}) {
  const capped = Math.max(1, Math.min(50, Number(limit) || 20));
  const fromDate = (publishedFrom || new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10)).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
    throw Object.assign(new Error('publishedFrom must be YYYY-MM-DD'), { status: 400 });
  }
  const clauses = [`publication-date >= ${fromDate.replace(/-/g, '')}`];

  if (country.trim()) {
    const c = country.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw Object.assign(new Error('country must be 3-letter ISO-3 (e.g. NOR, DEU)'), { status: 400 });
    clauses.push(`buyer-country = ${c}`);
  }
  if (cpv.trim()) {
    const digits = cpv.trim().replace(/[^0-9]/g, '');
    if (!digits) throw Object.assign(new Error('cpv must contain digits'), { status: 400 });
    clauses.push(`classification-cpv = ${digits}*`);
  }
  if (keyword.trim()) {
    const safe = keyword.trim().replace(/[^a-zA-Z0-9\u00C0-\u024F\s-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (safe) clauses.push(`FT ~ (${safe})`);
  }

  const data = await fetchJson(TED_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: clauses.join(' AND '), fields: TED_FIELDS, limit: capped }),
  });

  return (data?.notices || []).map((n) => {
    const pubNo = firstVal(n['publication-number']);
    const estRaw = firstVal(n['estimated-value-proc']);
    return {
      source: 'ted-europa-v3',
      publicationNumber: pubNo,
      title: pickLocalized(n['notice-title']),
      buyerName: pickLocalized(n['buyer-name']),
      country: firstVal(n['buyer-country']),
      publishedDate: firstVal(n['publication-date']),
      deadline: firstVal(n['deadline-receipt-tender-date-lot']),
      cpvCodes: Array.isArray(n['classification-cpv']) ? [...new Set(n['classification-cpv'])] : [],
      estimatedValue: estRaw != null && !Number.isNaN(Number(estRaw)) ? Number(estRaw) : null,
      currency: firstVal(n['estimated-value-cur-proc']),
      url: pubNo ? `https://ted.europa.eu/en/notice/${pubNo}/html` : null,
    };
  });
}

function normalizeBrregEntity(e) {
  if (!e) return null;
  const addr = e.forretningsadresse || e.postadresse || {};
  return {
    source: 'brreg-enhetsregisteret',
    orgNumber: e.organisasjonsnummer,
    name: e.navn,
    orgForm: e.organisasjonsform?.kode || null,
    naceCode: e.naeringskode1?.kode || null,
    naceDescription: e.naeringskode1?.beskrivelse || null,
    employees: typeof e.antallAnsatte === 'number' ? e.antallAnsatte : null,
    foundedDate: e.stiftelsesdato || null,
    website: e.hjemmeside || null,
    bankrupt: Boolean(e.konkurs),
    inLiquidation: Boolean(e.underAvvikling),
    municipality: addr.kommune || null,
    city: addr.poststed || null,
    country: addr.land || 'Norge',
    url: `https://virksomhet.brreg.no/nb/oppslag/enheter/${e.organisasjonsnummer}`,
  };
}

export async function searchNorwegianCompanies({ query = '', nace = '', municipality = '', orgForm = '', minEmployees = null, limit = 20 } = {}) {
  const capped = Math.max(1, Math.min(50, Number(limit) || 20));
  const params = new URLSearchParams({ size: String(capped), konkurs: 'false' });
  if (query.trim()) params.set('navn', query.trim());
  if (nace.trim()) params.set('naeringskode', nace.trim());
  if (municipality.trim()) params.set('kommunenummer', municipality.trim());
  if (orgForm.trim()) params.set('organisasjonsform', orgForm.trim().toUpperCase());
  if (minEmployees != null && Number(minEmployees) >= 0) params.set('fraAntallAnsatte', String(Math.floor(Number(minEmployees))));

  const data = await fetchJson(`${BRREG_BASE}/enhetsregisteret/api/enheter?${params.toString()}`);
  return (data?._embedded?.enheter || []).map(normalizeBrregEntity).filter(Boolean);
}

export async function getNorwegianFinancials(orgnr) {
  const clean = sanitizeOrgNumber(orgnr);
  const list = await fetchJson(`${BRREG_BASE}/regnskapsregisteret/regnskap/${clean}`);
  if (!Array.isArray(list) || list.length === 0) return null;
  const f = list.find((x) => x.regnskapstype === 'SELSKAP') || list[0];
  const res = f.resultatregnskapResultat || {};
  const drifts = res.driftsresultat || {};
  const inn = drifts.driftsinntekter || {};
  const balEq = f.egenkapitalGjeld || {};
  return {
    orgNumber: clean,
    statementType: f.regnskapstype || null,
    fiscalFrom: f.regnskapsperiode?.fraDato || null,
    fiscalTo: f.regnskapsperiode?.tilDato || null,
    currency: f.valuta || 'NOK',
    revenue: inn.sumDriftsinntekter ?? inn.salgsinntekter ?? null,
    operatingProfit: drifts.driftsresultat ?? null,
    netProfit: res.aarsresultat ?? null,
    totalAssets: f.eiendeler?.sumEiendeler ?? null,
    totalEquity: balEq.egenkapital?.sumEgenkapital ?? null,
    totalDebt: balEq.gjeldOversikt?.sumGjeld ?? null,
  };
}

export async function getNorwegianRoles(orgnr) {
  const clean = sanitizeOrgNumber(orgnr);
  const data = await fetchJson(`${BRREG_BASE}/enhetsregisteret/api/enheter/${clean}/roller`);
  if (!data?.rollegrupper) return null;
  let ceo = null, chair = null, auditor = null;
  const boardMembers = [];
  for (const grp of data.rollegrupper) {
    for (const r of grp.roller || []) {
      if (r.fratraadt || r.avregistrert) continue;
      const code = r.type?.kode;
      const person = r.person?.navn ? [r.person.navn.fornavn, r.person.navn.mellomnavn, r.person.navn.etternavn].filter(Boolean).join(' ') : null;
      const ent = Array.isArray(r.enhet?.navn) ? r.enhet.navn.join(' ') : (r.enhet?.navn || null);
      const display = person || ent;
      if (!display) continue;
      if (code === 'DAGL' && !ceo) ceo = display;
      else if (code === 'LEDE' && !chair) chair = display;
      else if ((code === 'MEDL' || code === 'NEST') && !boardMembers.includes(display)) boardMembers.push(display);
      else if (code === 'REVI' && !auditor) auditor = ent ? `${ent} (${r.enhet?.organisasjonsnummer || ''})`.trim() : display;
    }
  }
  return { orgNumber: clean, ceo, chair, boardMembers, auditor };
}

export async function searchGleifLei({ query = '', country = '', limit = 10 } = {}) {
  const capped = Math.max(1, Math.min(25, Number(limit) || 10));
  const params = new URLSearchParams({ 'page[size]': String(capped) });
  if (query.trim()) params.set('filter[fulltext]', query.trim());
  if (country.trim()) {
    const c = country.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(c)) throw Object.assign(new Error('country must be 2-letter ISO-2 (e.g. NO, US, DE)'), { status: 400 });
    params.set('filter[entity.legalAddress.country]', c);
  }
  const data = await fetchJson(`https://api.gleif.org/api/v1/lei-records?${params.toString()}`);
  return (data?.data || []).map((rec) => {
    const ent = rec.attributes?.entity || {};
    const reg = rec.attributes?.registration || {};
    return {
      source: 'gleif-lei-v1',
      lei: rec.id,
      legalName: ent.legalName?.name || null,
      status: ent.status || null,
      jurisdiction: ent.jurisdiction || null,
      country: ent.legalAddress?.country || null,
      city: ent.legalAddress?.city || null,
      registrationStatus: reg.status || null,
      nextRenewalDate: reg.nextRenewalDate || null,
      url: `https://search.gleif.org/#/record/${rec.id}`,
    };
  });
}

export async function getNorwegianDeepProfile(orgnr) {
  const clean = sanitizeOrgNumber(orgnr);
  const [entR, finR, rolR] = await Promise.allSettled([
    fetchJson(`${BRREG_BASE}/enhetsregisteret/api/enheter/${clean}`),
    getNorwegianFinancials(clean),
    getNorwegianRoles(clean),
  ]);
  const entity = entR.status === 'fulfilled' ? normalizeBrregEntity(entR.value) : null;
  if (!entity) return null;
  const financials = finR.status === 'fulfilled' ? finR.value : null;
  const roles = rolR.status === 'fulfilled' ? rolR.value : null;
  return { ...entity, source: 'brreg-deep-profile', financials, roles };
}
