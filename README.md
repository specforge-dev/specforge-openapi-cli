# specforge-cli (MIT)

Zero-dependency Node v22+ CLI for semantic OpenAPI & JSON-Schema breaking-change detection, `$ref` validation, and deterministic mock JSON generation.

- **Web Diff Studio (Zero Upload):** https://specforge.dev
- **VS Code & Open VSX Extension:** `SpecForge: OpenAPI Contract Diff & Mock Preview`
- **Enterprise CI & Dual-License:** https://specforge.dev/#pricing

## Quickstart

```bash
# Diff two YAML/JSON specs and fail CI on breaking changes
node bin/specforge.mjs diff main.yaml pr.yaml --format md --fail-on-breaking

# Preview deterministic endpoint mock JSON
node bin/specforge.mjs mock openapi.yaml --path /invoices --method GET

# Validate syntax and all local #/ $ref pointers
node bin/specforge.mjs validate openapi.yaml
```

## GitHub Actions CI Gate

```yaml
- name: SpecForge OpenAPI Breaking-Change Gate
  run: npx specforge-cli diff main.yaml openapi.yaml --format md --fail-on-breaking
```
