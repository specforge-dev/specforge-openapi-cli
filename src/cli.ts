import { readFile } from 'node:fs/promises';
import {
  detectSpecKind,
  diffContracts,
  formatDiffJson,
  formatDiffMarkdown,
  generateEndpointMock,
  parseSpec,
  resolveRef
} from '../../specforge-core/src/index.ts';
import type { JsonObject, JsonValue } from '../../specforge-core/src/index.ts';

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);

const HELP_TEXT = `specforge-cli v0.1.0 — Zero-dependency OpenAPI & JSON-Schema contract tool
https://specforge.dev

Usage:
  specforge diff <before> <after> [--format text|md|json] [--fail-on-breaking]
  specforge mock <spec> [--path /endpoint] [--method GET] [--status 200]
  specforge validate <spec>
  specforge --help | --version

Exit codes:
  0  Success (no blocking errors)
  1  Invalid arguments, parse failure, or broken $ref
  2  Breaking changes detected (when --fail-on-breaking is set)
`;

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function collectLocalRefs(value: JsonValue | undefined, refs: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectLocalRefs(item, refs);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === '$ref' && typeof v === 'string' && v.startsWith('#/')) {
      refs.add(v);
    } else {
      collectLocalRefs(v, refs);
    }
  }
}

function listOperations(doc: JsonObject): Array<{ path: string; method: string }> {
  const ops: Array<{ path: string; method: string }> = [];
  if (!doc.paths || typeof doc.paths !== 'object' || Array.isArray(doc.paths)) return ops;
  for (const [p, item] of Object.entries(doc.paths)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    for (const m of Object.keys(item)) {
      if (HTTP_METHODS.has(m.toLowerCase())) {
        ops.push({ path: p, method: m.toUpperCase() });
      }
    }
  }
  return ops;
}

export async function runCli(argv: string[]): Promise<CliResult> {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { exitCode: 0, stdout: HELP_TEXT, stderr: '' };
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    return { exitCode: 0, stdout: '0.1.0\n', stderr: '' };
  }

  const command = argv[0];
  const rest = argv.slice(1);

  try {
    if (command === 'diff') {
      const positional = rest.filter((a, i) => {
        if (a.startsWith('--')) return false;
        const prev = rest[i - 1];
        if (prev === '--format') return false;
        return true;
      });
      if (positional.length < 2) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: specforge diff <before> <after> [--format text|md|json] [--fail-on-breaking]\n'
        };
      }
      const [beforePath, afterPath] = positional;
      const format = (getFlagValue(rest, '--format') ?? 'text').toLowerCase();
      const failOnBreaking = rest.includes('--fail-on-breaking');

      const [beforeRaw, afterRaw] = await Promise.all([
        readFile(beforePath, 'utf8'),
        readFile(afterPath, 'utf8')
      ]);
      const report = diffContracts(parseSpec(beforeRaw), parseSpec(afterRaw));

      let stdout: string;
      if (format === 'json') {
        stdout = formatDiffJson(report) + '\n';
      } else if (format === 'md' || format === 'markdown') {
        stdout = formatDiffMarkdown(report) + '\n';
      } else {
        const lines = [
          `SpecForge Diff (${report.kind})`,
          `Breaking: ${report.summary.breaking} | Warnings: ${report.summary.warning} | Non-Breaking: ${report.summary.nonBreaking}`
        ];
        for (const ch of report.changes) {
          lines.push(`[${ch.severity.toUpperCase()}] ${ch.code} @ ${ch.location} — ${ch.message}`);
        }
        stdout = lines.join('\n') + '\n';
      }

      const exitCode = failOnBreaking && report.summary.hasBreakingChanges ? 2 : 0;
      return { exitCode, stdout, stderr: '' };
    }

    if (command === 'mock') {
      const specPath = rest.find((a, i) => {
        if (a.startsWith('--')) return false;
        const prev = rest[i - 1];
        return prev !== '--path' && prev !== '--method' && prev !== '--status';
      });
      if (!specPath) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: 'Usage: specforge mock <spec> [--path /endpoint] [--method GET] [--status 200]\n'
        };
      }
      const doc = parseSpec(await readFile(specPath, 'utf8'));
      const ops = listOperations(doc);
      if (ops.length === 0) {
        return { exitCode: 1, stdout: '', stderr: 'No OpenAPI operations found in spec.\n' };
      }
      const reqPath = getFlagValue(rest, '--path') ?? ops[0].path;
      const reqMethod = getFlagValue(rest, '--method') ?? ops[0].method;
      const reqStatus = getFlagValue(rest, '--status');

      const mock = generateEndpointMock(doc, reqPath, reqMethod, reqStatus);
      return { exitCode: 0, stdout: JSON.stringify(mock, null, 2) + '\n', stderr: '' };
    }

    if (command === 'validate') {
      const specPath = rest.find((a) => !a.startsWith('--'));
      if (!specPath) {
        return { exitCode: 1, stdout: '', stderr: 'Usage: specforge validate <spec>\n' };
      }
      const doc = parseSpec(await readFile(specPath, 'utf8'));
      const kind = detectSpecKind(doc);
      const ops = listOperations(doc);
      const refs = new Set<string>();
      collectLocalRefs(doc, refs);

      const brokenRefs: string[] = [];
      for (const ref of refs) {
        if (!resolveRef(doc, ref)) brokenRefs.push(ref);
      }

      if (brokenRefs.length > 0) {
        return {
          exitCode: 1,
          stdout: '',
          stderr: `INVALID (${kind}): ${brokenRefs.length} broken $ref(s):\n` + brokenRefs.map((r) => `  - ${r}`).join('\n') + '\n'
        };
      }

      return {
        exitCode: 0,
        stdout: `VALID (${kind}) — ${ops.length} operation(s), ${refs.size} local $ref(s) resolved cleanly.\n`,
        stderr: ''
      };
    }

    return {
      exitCode: 1,
      stdout: '',
      stderr: `Unknown command "${command}". Run "specforge --help" for usage.\n`
    };
  } catch (err) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: (err instanceof Error ? err.message : String(err)) + '\n'
    };
  }
}
