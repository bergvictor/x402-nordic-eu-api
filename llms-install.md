# Cline / Automated MCP Installation Guide — x402-nordic-eu-api

This is a hosted remote **Streamable HTTP** MCP server. No local packages, build steps, or API keys are required.

1. Add the following entry to Cline's `cline_mcp_settings.json` under `mcpServers`:

```json
{
  "mcpServers": {
    "x402-nordic-eu-api": {
      "url": "https://x402-nordic-eu-api.levitinvlad.workers.dev/mcp",
      "type": "streamableHttp",
      "disabled": false,
      "autoApprove": ["service_info"]
    }
  }
}
```

2. Verify connectivity by calling the free `service_info` tool.
3. Paid tools (`search_eu_tenders`, `search_norway_companies`, `get_norway_company_profile`, `get_norway_company_financials`, `search_gleif_lei`) return standard HTTP 402 `PAYMENT-REQUIRED` headers for x402 Base Mainnet USDC (`$0.01–$0.02` per call).
