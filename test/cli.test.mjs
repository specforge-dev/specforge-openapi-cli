import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runCli } from '../dist/cli.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.resolve(__dirname, '../bin/specforge.mjs');

test('specforge-cli diff, mock, validate, and help work cleanly', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'specforge-cli-'));
  try {
    const beforePath = path.join(tmp, 'before.yaml');
    const afterBreakingPath = path.join(tmp, 'after-breaking.yaml');
    const afterSafePath = path.join(tmp, 'after-safe.yaml');
    const brokenRefPath = path.join(tmp, 'broken-ref.yaml');

    await writeFile(
      beforePath,
      `openapi: "3.0.3"
paths:
  /items:
    get:
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                    format: uuid
                  title:
                    type: string
`,
      'utf8'
    );
    await writeFile(
      afterBreakingPath,
      `openapi: "3.0.3"
paths:
  /items:
    get:
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                    format: uuid
`,
      'utf8'
    );
    await writeFile(
      afterSafePath,
      `openapi: "3.0.3"
paths:
  /items:
    get:
      responses:
        "200":
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
                    format: uuid
                  title:
                    type: string
                  subtitle:
                    type: string
`,
      'utf8'
    );
    await writeFile(
      brokenRefPath,
      `openapi: "3.0.3"
paths:
  /oops:
    get:
      responses:
        "200":
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/MissingModel"
`,
      'utf8'
    );

    const help = await runCli(['--help']);
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /specforge diff/);

    const breakingMd = await runCli(['diff', beforePath, afterBreakingPath, '--format', 'md', '--fail-on-breaking']);
    assert.equal(breakingMd.exitCode, 2);
    assert.match(breakingMd.stdout, /RESPONSE_PROP_REMOVED/);

    const safeJson = await runCli(['diff', beforePath, afterSafePath, '--format', 'json', '--fail-on-breaking']);
    assert.equal(safeJson.exitCode, 0);
    assert.equal(JSON.parse(safeJson.stdout).summary.hasBreakingChanges, false);

    const mockRes = await runCli(['mock', beforePath]);
    assert.equal(mockRes.exitCode, 0);
    assert.equal(JSON.parse(mockRes.stdout).body.id, '550e8400-e29b-41d4-a716-446655440000');

    const validRes = await runCli(['validate', beforePath]);
    assert.equal(validRes.exitCode, 0);
    assert.match(validRes.stdout, /VALID \(openapi-3\.x\)/);

    const invalidRes = await runCli(['validate', brokenRefPath]);
    assert.equal(invalidRes.exitCode, 1);
    assert.match(invalidRes.stderr, /MissingModel/);

    // Verify real CLI binary execution
    const { stdout } = await execFileAsync(process.execPath, [binPath, '--version']);
    assert.equal(stdout.trim(), '0.1.0');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
