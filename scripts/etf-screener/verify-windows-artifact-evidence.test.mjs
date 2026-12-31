import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { sha256Hex } from './verify-windows-artifact-evidence.mjs';

const scriptPath = fileURLToPath(new URL('./verify-windows-artifact-evidence.mjs', import.meta.url));
const tempRoot = process.env.BATCH25_TMP ? path.resolve(process.env.BATCH25_TMP) : os.tmpdir();
const createdDirs = [];

const EXPECTED_SHA = '9dbcd105da1fbe1a057914a5ead5d6907d824f75';
const OTHER_SHA = '0'.repeat(40);

function makeTempDir(label) {
  fs.mkdirSync(tempRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tempRoot, `${label}-`));
  createdDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of createdDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a stored-only ZIP accepted by the verifier's zip reader. */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data);
    const checksum = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);

    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDirectory, eocd]);
}

function createFixture(dir, overrides = {}) {
  const {
    expectedSha = EXPECTED_SHA,
    metadataSha = expectedSha,
    embedSha = true,
    includeSetup = true,
    includeApp = true,
    digest = 'computed',
    runOverrides = {},
    windowsJobOverrides = {},
    artifactOverrides = {},
  } = overrides;

  const setupName = 'bundle/nsis/基金阶梯账本_0.3.0_x64-setup.exe';
  const appName = 'fund-boll-ledger.exe';
  const entries = [];
  if (includeSetup) {
    entries.push({
      name: setupName,
      data: Buffer.from(`setup-payload-${embedSha ? expectedSha : 'unbound'}`),
    });
  }
  if (includeApp) {
    entries.push({
      name: appName,
      data: Buffer.from(`app-payload-${embedSha ? expectedSha : 'unbound'}`),
    });
  }
  const zipBuffer = makeZip(entries);
  const zipPath = path.join(dir, 'fund-boll-ledger-windows-x64.zip');
  fs.writeFileSync(zipPath, zipBuffer);
  const zipSha256 = sha256Hex(zipBuffer);

  const artifact = {
    id: 18098272202,
    name: 'fund-boll-ledger-windows-x64',
    size_in_bytes: zipBuffer.length,
    digest: digest === 'computed' ? `sha256:${zipSha256}` : digest,
    expired: false,
    expires_at: '2027-01-11T23:52:19Z',
    workflow_run: {
      id: 52410722151,
      head_sha: metadataSha,
      head_branch: 'integrate/scan-cache-chain-20261228',
    },
    ...artifactOverrides,
  };

  const fixture = {
    run: {
      id: 52410722151,
      name: 'Native App Build (manual)',
      path: '.github/workflows/native-build.yml',
      event: 'pull_request',
      head_sha: metadataSha,
      head_branch: 'integrate/scan-cache-chain-20261228',
      status: 'completed',
      conclusion: 'success',
      html_url: 'https://github.com/just2512/fund-boll-ledger/actions/runs/52410722151',
      ...runOverrides,
    },
    jobs: [
      {
        id: 162121833563,
        name: 'Windows desktop installer',
        head_sha: metadataSha,
        status: 'completed',
        conclusion: 'success',
        ...windowsJobOverrides,
      },
      {
        id: 162121833179,
        name: 'Android ARM64 ephemeral-signed smoke APK (not upgradeable)',
        head_sha: metadataSha,
        status: 'completed',
        conclusion: 'success',
      },
      {
        id: 162121834968,
        name: 'Android ARM64 signed release (upgrade-compatible)',
        head_sha: metadataSha,
        status: 'completed',
        conclusion: 'skipped',
      },
    ],
    artifacts: [artifact],
    expected: { sourceSha: expectedSha },
    zip: 'fund-boll-ledger-windows-x64.zip',
  };

  const fixturePath = path.join(dir, 'fixture.json');
  fs.writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`);
  return { fixturePath, zipPath, zipBuffer, zipSha256, setupName, appName };
}

function runCli(args) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = null;
  }
  return {
    exitCode: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    report,
  };
}

function checkById(report, id) {
  return report.checks.find((check) => check.id === id);
}

describe('verify-windows-artifact-evidence', () => {
  it('PASSes a matching offline fixture, links zip/exe hashes, and keeps skipped jobs out of PASS', () => {
    const dir = makeTempDir('match');
    const { fixturePath, zipPath, zipSha256 } = createFixture(dir);
    const outPath = path.join(dir, 'evidence.json');

    const result = runCli([
      '--fixture', fixturePath,
      '--expected-sha', EXPECTED_SHA,
      '--out', outPath,
    ]);

    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    expect(result.report).not.toBeNull();
    expect(result.report.status).toBe('PASS');
    expect(result.report.exitCode).toBe(0);

    expect(checkById(result.report, 'run_head_sha').status).toBe('PASS');
    expect(checkById(result.report, 'workflow_identity').status).toBe('PASS');
    expect(checkById(result.report, 'run_state').status).toBe('PASS');
    expect(checkById(result.report, 'required_job_success').status).toBe('PASS');
    expect(checkById(result.report, 'artifact_digest_present').status).toBe('PASS');
    expect(checkById(result.report, 'artifact_size_matches_zip').status).toBe('PASS');
    expect(checkById(result.report, 'zip_sha256_matches_artifact_digest').status).toBe('PASS');
    expect(checkById(result.report, 'zip_sha256_matches_artifact_digest').computedZipSha256).toBe(zipSha256);
    expect(checkById(result.report, 'exe_present').status).toBe('PASS');
    expect(checkById(result.report, 'source_sha_to_binary_binding').status).toBe('PASS');

    expect(result.report.local.zip.sha256).toBe(zipSha256);
    expect(result.report.local.zip.path).toBe(zipPath);
    expect(result.report.local.exes.map((exe) => exe.kind).sort()).toEqual(['app', 'setup']);
    for (const exe of result.report.local.exes) {
      expect(exe.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(exe.sizeInBytes).toBeGreaterThan(0);
    }

    const signedRelease = result.report.jobs.find((job) => job.name === 'Android ARM64 signed release (upgrade-compatible)');
    expect(signedRelease.verdict).toBe('SKIPPED');
    expect(signedRelease.countedAsPass).toBe(false);
    expect(result.report.summary.skippedJobs).toContain('Android ARM64 signed release (upgrade-compatible)');
    expect(result.report.summary.passedJobs).not.toContain('Android ARM64 signed release (upgrade-compatible)');
    expect(result.report.summary.passedJobs).toContain('Windows desktop installer');
    expect(result.report.chain.map((link) => link.status).every((status) => status === 'PASS')).toBe(true);

    const written = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    expect(written.status).toBe('PASS');
    expect(written.local.zip.sha256).toBe(zipSha256);
    expect(written.sources.metadata).toBe(`fixture:${fixturePath}`);
  });

  it('FAILs when run head SHA does not match the expected source SHA', () => {
    const dir = makeTempDir('head-mismatch');
    const { fixturePath } = createFixture(dir, { metadataSha: OTHER_SHA });

    const result = runCli(['--fixture', fixturePath, '--expected-sha', EXPECTED_SHA]);

    expect(result.exitCode).toBe(1);
    expect(result.report.status).toBe('FAIL');
    expect(checkById(result.report, 'run_head_sha').status).toBe('FAIL');
    expect(checkById(result.report, 'run_head_sha').actualHeadSha).toBe(OTHER_SHA);
    expect(checkById(result.report, 'jobs_head_sha').status).toBe('FAIL');
    expect(checkById(result.report, 'artifact_run_binding').status).toBe('FAIL');
  });

  it('FAILs when the downloaded zip SHA256 does not match the artifact digest', () => {
    const dir = makeTempDir('digest-mismatch');
    const { fixturePath } = createFixture(dir, {
      artifactOverrides: { digest: `sha256:${'f'.repeat(64)}` },
    });

    const result = runCli(['--fixture', fixturePath, '--expected-sha', EXPECTED_SHA]);

    expect(result.exitCode).toBe(1);
    expect(result.report.status).toBe('FAIL');
    const digestCheck = checkById(result.report, 'zip_sha256_matches_artifact_digest');
    expect(digestCheck.status).toBe('FAIL');
    expect(digestCheck.expectedDigestHex).toBe('f'.repeat(64));
    expect(digestCheck.computedZipSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(digestCheck.computedZipSha256).not.toBe('f'.repeat(64));
  });

  it('marks MISSING (never PASS) when artifact digest is absent or an executable is missing', () => {
    const missingDigestDir = makeTempDir('missing-digest');
    const missingDigest = createFixture(missingDigestDir, {
      artifactOverrides: { digest: undefined },
    });
    const digestResult = runCli([
      '--fixture', missingDigest.fixturePath,
      '--expected-sha', EXPECTED_SHA,
    ]);

    expect(digestResult.exitCode).toBe(2);
    expect(digestResult.report.status).toBe('MISSING');
    expect(checkById(digestResult.report, 'artifact_digest_present').status).toBe('MISSING');
    expect(checkById(digestResult.report, 'zip_sha256_matches_artifact_digest').status).toBe('MISSING');
    expect(checkById(digestResult.report, 'zip_sha256_matches_artifact_digest').computedZipSha256).toBe(missingDigest.zipSha256);
    expect(digestResult.report.gaps.some((gap) => gap.id === 'artifact_digest_missing')).toBe(true);

    const missingExeDir = makeTempDir('missing-exe');
    const missingExe = createFixture(missingExeDir, { includeSetup: false });
    const exeResult = runCli([
      '--fixture', missingExe.fixturePath,
      '--expected-sha', EXPECTED_SHA,
    ]);

    expect(exeResult.exitCode).toBe(2);
    expect(exeResult.report.status).toBe('MISSING');
    const exeCheck = checkById(exeResult.report, 'exe_present');
    expect(exeCheck.status).toBe('MISSING');
    expect(exeCheck.requirements).toEqual({ setup: false, app: true });
    expect(exeResult.report.local.exes.map((exe) => exe.name)).toEqual([missingExe.appName]);
  });

  it('does not count a SKIPPED required job as PASS', () => {
    const dir = makeTempDir('skipped-job');
    const { fixturePath } = createFixture(dir, {
      windowsJobOverrides: { conclusion: 'skipped' },
    });

    const result = runCli(['--fixture', fixturePath, '--expected-sha', EXPECTED_SHA]);

    expect(result.exitCode).toBe(1);
    expect(result.report.status).toBe('FAIL');
    const requiredCheck = checkById(result.report, 'required_job_success');
    expect(requiredCheck.status).toBe('FAIL');
    expect(requiredCheck.verdict).toBe('SKIPPED');
    expect(requiredCheck.reason).toContain('SKIPPED is never counted as PASS');
    const windowsJob = result.report.jobs.find((job) => job.name === 'Windows desktop installer');
    expect(windowsJob.verdict).toBe('SKIPPED');
    expect(windowsJob.countedAsPass).toBe(false);
    expect(result.report.summary.passedJobs).not.toContain('Windows desktop installer');
    expect(result.report.summary.skippedJobs).toContain('Windows desktop installer');
  });

  it('reports UNKNOWN when the source-to-binary binding gap is unproven', () => {
    const dir = makeTempDir('unknown-binding');
    const { fixturePath } = createFixture(dir, { embedSha: false });

    const result = runCli(['--fixture', fixturePath, '--expected-sha', EXPECTED_SHA]);

    expect(result.exitCode).toBe(3);
    expect(result.report.status).toBe('UNKNOWN');
    expect(checkById(result.report, 'run_head_sha').status).toBe('PASS');
    expect(checkById(result.report, 'zip_sha256_matches_artifact_digest').status).toBe('PASS');
    expect(checkById(result.report, 'exe_present').status).toBe('PASS');
    expect(checkById(result.report, 'source_sha_to_binary_binding').status).toBe('UNKNOWN');
    expect(result.report.local.embeddedSourceSha.found).toBe(false);
    expect(result.report.gaps.some((gap) => gap.id === 'source_to_binary_provenance')).toBe(true);
  });

  it('handles local zip/directory input without metadata as MISSING, with computed hashes', () => {
    const dir = makeTempDir('local-only');
    const { zipPath, zipSha256, setupName, appName } = createFixture(dir);

    const zipResult = runCli(['--zip', zipPath, '--expected-sha', EXPECTED_SHA]);
    expect(zipResult.exitCode).toBe(2);
    expect(zipResult.report.status).toBe('MISSING');
    expect(checkById(zipResult.report, 'metadata_available').status).toBe('MISSING');
    expect(zipResult.report.local.zip.sha256).toBe(zipSha256);
    expect(zipResult.report.local.exes.map((exe) => exe.kind).sort()).toEqual(['app', 'setup']);

    const extractedDir = path.join(dir, 'extracted');
    fs.mkdirSync(path.join(extractedDir, 'bundle', 'nsis'), { recursive: true });
    fs.writeFileSync(path.join(extractedDir, ...setupName.split('/')), 'setup-payload');
    fs.writeFileSync(path.join(extractedDir, appName), `app-payload-${EXPECTED_SHA}`);
    const dirResult = runCli([
      '--artifact-dir', extractedDir,
      '--expected-sha', EXPECTED_SHA,
      '--fixture', path.join(dir, 'fixture.json'),
    ]);
    expect(dirResult.exitCode).toBe(2);
    expect(dirResult.report.status).toBe('MISSING');
    expect(checkById(dirResult.report, 'exe_present').status).toBe('PASS');
    expect(checkById(dirResult.report, 'zip_sha256_matches_artifact_digest').status).toBe('MISSING');
    expect(checkById(dirResult.report, 'source_sha_to_binary_binding').status).toBe('PASS');
  });
});
