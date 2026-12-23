/**
 * x402 Base Mainnet USDC Pay-Per-Call middleware (EIP-3009 facilitator verify + settle).
 * Supports both x402 v1 (X-PAYMENT / JSON body) and v2 (PAYMENT-SIGNATURE / PAYMENT-REQUIRED header).
 * Fail-closed: never delivers paid data without facilitator /verify approval; never settles on upstream errors or 404s.
 */

function b64Encode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64DecodeJson(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const bin = atob(trimmed);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function buildPaymentRequirements({ resource, description, amountAtomic, payTo, network = 'eip155:8453', asset, outputSchema }) {
  return {
    scheme: 'exact',
    network,
    maxAmountRequired: String(amountAtomic),
    amount: String(amountAtomic),
    resource,
    description,
    mimeType: 'application/json',
    payTo,
    maxTimeoutSeconds: 60,
    asset,
    ...(outputSchema ? { outputSchema } : {}),
    extra: { name: 'USD Coin', version: '2' },
  };
}

export function paymentRequiredResponse(requirements) {
  const body = {
    x402Version: 2,
    error: 'Payment Required (Base Mainnet USDC via x402)',
    resource: {
      url: requirements.resource,
      description: requirements.description,
      mimeType: 'application/json',
      serviceName: 'EU Procurement, Norway Financials & Global LEI x402 API',
    },
    accepts: [requirements],
    ...(requirements.outputSchema
      ? {
          extensions: {
            bazaar: {
              info: {
                input: requirements.outputSchema.input,
                output: { type: 'json', example: requirements.outputSchema.example || { ok: true } },
              },
              schema: {
                type: 'object',
                properties: {
                  input: {
                    type: 'object',
                    properties: {
                      type: { type: 'string', const: 'http' },
                      method: { type: 'string', const: 'GET' },
                      queryParams: {
                        type: 'object',
                        properties: Object.fromEntries(
                          Object.entries(requirements.outputSchema.input?.queryParams || requirements.outputSchema.input?.pathParams || {}).map(
                            ([k, desc]) => [k, { type: String(desc).includes('integer') ? 'integer' : 'string', description: String(desc) }],
                          ),
                        ),
                      },
                    },
                  },
                  output: {
                    type: 'object',
                    properties: {
                      type: { type: 'string', const: 'json' },
                      example: requirements.outputSchema.output || { type: 'object' },
                    },
                  },
                },
              },
            },
          },
        }
      : {}),
  };
  return new Response(JSON.stringify(body, null, 2), {
    status: 402,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'PAYMENT-REQUIRED': b64Encode(body),
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
    },
  });
}

export async function handlePaidRequest({ request, env, routeSpec, handler, fetchImpl = fetch }) {
  const payTo = env.PAY_TO;
  const network = env.NETWORK || 'eip155:8453';
  const asset = env.USDC_ASSET || '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const facilitator = (env.FACILITATOR_URL || 'https://x402.org/facilitator').replace(/\/+$/, '');

  const requirements = buildPaymentRequirements({
    resource: request.url,
    description: routeSpec.description,
    amountAtomic: routeSpec.amountAtomic,
    payTo,
    network,
    asset,
    outputSchema: routeSpec.outputSchema,
  });

  const paymentHeader = request.headers.get('X-PAYMENT') || request.headers.get('PAYMENT-SIGNATURE');
  if (!paymentHeader) {
    return paymentRequiredResponse(requirements);
  }

  let paymentPayload;
  try {
    paymentPayload = b64DecodeJson(paymentHeader);
  } catch {
    return new Response(JSON.stringify({ error: 'Malformed X-PAYMENT / PAYMENT-SIGNATURE header' }), {
      status: 402,
      headers: { 'Content-Type': 'application/json', 'PAYMENT-REQUIRED': b64Encode({ x402Version: 1, accepts: [requirements] }) },
    });
  }

  const verifyBody = JSON.stringify({
    x402Version: paymentPayload.x402Version || 1,
    paymentPayload,
    paymentRequirements: requirements,
  });

  const verifyRes = await fetchImpl(`${facilitator}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: verifyBody,
  });
  const verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok || !verifyData.isValid) {
    return new Response(
      JSON.stringify({
        error: 'Payment verification failed',
        invalidReason: verifyData.invalidReason || `HTTP ${verifyRes.status}`,
        accepts: [requirements],
      }),
      { status: 402, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }

  // Execute data lookup BEFORE settling so callers are never charged for 400/404/upstream errors
  let data;
  try {
    data = await handler();
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message, charged: false }), {
      status: err.status || 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  if (data === null) {
    return new Response(JSON.stringify({ error: 'Resource not found', charged: false }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const settleRes = await fetchImpl(`${facilitator}/settle`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: verifyBody,
  });
  const settleData = await settleRes.json().catch(() => ({}));
  if (!settleRes.ok || settleData.success === false) {
    return new Response(
      JSON.stringify({ error: 'Payment settlement failed', detail: settleData.errorReason || `HTTP ${settleRes.status}` }),
      { status: 402, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
    );
  }

  const receipt = {
    success: true,
    transaction: settleData.transaction || settleData.txHash || null,
    network: settleData.network || network,
    payer: settleData.payer || verifyData.payer || null,
  };
  const encodedReceipt = b64Encode(receipt);

  return new Response(JSON.stringify(data, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-PAYMENT-RESPONSE': encodedReceipt,
      'PAYMENT-RESPONSE': encodedReceipt,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
    },
  });
}
