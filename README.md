# specforge-openapi-cli (MIT)

Zero-dependency Node.js (`>=18`) CLI for semantic OpenAPI & JSON-Schema breaking-change detection, `$ref` validation, and deterministic mock JSON generation.

- **Web Diff Studio (Zero Upload):** https://specforge.dev
- **VS Code Marketplace:** https://marketplace.visualstudio.com/items?itemName=specforge.specforge-openapi-diff
- **Open VSX (Cursor / Windsurf / VSCodium):** https://open-vsx.org/extension/specforge/specforge-openapi-diff
- **SpecForge EdgeKit & Enterprise CI:** https://specforge.dev/#pricing

## Quickstart

```bash
# Diff two YAML/JSON specs and fail CI on breaking changes
npx specforge-openapi-cli diff main.yaml pr.yaml --format md --fail-on-breaking

# Preview deterministic endpoint mock JSON
npx specforge-openapi-cli mock openapi.yaml --path /invoices --method GET

# Validate syntax and all local #/ $ref pointers
npx specforge-openapi-cli validate openapi.yaml
```

## GitHub Actions CI Gate

```yaml
- name: SpecForge OpenAPI Breaking-Change Gate
  run: npx specforge-openapi-cli diff main.yaml openapi.yaml --format md --fail-on-breaking
```

## Local Development

```bash
npm test
```

## License

MIT © 2026 SpecForge
