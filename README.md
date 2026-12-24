# EU Procurement, Norway Audited Financials & Global LEI — x402 + MCP API

Live, zero-proxy **Model Context Protocol (MCP)** and **x402 v2** pay-per-call **Base Mainnet (`eip155:8453`) USDC** server running on Cloudflare Workers. No account, API key, or subscription required. Fair billing: payments are never settled on `400`, `404`, or upstream errors.

- **Official MCP Registry:** `io.github.bergvictor/x402-nordic-eu-api`
- **Live Remote MCP (Streamable HTTP):** `https://x402-nordic-eu-api.levitinvlad.workers.dev/mcp`
- **Discovery:** `/.well-known/x402` · `/.well-known/agent-card.json` · `/openapi.json` · `/llms.txt`
- **Settlement Rail:** Base Mainnet USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) via PayAI + UltravioletaDAO failover facilitator

## Connect in Cline / Claude / Cursor / VS Code

Add this remote Streamable HTTP server to your MCP settings (`initialize`, `tools/list`, and `service_info` are free; paid tool calls use x402 Base Mainnet USDC):

```json
{
  "mcpServers": {
    "x402-nordic-eu-api": {
      "url": "https://x402-nordic-eu-api.levitinvlad.workers.dev/mcp",
      "type": "streamableHttp"
    }
  }
}
```

## Endpoints & MCP Tools

| MCP Tool / REST Endpoint | Price (Base USDC) | Upstream Official Source |
|---|---:|---|
| `service_info` / `GET /.well-known/x402` | Free | Machine-readable x402 & MCP discovery manifest |
| `search_eu_tenders` / `GET /v1/eu/tenders` | `$0.01` | EU TED v3 Public Procurement Notices |
| `search_norway_companies` / `GET /v1/norway/companies` | `$0.01` | Norway Brønnøysundregistrene (`Enhetsregisteret`) |
| `get_norway_company_profile` / `GET /v1/norway/company/{orgNumber}` | `$0.02` | Deep dossier: entity + audited accounts + CEO/board/auditor |
| `get_norway_company_financials` / `GET /v1/norway/company/{orgNumber}/financials` | `$0.01` | Audited annual financials (`Regnskapsregisteret`) |
| `search_gleif_lei` / `GET /v1/gleif/lei` | `$0.01` | Global Legal Entity Identifier Foundation (2.5M+ LEIs) |

## Test & Deploy

```bash
npm test
npx wrangler deploy
```
