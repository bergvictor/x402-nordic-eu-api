import test from 'node:test';
import assert from 'node:assert/strict';
import { handleFetch } from './src/worker.js';

const TEST_ENV = {
  NETWORK: 'eip155:8453',
  USDC_ASSET: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  PAY_TO: '0xb7101421A2275B6C6c19F4bB4513c348337bBdfa',
  FACILITATOR_URL: 'https://facilitator.example.test',
};

test('Discovery endpoints (/, /.well-known/x402.json, /.well-known/agent-card.json, /openapi.json, /llms.txt) return 200 without payment', async () => {
  for (const p of ['/', '/.well-known/x402.json', '/.well-known/agent-card.json', '/openapi.json', '/llms.txt', '/health']) {
    const res = await handleFetch(new Request(`https://api.example.workers.dev${p}`), TEST_ENV);
    assert.equal(res.status, 200, `Expected 200 for ${p}`);
  }
  const disc = await (await handleFetch(new Request('https://api.example.workers.dev/.well-known/x402.json'), TEST_ENV)).json();
  assert.equal(disc.payTo, TEST_ENV.PAY_TO);
  assert.equal(disc.endpoints.length, 5);
});

test('Unpaid request returns 402 with valid x402 JSON body + Base64 PAYMENT-REQUIRED header', async () => {
  for (const p of ['/v1/norway/company/923609016', '/v1/norway/company/%7BorgNumber%7D', '/v1/norway/company/%7BorgNumber%7D/financials']) {
    const r = await handleFetch(new Request(`https://api.example.workers.dev${p}`), TEST_ENV);
    assert.equal(r.status, 402, `Expected 402 for ${p}`);
  }
  const res = await handleFetch(new Request('https://api.example.workers.dev/v1/norway/company/923609016'), TEST_ENV);
  assert.equal(res.status, 402);
  assert.ok(res.headers.get('PAYMENT-REQUIRED'), 'Missing PAYMENT-REQUIRED header');
  const body = await res.json();
  assert.equal(body.x402Version, 2);
  assert.equal(body.accepts[0].network, 'eip155:8453');
  assert.equal(body.accepts[0].payTo, TEST_ENV.PAY_TO);
  assert.equal(body.accepts[0].maxAmountRequired, '20000');
  assert.ok(body.extensions?.bazaar?.info?.input);
});

test('Invalid facilitator signature is rejected fail-closed with 402 and never calls /settle', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ isValid: false, invalidReason: 'bad_sig' }), { status: 200 });
  };
  const header = btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'base', payload: {} }));
  const res = await handleFetch(
    new Request('https://api.example.workers.dev/v1/norway/company/923609016', { headers: { 'X-PAYMENT': header } }),
    TEST_ENV,
    { fetchImpl: mockFetch },
  );
  assert.equal(res.status, 402);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith('/verify'));
});

test('Valid x402 payment verifies, fetches live Equinor audited financials & roles, settles, and returns receipt header', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.endsWith('/verify')) return new Response(JSON.stringify({ isValid: true, payer: '0x1111' }), { status: 200 });
    if (url.endsWith('/settle')) return new Response(JSON.stringify({ success: true, txHash: '0xdeadbeef' }), { status: 200 });
    throw new Error(`Unexpected facilitator call: ${url}`);
  };
  const header = btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'base', payload: { sig: 'ok' } }));
  const res = await handleFetch(
    new Request('https://api.example.workers.dev/v1/norway/company/923609016', { headers: { 'X-PAYMENT': header } }),
    TEST_ENV,
    { fetchImpl: mockFetch },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(calls.map((u) => u.split('/').pop()), ['verify', 'settle']);
  const receipt = JSON.parse(atob(res.headers.get('X-PAYMENT-RESPONSE')));
  assert.equal(receipt.transaction, '0xdeadbeef');
  const data = await res.json();
  assert.equal(data.orgNumber, '923609016');
  assert.ok(data.name.includes('EQUINOR'));
  assert.ok(data.financials && data.financials.revenue > 0);
  assert.ok(data.roles && data.roles.ceo);
});

test('404 nonexistent org number never triggers /settle (fair billing)', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    if (url.endsWith('/verify')) return new Response(JSON.stringify({ isValid: true }), { status: 200 });
    throw new Error('Must NOT settle on 404');
  };
  const header = btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'base', payload: {} }));
  const res = await handleFetch(
    new Request('https://api.example.workers.dev/v1/norway/company/000000000', { headers: { 'X-PAYMENT': header } }),
    TEST_ENV,
    { fetchImpl: mockFetch },
  );
  assert.equal(res.status, 404);
  assert.deepEqual(calls.map((u) => u.split('/').pop()), ['verify']);
});

test('GLEIF LEI global endpoint verifies, settles, and returns live LEI records', async () => {
  const mockFetch = async (url) => {
    if (url.endsWith('/verify')) return new Response(JSON.stringify({ isValid: true }), { status: 200 });
    return new Response(JSON.stringify({ success: true, txHash: '0xgleif' }), { status: 200 });
  };
  const header = btoa(JSON.stringify({ x402Version: 1, scheme: 'exact', network: 'base', payload: {} }));
  const res = await handleFetch(
    new Request('https://api.example.workers.dev/v1/gleif/lei?query=Equinor&country=NO&limit=2', { headers: { 'X-PAYMENT': header } }),
    TEST_ENV,
    { fetchImpl: mockFetch },
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.count >= 1);
  assert.ok(data.records[0].lei);
});

test('Streamable HTTP /mcp + /.well-known/x402 + facilitator failover work cleanly', async () => {
  const wk = await (await handleFetch(new Request('https://api.example.workers.dev/.well-known/x402'), TEST_ENV)).json();
  assert.equal(wk.resources.length, 5);
  const ag = await handleFetch(new Request('https://api.example.workers.dev/.well-known/agent.json'), TEST_ENV);
  assert.equal(ag.status, 200);

  const listRes = await handleFetch(new Request('https://api.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), TEST_ENV);
  const listData = await listRes.json();
  assert.equal(listData.result.tools.length, 6);

  const unpaid = await handleFetch(new Request('https://api.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_gleif_lei', arguments: { query: 'Equinor' } } }),
  }), TEST_ENV);
  assert.equal(unpaid.status, 402);

  // Test primary facilitator 503 failover to secondary facilitator
  const failoverEnv = { ...TEST_ENV, FALLBACK_FACILITATOR_URL: 'https://fallback.example.test' };
  const used = [];
  const paidRes = await handleFetch(new Request('https://api.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'search_gleif_lei', arguments: { query: 'Equinor', limit: 1 }, _meta: { 'x402/payment': { x402Version: 2, payload: {} } } },
    }),
  }), failoverEnv, {
    fetchImpl: async (url) => {
      used.push(url);
      if (url.startsWith('https://facilitator.example.test')) return new Response('down', { status: 503 });
      if (url.endsWith('/verify')) return new Response(JSON.stringify({ isValid: true }), { status: 200 });
      return new Response(JSON.stringify({ success: true, txHash: '0xfallback' }), { status: 200 });
    },
  });
  assert.equal(paidRes.status, 200);
  assert.ok(used.some((u) => u.startsWith('https://fallback.example.test/settle')));
});
