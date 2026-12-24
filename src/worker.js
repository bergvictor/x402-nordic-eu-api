/**
 * Cloudflare Worker: EU Tenders (TED v3) & Norway Official Company Financials (Brreg)
 * Monetized natively via x402 Pay-Per-Call Base Mainnet USDC + auto-indexable x402 Bazaar metadata.
 */

import {
  getNorwegianDeepProfile,
  getNorwegianFinancials,
  searchEuTenders,
  searchGleifLei,
  searchNorwegianCompanies,
} from './clients.js';
import { buildPaymentRequiredBody, handlePaidRequest, verifyAndExecutePaid } from './x402.js';

const SERVICE_TITLE = 'EU Procurement, Norway Financials & Global LEI x402 API';

const MCP_TOOLS = [
  {
    name: 'service_info',
    description: 'Free tool returning pricing, Base Mainnet USDC x402 payment details, and endpoint catalog.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'search_eu_tenders',
    description: 'Search live European public procurement tenders (EU TED v3). Paid: $0.01 Base USDC via x402.',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string' },
        country: { type: 'string', description: 'ISO-3 country code e.g. NOR, DEU' },
        cpv: { type: 'string' },
        publishedFrom: { type: 'string', description: 'YYYY-MM-DD' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: 'search_norway_companies',
    description: 'Search Norwegian official business registry (Brreg). Paid: $0.01 Base USDC via x402.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        nace: { type: 'string' },
        municipality: { type: 'string' },
        orgForm: { type: 'string' },
        minEmployees: { type: 'integer' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: 'get_norway_company_profile',
    description: 'Deep Norwegian company profile: entity + audited financials + CEO/board/auditor. Paid: $0.02 Base USDC via x402.',
    inputSchema: {
      type: 'object',
      required: ['orgNumber'],
      properties: { orgNumber: { type: 'string', pattern: '^[0-9]{9}$' } },
    },
  },
  {
    name: 'get_norway_company_financials',
    description: 'Latest audited annual financial statements from Norway Regnskapsregisteret. Paid: $0.01 Base USDC via x402.',
    inputSchema: {
      type: 'object',
      required: ['orgNumber'],
      properties: { orgNumber: { type: 'string', pattern: '^[0-9]{9}$' } },
    },
  },
  {
    name: 'search_gleif_lei',
    description: 'Search 2.5M+ global corporate Legal Entity Identifiers (GLEIF). Paid: $0.01 Base USDC via x402.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, country: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 25 } },
    },
  },
];

async function handleMcpRequest(request, env, origin, fetchImpl) {
  let msg;
  try {
    msg = await request.json();
  } catch {
    return jsonRes({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }, 400);
  }
  const id = msg?.id ?? null;
  const method = msg?.method;
  if (method === 'notifications/initialized') return new Response(null, { status: 202, headers: { 'Access-Control-Allow-Origin': '*' } });
  if (method === 'ping') return jsonRes({ jsonrpc: '2.0', id, result: {} });
  if (method === 'initialize') {
    return jsonRes({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'x402-nordic-eu-api', version: '1.2.0' },
      },
    });
  }
  if (method === 'tools/list') {
    return jsonRes({ jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
  }
  if (method === 'tools/call') {
    const name = msg?.params?.name;
    const args = msg?.params?.arguments || {};
    if (name === 'service_info') {
      return jsonRes({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(buildDiscovery(origin, env), null, 2) }] },
      });
    }
    const paymentRaw = msg?.params?._meta?.['x402/payment'] || request.headers.get('PAYMENT-SIGNATURE') || request.headers.get('X-PAYMENT');
    const dispatch = {
      search_eu_tenders: {
        routeSpec: ROUTES.euTenders,
        resourceUrl: `${origin}/v1/eu/tenders`,
        handler: async () => {
          const tenders = await searchEuTenders({ keyword: args.keyword || '', country: args.country || '', cpv: args.cpv || '', publishedFrom: args.publishedFrom || '', limit: Number(args.limit || 20) });
          return { count: tenders.length, tenders };
        },
      },
      search_norway_companies: {
        routeSpec: ROUTES.norwayCompanies,
        resourceUrl: `${origin}/v1/norway/companies`,
        handler: async () => {
          const companies = await searchNorwegianCompanies({ query: args.query || '', nace: args.nace || '', municipality: args.municipality || '', orgForm: args.orgForm || '', minEmployees: args.minEmployees ?? null, limit: Number(args.limit || 20) });
          return { count: companies.length, companies };
        },
      },
      get_norway_company_profile: {
        routeSpec: ROUTES.norwayDeepProfile,
        resourceUrl: `${origin}/v1/norway/company/${encodeURIComponent(String(args.orgNumber || '{orgNumber}'))}`,
        handler: () => {
          if (!/^\d{9}$/.test(String(args.orgNumber || ''))) { const e = new Error('orgNumber must be 9 digits'); e.status = 400; throw e; }
          return getNorwegianDeepProfile(String(args.orgNumber));
        },
      },
      get_norway_company_financials: {
        routeSpec: ROUTES.norwayFinancials,
        resourceUrl: `${origin}/v1/norway/company/${encodeURIComponent(String(args.orgNumber || '{orgNumber}'))}/financials`,
        handler: () => {
          if (!/^\d{9}$/.test(String(args.orgNumber || ''))) { const e = new Error('orgNumber must be 9 digits'); e.status = 400; throw e; }
          return getNorwegianFinancials(String(args.orgNumber));
        },
      },
      search_gleif_lei: {
        routeSpec: ROUTES.gleifLei,
        resourceUrl: `${origin}/v1/gleif/lei`,
        handler: async () => {
          const records = await searchGleifLei({ query: args.query || '', country: args.country || '', limit: Number(args.limit || 10) });
          return { count: records.length, records };
        },
      },
    }[name];
    if (!dispatch) {
      return jsonRes({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } }, 400);
    }
    const res = await verifyAndExecutePaid({ ...dispatch, paymentRaw, env, fetchImpl });
    if (!res.ok) {
      if (res.status === 402 && res.requirements) {
        const prBody = buildPaymentRequiredBody(res.requirements, SERVICE_TITLE);
        const prHeader = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(prBody))));
        return jsonRes({
          jsonrpc: '2.0',
          id,
          error: { code: 402, message: res.error || 'Payment Required (Base Mainnet USDC via x402)', data: prBody },
        }, 402, { 'PAYMENT-REQUIRED': prHeader });
      }
      return jsonRes({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: res.error, charged: false }) }] } });
    }
    return jsonRes({
      jsonrpc: '2.0',
      id,
      result: {
        _meta: { 'x402/payment-response': res.receipt },
        content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }],
      },
    });
  }
  return jsonRes({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, 404);
}

export const ROUTES = {
  euTenders: {
    path: '/v1/eu/tenders',
    priceUsd: '0.01',
    amountAtomic: '10000',
    description: 'Search live European public procurement tenders (EU TED v3) by keyword, ISO-3 country, CPV code, and publication date.',
    outputSchema: {
      input: { type: 'http', method: 'GET', queryParams: { keyword: 'string', country: 'string (ISO-3 e.g. NOR, DEU)', cpv: 'string', publishedFrom: 'YYYY-MM-DD', limit: 'integer (1-50)' } },
      output: { type: 'object', properties: { count: { type: 'integer' }, tenders: { type: 'array' } } },
    },
  },
  norwayCompanies: {
    path: '/v1/norway/companies',
    priceUsd: '0.01',
    amountAtomic: '10000',
    description: 'Search Norwegian official business registry (Brønnøysundregistrene) by name, NACE code, municipality, legal form, and employee count.',
    outputSchema: {
      input: { type: 'http', method: 'GET', queryParams: { query: 'string', nace: 'string', municipality: 'string', orgForm: 'string', minEmployees: 'integer', limit: 'integer (1-50)' } },
      output: { type: 'object', properties: { count: { type: 'integer' }, companies: { type: 'array' } } },
    },
  },
  norwayDeepProfile: {
    path: '/v1/norway/company/{orgNumber}',
    priceUsd: '0.02',
    amountAtomic: '20000',
    description: 'Deep Norwegian company intelligence: Enhetsregisteret entity + Regnskapsregisteret audited annual financials + Roller CEO/board/auditor.',
    outputSchema: {
      input: { type: 'http', method: 'GET', pathParams: { orgNumber: '9-digit Norwegian org number (e.g. 923609016)' } },
      output: { type: 'object', properties: { orgNumber: { type: 'string' }, name: { type: 'string' }, financials: { type: 'object' }, roles: { type: 'object' } } },
    },
  },
  norwayFinancials: {
    path: '/v1/norway/company/{orgNumber}/financials',
    priceUsd: '0.01',
    amountAtomic: '10000',
    description: 'Latest official audited annual financial statements (revenue, operating profit, equity, assets, debt) from Norway Regnskapsregisteret.',
    outputSchema: {
      input: { type: 'http', method: 'GET', pathParams: { orgNumber: '9-digit Norwegian org number' } },
      output: { type: 'object', properties: { orgNumber: { type: 'string' }, revenue: { type: 'number' }, operatingProfit: { type: 'number' } } },
    },
  },
  gleifLei: {
    path: '/v1/gleif/lei',
    priceUsd: '0.01',
    amountAtomic: '10000',
    description: 'Search 2.5M+ global corporate Legal Entity Identifiers (GLEIF LEI API) by company name and ISO-2 country for KYB/KYC compliance.',
    outputSchema: {
      input: { type: 'http', method: 'GET', queryParams: { query: 'string', country: 'ISO-2 e.g. NO, US, DE', limit: 'integer (1-25)' } },
      output: { type: 'object', properties: { count: { type: 'integer' }, records: { type: 'array' } } },
    },
  },
};

function jsonRes(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, X-PAYMENT, PAYMENT-SIGNATURE',
      'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
      ...extraHeaders,
    },
  });
}

function buildDiscovery(origin, env) {
  const payTo = env.PAY_TO;
  const network = env.NETWORK || 'base';
  const asset = env.USDC_ASSET || '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  return {
    name: 'EU Procurement & Norway Official Company Financials x402 API',
    version: '1.0.0',
    protocol: 'x402',
    network,
    asset,
    payTo,
    endpoints: Object.values(ROUTES).map((r) => ({
      url: `${origin}${r.path}`,
      method: 'GET',
      priceUsdc: r.priceUsd,
      amountAtomic: r.amountAtomic,
      description: r.description,
    })),
    docs: {
      openapi: `${origin}/openapi.json`,
      health: `${origin}/health`,
    },
  };
}

function buildOpenApi(origin, env) {
  const paths = {};
  const asset = env.USDC_ASSET || '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const network = env.NETWORK || 'eip155:8453';
  for (const r of Object.values(ROUTES)) {
    const parameters = [];
    const qParams = r.outputSchema?.input?.queryParams || {};
    for (const [name, desc] of Object.entries(qParams)) {
      parameters.push({ name, in: 'query', required: false, description: desc, schema: { type: desc.includes('integer') ? 'integer' : 'string' } });
    }
    const pParams = r.outputSchema?.input?.pathParams || {};
    for (const [name, desc] of Object.entries(pParams)) {
      parameters.push({ name, in: 'path', required: true, description: desc, example: '923609016', schema: { type: 'string', pattern: '^[0-9]{9}$', example: '923609016' } });
    }
    paths[r.path] = {
      get: {
        summary: r.description,
        description: `${r.description} Paid per call in Base Mainnet USDC via x402 (never settles on 404 or upstream errors).`,
        parameters,
        'x-payment-info': {
          price: { mode: 'fixed', amount: r.priceUsd, currency: 'USD' },
          protocols: [{ x402: { network, asset, payTo: env.PAY_TO } }],
        },
        responses: {
          200: { description: 'Structured JSON response', content: { 'application/json': { schema: r.outputSchema?.output || { type: 'object' } } } },
          402: { description: 'Payment Required (Base Mainnet USDC via x402)' },
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'EU Procurement, Norway Financials & Global LEI x402 API',
      version: '1.1.0',
      description: 'Official zero-proxy European public procurement tenders (TED Europa v3), Norwegian audited company accounts & board roles (Brønnøysundregistrene), and global corporate LEI verification (GLEIF) — monetized per call in Base Mainnet USDC via x402.',
      contact: {
        name: 'Victor Berg',
        url: 'https://github.com/bergvictor/x402-nordic-eu-api',
        email: 'bergvictor1999@gmail.com',
      },
      'x-guidance': 'Use /v1/eu/tenders for EU/Nordic public procurement opportunities, /v1/norway/companies and /v1/norway/company/{orgNumber} for Norwegian B2B due diligence and audited financials, and /v1/gleif/lei for global corporate LEI lookup. All paid routes return HTTP 402 with x402 v2 Base Mainnet USDC payment requirements and never charge on 404 or upstream errors.',
    },
    servers: [{ url: origin }],
    paths,
  };
}

export async function handleFetch(request, env, { fetchImpl = fetch } = {}) {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-PAYMENT, PAYMENT-SIGNATURE, Mcp-Session-Id',
      },
    });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/mcp' && request.method === 'POST') {
    return handleMcpRequest(request, env, url.origin, fetchImpl);
  }
  if (path === '/mcp' && request.method === 'GET') {
    return jsonRes({
      name: 'x402-nordic-eu-api',
      title: SERVICE_TITLE,
      version: '1.2.1',
      transport: 'streamable-http',
      endpoint: `${url.origin}/mcp`,
      registry: 'io.github.bergvictor/x402-nordic-eu-api',
      freeMethods: ['initialize', 'ping', 'tools/list', 'tools/call(service_info)'],
      tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
      x402: { network: env.NETWORK || 'eip155:8453', asset: env.USDC_ASSET, payTo: env.PAY_TO, facilitator: env.FACILITATOR_URL || 'https://facilitator.payai.network' },
    });
  }
  if (path === '/.well-known/x402') {
    return jsonRes({
      version: 1,
      resources: Object.values(ROUTES).map((r) => `${url.origin}${r.path}`),
    });
  }
  if (path === '/' || path === '/.well-known/x402.json') {
    return jsonRes(buildDiscovery(url.origin, env));
  }
  if (path === '/favicon.ico' || path === '/favicon.svg') {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0B1F3A"/><path d="M18 44V26l14-10 14 10v18H18z" fill="none" stroke="#38BDF8" stroke-width="4"/><rect x="24" y="32" width="4" height="8" fill="#FACC15"/><rect x="30" y="28" width="4" height="12" fill="#38BDF8"/><rect x="36" y="23" width="4" height="17" fill="#FFFFFF"/></svg>';
    return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' } });
  }
  if (path === '/health') {
    return jsonRes({ ok: true, service: 'x402-nordic-eu-api', network: env.NETWORK || 'eip155:8453', facilitator: env.FACILITATOR_URL || 'https://facilitator.payai.network', mcp: `${url.origin}/mcp` });
  }
  if (path === '/openapi.json') {
    return jsonRes(buildOpenApi(url.origin, env));
  }
  if (path === '/.well-known/agent-card.json' || path === '/.well-known/agent.json') {
    return jsonRes({
      name: SERVICE_TITLE,
      description: 'Pay-per-call Base Mainnet USDC API & Streamable HTTP MCP server via x402 for EU TED public tenders, Norway Brreg audited financials/roles, and GLEIF global LEI corporate verification.',
      url: url.origin,
      mcp: `${url.origin}/mcp`,
      version: '1.2.0',
      capabilities: { x402: true, mcp: true, network: env.NETWORK || 'eip155:8453', asset: env.USDC_ASSET, payTo: env.PAY_TO },
      skills: Object.values(ROUTES).map((r) => ({ id: r.path, name: r.path, description: r.description, priceUsdc: r.priceUsd })),
    });
  }
  if (path === '/llms.txt') {
    const lines = [
      `# ${SERVICE_TITLE}`,
      `Base URL: ${url.origin}`,
      `Payment Protocol: x402 v2 (HTTP 402, Base Mainnet USDC eip155:8453 to ${env.PAY_TO})`,
      `Streamable HTTP MCP: POST ${url.origin}/mcp (free initialize, tools/list, and service_info)`,
      `Discovery JSON: ${url.origin}/.well-known/x402 and ${url.origin}/.well-known/x402.json`,
      `OpenAPI 3.1: ${url.origin}/openapi.json`,
      '',
      '## Paid Endpoints (No API key or signup required — pay per call via x402)',
      ...Object.values(ROUTES).map((r) => `- GET ${url.origin}${r.path} (${r.priceUsd} USDC): ${r.description}`),
    ];
    return new Response(lines.join('\n') + '\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' } });
  }
  if (path === '/v1/gleif/lei') {
    return handlePaidRequest({
      request,
      env,
      routeSpec: ROUTES.gleifLei,
      fetchImpl,
      handler: async () => {
        const records = await searchGleifLei({
          query: url.searchParams.get('query') || '',
          country: url.searchParams.get('country') || '',
          limit: Number(url.searchParams.get('limit') || 10),
        });
        return { count: records.length, records };
      },
    });
  }

  if (path === '/v1/eu/tenders') {
    return handlePaidRequest({
      request,
      env,
      routeSpec: ROUTES.euTenders,
      fetchImpl,
      handler: async () => {
        const tenders = await searchEuTenders({
          keyword: url.searchParams.get('keyword') || '',
          country: url.searchParams.get('country') || '',
          cpv: url.searchParams.get('cpv') || '',
          publishedFrom: url.searchParams.get('publishedFrom') || '',
          limit: Number(url.searchParams.get('limit') || 20),
        });
        return { count: tenders.length, tenders };
      },
    });
  }

  if (path === '/v1/norway/companies') {
    return handlePaidRequest({
      request,
      env,
      routeSpec: ROUTES.norwayCompanies,
      fetchImpl,
      handler: async () => {
        const minEmp = url.searchParams.get('minEmployees');
        const companies = await searchNorwegianCompanies({
          query: url.searchParams.get('query') || '',
          nace: url.searchParams.get('nace') || '',
          municipality: url.searchParams.get('municipality') || '',
          orgForm: url.searchParams.get('orgForm') || '',
          minEmployees: minEmp !== null ? Number(minEmp) : null,
          limit: Number(url.searchParams.get('limit') || 20),
        });
        return { count: companies.length, companies };
      },
    });
  }

  const finMatch = path.match(/^\/v1\/norway\/company\/([^/]+)\/financials$/);
  if (finMatch) {
    const orgNumber = decodeURIComponent(finMatch[1]);
    return handlePaidRequest({
      request,
      env,
      routeSpec: ROUTES.norwayFinancials,
      fetchImpl,
      handler: () => {
        if (!/^\d{9}$/.test(orgNumber)) {
          const err = new Error('orgNumber must be a 9-digit Norwegian organization number (e.g. 923609016)');
          err.status = 400;
          throw err;
        }
        return getNorwegianFinancials(orgNumber);
      },
    });
  }

  const profMatch = path.match(/^\/v1\/norway\/company\/([^/]+)$/);
  if (profMatch) {
    const orgNumber = decodeURIComponent(profMatch[1]);
    return handlePaidRequest({
      request,
      env,
      routeSpec: ROUTES.norwayDeepProfile,
      fetchImpl,
      handler: () => {
        if (!/^\d{9}$/.test(orgNumber)) {
          const err = new Error('orgNumber must be a 9-digit Norwegian organization number (e.g. 923609016)');
          err.status = 400;
          throw err;
        }
        return getNorwegianDeepProfile(orgNumber);
      },
    });
  }

  return jsonRes({ error: 'Not found. Visit / or /.well-known/x402.json for available paid x402 endpoints.' }, 404);
}

export default {
  fetch(request, env) {
    return handleFetch(request, env);
  },
};
