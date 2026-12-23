# x402 EU Procurement & Norway Financials API (Cloudflare Workers)

Zero-proxy, pay-per-call **Base Mainnet USDC** API powered by Cloudflare Workers and the **x402 HTTP 402 protocol**, paying directly to `0xb7101421A2275B6C6c19F4bB4513c348337bBdfa`.

## Endpoints

| Endpoint | Price (Base USDC) | Description |
|---|---:|---|
| `GET /` & `GET /.well-known/x402.json` | Free | Machine-readable x402 Bazaar discovery manifest |
| `GET /openapi.json` | Free | OpenAPI 3.1 spec with `x-payment-info` |
| `GET /v1/eu/tenders` | `0.01 USDC` | Live EU TED v3 public procurement tenders |
| `GET /v1/norway/companies` | `0.01 USDC` | Norwegian Brønnøysundregistrene company search |
| `GET /v1/norway/company/{orgNumber}` | `0.02 USDC` | Deep dossier: entity + audited financials + CEO/board/auditor |
| `GET /v1/norway/company/{orgNumber}/financials` | `0.01 USDC` | Audited annual financial statements (`Regnskapsregisteret`) |

## One-Command Test & Deploy (Free Cloudflare Workers Tier)

```bash
npm test
npx wrangler login
npx wrangler deploy
```

Once deployed (`https://x402-nordic-eu-api.<your-subdomain>.workers.dev`), your endpoints automatically index on **x402 Bazaar** as soon as the first paid transaction settles via the x402 facilitator (`https://x402.org/facilitator`).
