#!/usr/bin/env node
/**
 * Verify Windows Tauri artifact evidence without trusting file names or sizes as
 * proof of source equivalence.
 *
 * Supported metadata sources:
 *   - live GitHub Actions metadata via `gh api` (`--repo`, `--run-id`)
 *   - offline fixture JSON produced from GitHub API responses (`--fixture`)
 *
 * Supported artifact inputs:
 *   - local artifact zip (`--zip`)
 *   - local extracted artifact directory (`--artifact-dir`)
 *   - live artifact download via `gh api` (`--download-dir`, requires live metadata)
 *
 * Exit codes: 0 PASS, 1 FAIL, 2 MISSING, 3 UNKNOWN, 4 usage error.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const EXIT_CODES = Object.freeze({
  PASS: 0,
  FAIL: 1,
  MISSING: 2,
  UNKNOWN: 3,
  USAGE: 4,
});

export const DEFAULT_EXPECTED = Object.freeze({
  repo: 'just2512/fund-boll-ledger',
  workflowName: 'Native App Build (manual)',
  workflowPath: '.github/workflows/native-build.yml',
  jobName: 'Windows desktop installer',
  artifactName: 'fund-boll-ledger-windows-x64',
  appExeName: 'fund-boll-ledger.exe',
});

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const SOURCE_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const DIGEST_PATTERN = /^sha256:([0-9a-f]{64})$/i;
const MAX_INFLATED_ENTRY_BYTES = 512 * 1024 * 1024;

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Minimal ZIP reader for the artifact zip layout used by actions/upload-artifact.
 * Supports stored (0) and deflate (8) entries; rejects ZIP64 rather than guessing.
 */
export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('ZIP input is empty or shorter than an end-of-central-directory record');
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP end-of-central-directory record not found');

  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported by this verifier');
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new Error('ZIP central directory extends beyond archive bounds');
  }

  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new Error(`ZIP central directory entry ${index} is malformed`);
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) throw new Error(`ZIP entry ${index} name exceeds archive bounds`);
    const name = buffer.subarray(nameStart, nameEnd).toString('utf8');
    cursor = nameEnd + extraLength + commentLength;

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`ZIP local header missing for entry: ${name}`);
    }
    if ((flags & 0x0001) !== 0) {
      throw new Error(`ZIP entry is encrypted and cannot be verified: ${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error(`ZIP entry data exceeds archive bounds: ${name}`);
    const compressed = buffer.subarray(dataStart, dataEnd);

    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = inflateRawSync(compressed, { maxOutputLength: MAX_INFLATED_ENTRY_BYTES });
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for entry: ${name}`);
    }
    if (data.length !== uncompressedSize) {
      throw new Error(`ZIP entry size mismatch for ${name}: expected ${uncompressedSize}, got ${data.length}`);
    }
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      sizeInBytes: data.length,
      sha256: sha256Hex(data),
      data,
    });
  }
  return entries;
}

function classifyExecutable(fileName, appExeName) {
  const base = path.basename(fileName);
  if (!/\.exe$/i.test(base)) return null;
  if (/(^|[-_.])setup\.exe$/i.test(base)) return 'setup';
  if (base.toLowerCase() === appExeName.toLowerCase()) return 'app';
  return 'other';
}

function containsSourceSha(data, sourceSha) {
  if (!sourceSha) return false;
  const lower = Buffer.from(sourceSha.toLowerCase(), 'utf8');
  const upper = Buffer.from(sourceSha.toUpperCase(), 'utf8');
  const lowerUtf16 = Buffer.from(sourceSha.toLowerCase(), 'utf16le');
  const upperUtf16 = Buffer.from(sourceSha.toUpperCase(), 'utf16le');
  return data.includes(lower) || data.includes(upper) || data.includes(lowerUtf16) || data.includes(upperUtf16);
}

function findEmbeddedSourceSha(entries, sourceSha) {
  if (!sourceSha) return { searched: false, found: null, matches: [] };
  const matches = entries
    .filter((entry) => containsSourceSha(entry.data, sourceSha))
    .map((entry) => ({ name: entry.name, sizeInBytes: entry.sizeInBytes, sha256: entry.sha256 }));
  return { searched: true, found: matches.length > 0, matches };
}

function listFilesRecursive(directory) {
  const files = [];
  for (const dirent of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, dirent.name);
    if (dirent.isDirectory()) {
      files.push(...listFilesRecursive(fullPath));
    } else if (dirent.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

/**
 * Inspect a local artifact zip or extracted artifact directory.
 * Returns hash facts only; it never infers source identity from names or sizes.
 */
export function inspectArtifact({ zipPath, artifactDir, expectedSourceSha, appExeName = DEFAULT_EXPECTED.appExeName }) {
  let entries;
  let zip = null;
  let mode;
  let rootPath;

  if (zipPath) {
    const buffer = fs.readFileSync(zipPath);
    entries = readZipEntries(buffer);
    zip = {
      path: path.resolve(zipPath),
      sizeInBytes: buffer.length,
      sha256: sha256Hex(buffer),
    };
    mode = 'zip';
    rootPath = path.resolve(zipPath);
  } else if (artifactDir) {
    rootPath = path.resolve(artifactDir);
    entries = listFilesRecursive(rootPath).map((filePath) => {
      const data = fs.readFileSync(filePath);
      const name = path.relative(rootPath, filePath).split(path.sep).join('/');
      return {
        name,
        method: null,
        compressedSize: data.length,
        uncompressedSize: data.length,
        sizeInBytes: data.length,
        sha256: sha256Hex(data),
        data,
      };
    });
    mode = 'directory';
  } else {
    return null;
  }

  const exes = entries
    .map((entry) => {
      const kind = classifyExecutable(entry.name, appExeName);
      if (!kind) return null;
      return { kind, name: entry.name, sizeInBytes: entry.sizeInBytes, sha256: entry.sha256 };
    })
    .filter(Boolean);
  const embeddedSourceSha = findEmbeddedSourceSha(entries, expectedSourceSha);

  return {
    mode,
    path: rootPath,
    zip,
    entries: entries.map((entry) => ({
      name: entry.name,
      method: entry.method,
      compressedSize: entry.compressedSize,
      sizeInBytes: entry.sizeInBytes,
      sha256: entry.sha256,
    })),
    exes,
    embeddedSourceSha,
  };
}

function parseNonNegativeInteger(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new Error(`${label} must be a non-negative integer`);
  return Number(text);
}

export function parseArgs(argv) {
  const options = {
    ...DEFAULT_EXPECTED,
    runId: null,
    expectedSha: null,
    zip: null,
    artifactDir: null,
    fixture: null,
    downloadDir: null,
    out: null,
    help: false,
  };
  const takesValue = new Map([
    ['--repo', 'repo'],
    ['--run-id', 'runId'],
    ['--expected-sha', 'expectedSha'],
    ['--workflow-name', 'workflowName'],
    ['--workflow-path', 'workflowPath'],
    ['--job-name', 'jobName'],
    ['--artifact-name', 'artifactName'],
    ['--app-exe-name', 'appExeName'],
    ['--zip', 'zip'],
    ['--artifact-dir', 'artifactDir'],
    ['--fixture', 'fixture'],
    ['--download-dir', 'downloadDir'],
    ['--out', 'out'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    const key = takesValue.get(arg);
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

function normalizeJobs(jobsPayload) {
  if (!jobsPayload) return null;
  if (Array.isArray(jobsPayload)) return jobsPayload;
  if (Array.isArray(jobsPayload.jobs)) return jobsPayload.jobs;
  return null;
}

function normalizeArtifacts(artifactsPayload) {
  if (!artifactsPayload) return null;
  if (Array.isArray(artifactsPayload)) return artifactsPayload;
  if (Array.isArray(artifactsPayload.artifacts)) return artifactsPayload.artifacts;
  return null;
}

export function loadFixtureMetadata(fixturePath) {
  const absolutePath = path.resolve(fixturePath);
  const raw = JSON.parse(fs.readFileSync(absolutePath, 'utf8'));
  return {
    run: raw.run ?? null,
    jobs: normalizeJobs(raw.jobs),
    artifacts: normalizeArtifacts(raw.artifacts),
    fixtureDir: path.dirname(absolutePath),
    fixtureExpected: raw.expected ?? {},
    fixtureZip: raw.zip ?? raw.artifactZip ?? null,
    fixtureArtifactDir: raw.artifactDir ?? null,
  };
}

function runGhApi(repo, endpoint) {
  const args = ['api', `repos/${repo}/${endpoint}`];
  return { command: `gh ${args.join(' ')}`, args };
}

export function fetchLiveMetadata({ repo, runId }) {
  const commands = [];
  const call = (endpoint) => {
    const { command, args } = runGhApi(repo, endpoint);
    commands.push(command);
    const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.error) throw new Error(`Failed to execute gh (${command}): ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`gh api failed (exit ${result.status}) for ${command}: ${(result.stderr || '').trim()}`);
    }
    try {
      return JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`gh api returned invalid JSON for ${command}: ${error.message}`);
    }
  };
  const run = call(`actions/runs/${runId}`);
  const jobsPayload = call(`actions/runs/${runId}/jobs?per_page=100`);
  const artifactsPayload = call(`actions/runs/${runId}/artifacts?per_page=100`);
  return {
    run,
    jobs: normalizeJobs(jobsPayload) ?? [],
    artifacts: normalizeArtifacts(artifactsPayload) ?? [],
    commands,
  };
}

export function downloadArtifactZip({ repo, artifact, downloadDir }) {
  if (!artifact?.id) throw new Error('Cannot download artifact without artifact id');
  const endpoint = `repos/${repo}/actions/artifacts/${artifact.id}/zip`;
  const command = `gh api ${endpoint}`;
  const directory = path.resolve(downloadDir);
  fs.mkdirSync(directory, { recursive: true });
  const destination = path.join(directory, `${artifact.name}.zip`);
  const result = spawnSync('gh', ['api', endpoint], {
    encoding: 'buffer',
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Failed to download artifact (${command}): ${result.error.message}`);
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : String(result.stderr || '');
    throw new Error(`Artifact download failed (exit ${result.status}) for ${command}: ${stderr.trim()}`);
  }
  if (!Buffer.isBuffer(result.stdout) || result.stdout.length === 0) {
    throw new Error(`Artifact download returned no bytes for ${command}`);
  }
  fs.writeFileSync(destination, result.stdout);
  return { path: destination, command };
}

function mapJobVerdict(job) {
  if (!job) return 'UNKNOWN';
  if (job.status !== 'completed') return 'UNKNOWN';
  if (job.conclusion === 'success') return 'PASS';
  if (job.conclusion === 'skipped') return 'SKIPPED';
  return 'FAIL';
}

export function aggregateStatus(checks) {
  if (checks.some((check) => check.status === 'FAIL')) return 'FAIL';
  if (checks.some((check) => check.status === 'MISSING')) return 'MISSING';
  if (checks.some((check) => check.status === 'UNKNOWN')) return 'UNKNOWN';
  return 'PASS';
}

/**
 * Build a structured verification report from metadata and local archive facts.
 * Pure with respect to inputs; performs no network access.
 */
export function buildReport({
  expected,
  metadata,
  metadataSource,
  metadataCommands = [],
  metadataError = null,
  artifactDownload = null,
  archive,
}) {
  const checks = [];
  const addCheck = (id, status, details = {}) => {
    checks.push({ id, status, ...details });
  };
  const run = metadata?.run ?? null;
  const jobs = metadata?.jobs ?? [];
  const artifacts = metadata?.artifacts ?? [];

  if (metadataError) {
    addCheck('metadata_available', 'MISSING', { reason: metadataError, source: metadataSource });
  } else if (!run || !metadata || !Array.isArray(metadata.jobs) || !Array.isArray(metadata.artifacts)) {
    addCheck('metadata_available', 'MISSING', {
      reason: 'Run/jobs/artifacts metadata is incomplete or not supplied',
      source: metadataSource,
    });
  } else {
    addCheck('metadata_available', 'PASS', { source: metadataSource });
  }

  if (!run) {
    addCheck('workflow_identity', 'MISSING', { reason: 'run metadata absent' });
    addCheck('run_head_sha', 'MISSING', { reason: 'run metadata absent', expectedSourceSha: expected.sourceSha });
    addCheck('run_state', 'MISSING', { reason: 'run metadata absent' });
  } else {
    const workflowMatch = run.name === expected.workflowName && run.path === expected.workflowPath;
    addCheck('workflow_identity', workflowMatch ? 'PASS' : 'FAIL', {
      expectedWorkflowName: expected.workflowName,
      actualWorkflowName: run.name ?? null,
      expectedWorkflowPath: expected.workflowPath,
      actualWorkflowPath: run.path ?? null,
      runId: run.id ?? null,
      runUrl: run.html_url ?? null,
      event: run.event ?? null,
    });

    addCheck('run_head_sha', run.head_sha === expected.sourceSha ? 'PASS' : 'FAIL', {
      expectedSourceSha: expected.sourceSha,
      actualHeadSha: run.head_sha ?? null,
      headBranch: run.head_branch ?? null,
    });

    if (expected.runId !== null && expected.runId !== undefined) {
      addCheck('run_id_matches', String(run.id) === String(expected.runId) ? 'PASS' : 'FAIL', {
        expectedRunId: String(expected.runId),
        actualRunId: run.id ?? null,
      });
    }

    const runStateOk = run.status === 'completed' && run.conclusion === 'success';
    addCheck('run_state', runStateOk ? 'PASS' : 'FAIL', {
      expected: { status: 'completed', conclusion: 'success' },
      actual: { status: run.status ?? null, conclusion: run.conclusion ?? null },
    });
  }

  const jobSummaries = jobs.map((job) => {
    const verdict = mapJobVerdict(job);
    return {
      id: job.id ?? null,
      name: job.name ?? null,
      headSha: job.head_sha ?? null,
      status: job.status ?? null,
      conclusion: job.conclusion ?? null,
      verdict,
      countedAsPass: verdict === 'PASS',
    };
  });
  const passedJobs = jobSummaries.filter((job) => job.verdict === 'PASS').map((job) => job.name);
  const skippedJobs = jobSummaries.filter((job) => job.verdict === 'SKIPPED').map((job) => job.name);
  const failedJobs = jobSummaries.filter((job) => job.verdict === 'FAIL').map((job) => job.name);
  const unknownJobs = jobSummaries.filter((job) => job.verdict === 'UNKNOWN').map((job) => job.name);

  if (jobs.length === 0) {
    addCheck('jobs_head_sha', 'MISSING', { reason: 'jobs metadata absent' });
    addCheck('required_job_success', 'MISSING', { reason: 'jobs metadata absent', expectedJobName: expected.jobName });
  } else {
    const mismatchedJobs = jobSummaries.filter((job) => job.headSha !== expected.sourceSha);
    addCheck('jobs_head_sha', mismatchedJobs.length === 0 ? 'PASS' : 'FAIL', {
      expectedSourceSha: expected.sourceSha,
      mismatchedJobs: mismatchedJobs.map((job) => ({ name: job.name, headSha: job.headSha })),
      jobCount: jobs.length,
    });

    const requiredJob = jobSummaries.find((job) => job.name === expected.jobName) ?? null;
    if (!requiredJob) {
      addCheck('required_job_success', 'MISSING', {
        expectedJobName: expected.jobName,
        availableJobs: jobSummaries.map((job) => ({ name: job.name, verdict: job.verdict })),
      });
    } else {
      addCheck('required_job_success', requiredJob.verdict === 'PASS' ? 'PASS' : 'FAIL', {
        jobName: requiredJob.name,
        jobId: requiredJob.id,
        jobStatus: requiredJob.status,
        conclusion: requiredJob.conclusion,
        verdict: requiredJob.verdict,
        reason: requiredJob.verdict === 'SKIPPED'
          ? 'Required job was SKIPPED; SKIPPED is never counted as PASS'
          : requiredJob.verdict === 'PASS'
            ? 'Required job completed successfully'
            : `Required job verdict is ${requiredJob.verdict}`,
      });
    }

    const skippedAsPass = jobSummaries.filter((job) => job.verdict === 'SKIPPED' && job.countedAsPass);
    addCheck('skipped_jobs_not_counted_as_pass', skippedAsPass.length === 0 ? 'PASS' : 'FAIL', {
      skippedJobs,
      passedJobs,
      rule: 'SKIPPED jobs are reported as SKIPPED and never included in passedJobs or counted as PASS',
    });
  }

  const artifactsList = Array.isArray(artifacts) ? artifacts : [];
  const artifact = artifactsList.find((candidate) => candidate?.name === expected.artifactName) ?? null;

  if (!artifact) {
    addCheck('artifact_present', 'MISSING', {
      expectedArtifactName: expected.artifactName,
      availableArtifacts: artifactsList.map((candidate) => ({
        name: candidate?.name ?? null,
        id: candidate?.id ?? null,
      })),
    });
  } else {
    addCheck('artifact_present', 'PASS', {
      artifactId: artifact.id ?? null,
      artifactName: artifact.name ?? null,
    });
    addCheck('artifact_name', artifact.name === expected.artifactName ? 'PASS' : 'FAIL', {
      expectedArtifactName: expected.artifactName,
      actualArtifactName: artifact.name ?? null,
    });

    const expectedRunId = run?.id ?? expected.runId;
    const artifactRun = artifact.workflow_run ?? {};
    const bindingOk = String(artifactRun.id) === String(expectedRunId) &&
      artifactRun.head_sha === expected.sourceSha;
    addCheck('artifact_run_binding', bindingOk ? 'PASS' : 'FAIL', {
      expectedRunId: expectedRunId === undefined ? null : String(expectedRunId),
      actualRunId: artifactRun.id === undefined ? null : String(artifactRun.id),
      expectedSourceSha: expected.sourceSha,
      actualWorkflowRunHeadSha: artifactRun.head_sha ?? null,
      actualWorkflowRunHeadBranch: artifactRun.head_branch ?? null,
    });

    addCheck('artifact_not_expired', artifact.expired === false ? 'PASS' : (artifact.expired === true ? 'MISSING' : 'UNKNOWN'), {
      expired: artifact.expired ?? null,
      expiresAt: artifact.expires_at ?? null,
      reason: artifact.expired === false
        ? 'Artifact is not expired at metadata read time'
        : 'Artifact is expired or expiry state is unavailable',
    });

    const digest = typeof artifact.digest === 'string' ? artifact.digest : null;
    if (!digest) {
      addCheck('artifact_digest_present', 'MISSING', {
        artifactId: artifact.id ?? null,
        artifactName: artifact.name ?? null,
        reason: 'GitHub artifact metadata has no digest field; zip bytes cannot be cryptographically tied to the artifact record',
      });
    } else if (!DIGEST_PATTERN.test(digest)) {
      addCheck('artifact_digest_present', 'FAIL', {
        artifactDigest: digest,
        reason: 'Artifact digest is not in sha256:<64 hex> format',
      });
    } else {
      addCheck('artifact_digest_present', 'PASS', { artifactDigest: digest });
    }
  }

  if (!archive) {
    addCheck('artifact_size_matches_zip', 'MISSING', { reason: 'No local artifact zip supplied; metadata-only verification' });
    addCheck('zip_sha256_matches_artifact_digest', 'MISSING', { reason: 'No local artifact zip supplied; metadata-only verification' });
    addCheck('exe_present', 'MISSING', { reason: 'No local artifact zip or directory supplied' });
    addCheck('source_sha_to_binary_binding', 'MISSING', { reason: 'No local executable supplied for source SHA inspection' });
  } else if (archive.mode === 'directory') {
    addCheck('artifact_size_matches_zip', 'MISSING', {
      reason: 'Directory input has no artifact zip bytes; zip size cannot be compared to artifact metadata',
    });
    addCheck('zip_sha256_matches_artifact_digest', 'MISSING', {
      reason: 'Directory input has no artifact zip bytes; zip SHA256 cannot be compared to artifact digest',
      extractedFileCount: archive.entries.length,
    });
    const hasSetup = archive.exes.some((exe) => exe.kind === 'setup');
    const hasApp = archive.exes.some((exe) => exe.kind === 'app');
    addCheck('exe_present', hasSetup && hasApp ? 'PASS' : 'MISSING', {
      requirements: { setup: hasSetup, app: hasApp },
      expectedAppExeName: expected.appExeName,
      found: archive.exes,
    });
    if (!expected.sourceSha) {
      addCheck('source_sha_to_binary_binding', 'MISSING', { reason: 'Expected source SHA absent' });
    } else if (archive.embeddedSourceSha.found) {
      addCheck('source_sha_to_binary_binding', 'PASS', {
        method: 'Exact source SHA found in artifact bytes (UTF-8 or UTF-16LE)',
        matches: archive.embeddedSourceSha.matches,
      });
    } else {
      addCheck('source_sha_to_binary_binding', 'UNKNOWN', {
        method: 'Searched artifact bytes for exact source SHA (UTF-8 / UTF-16LE)',
        expectedSourceSha: expected.sourceSha,
        found: false,
        reason: 'No embedded source SHA, reproducible-build proof, or provenance attestation; directory mode also lacks artifact digest linking',
      });
    }
  } else {
    const zip = archive.zip;
    const artifactSize = artifact?.size_in_bytes;
    if (artifactSize === undefined || artifactSize === null) {
      addCheck('artifact_size_matches_zip', 'MISSING', {
        reason: 'Artifact metadata size_in_bytes absent',
        computedZipSizeInBytes: zip.sizeInBytes,
      });
    } else {
      addCheck('artifact_size_matches_zip', artifactSize === zip.sizeInBytes ? 'PASS' : 'FAIL', {
        expectedSizeInBytes: artifactSize,
        actualComputedZipSizeInBytes: zip.sizeInBytes,
      });
    }

    const digest = typeof artifact?.digest === 'string' ? artifact.digest : null;
    if (!digest) {
      addCheck('zip_sha256_matches_artifact_digest', 'MISSING', {
        reason: 'Artifact digest absent; computed zip SHA256 is recorded but cannot be compared to registry metadata',
        computedZipSha256: zip.sha256,
      });
    } else if (!DIGEST_PATTERN.test(digest)) {
      addCheck('zip_sha256_matches_artifact_digest', 'FAIL', {
        reason: 'Artifact digest is malformed',
        artifactDigest: digest,
        computedZipSha256: zip.sha256,
      });
    } else {
      const expectedDigestHex = digest.match(DIGEST_PATTERN)[1].toLowerCase();
      const match = expectedDigestHex === zip.sha256.toLowerCase();
      addCheck('zip_sha256_matches_artifact_digest', match ? 'PASS' : 'FAIL', {
        artifactDigest: digest,
        expectedDigestHex,
        computedZipSha256: zip.sha256,
        computedZipSizeInBytes: zip.sizeInBytes,
        zipPath: zip.path,
      });
    }

    const hasSetup = archive.exes.some((exe) => exe.kind === 'setup');
    const hasApp = archive.exes.some((exe) => exe.kind === 'app');
    addCheck('exe_present', hasSetup && hasApp ? 'PASS' : 'MISSING', {
      requirements: { setup: hasSetup, app: hasApp },
      expectedAppExeName: expected.appExeName,
      found: archive.exes,
    });

    if (!expected.sourceSha) {
      addCheck('source_sha_to_binary_binding', 'MISSING', { reason: 'Expected source SHA absent' });
    } else if (archive.embeddedSourceSha.found) {
      addCheck('source_sha_to_binary_binding', 'PASS', {
        method: 'Exact source SHA found in artifact bytes (UTF-8 or UTF-16LE)',
        matches: archive.embeddedSourceSha.matches,
      });
    } else {
      addCheck('source_sha_to_binary_binding', 'UNKNOWN', {
        method: 'Searched artifact entries for exact source SHA (UTF-8 / UTF-16LE)',
        expectedSourceSha: expected.sourceSha,
        found: false,
        reason: 'No embedded source SHA, reproducible-build proof, or provenance attestation. GitHub run/artifact metadata ties the run head_sha to the uploaded artifact digest, but does not independently prove the executable was built from that exact source.',
      });
    }
  }

  const byId = new Map(checks.map((check) => [check.id, check]));
  const status = aggregateStatus(checks);
  const chain = [
    {
      link: 'source_sha -> run_head_sha',
      status: byId.get('run_head_sha')?.status ?? 'MISSING',
      basis: 'GitHub Actions run head_sha compared to expected source SHA',
    },
    {
      link: 'run -> artifact_metadata',
      status: byId.get('artifact_run_binding')?.status ?? 'MISSING',
      basis: 'Artifact workflow_run.id/head_sha compared to run and expected source SHA',
    },
    {
      link: 'artifact_digest -> downloaded_zip_sha256',
      status: byId.get('zip_sha256_matches_artifact_digest')?.status ?? 'MISSING',
      basis: 'SHA256 of downloaded artifact zip compared to GitHub artifact digest',
    },
    {
      link: 'downloaded_zip -> extracted_exe_sha256',
      status: archive?.zip && archive.exes.length > 0 ? 'PASS' : (archive ? 'MISSING' : 'MISSING'),
      basis: 'SHA256 computed directly from executable bytes extracted from the hashed zip',
    },
    {
      link: 'exe -> source_sha_provenance',
      status: byId.get('source_sha_to_binary_binding')?.status ?? 'MISSING',
      basis: 'Embedded source SHA / reproducible build / provenance attestation check',
    },
  ];

  const gaps = [];
  if (byId.get('source_sha_to_binary_binding')?.status === 'UNKNOWN') {
    gaps.push({
      id: 'source_to_binary_provenance',
      status: 'UNKNOWN',
      detail: 'No embedded source SHA, reproducible-build proof, or GitHub artifact provenance attestation was present; source-to-binary equivalence cannot be independently verified.',
    });
  }
  if (byId.get('artifact_digest_present')?.status === 'MISSING') {
    gaps.push({
      id: 'artifact_digest_missing',
      status: 'MISSING',
      detail: 'GitHub artifact metadata had no digest; zip bytes cannot be tied to artifact metadata.',
    });
  }
  if (byId.get('zip_sha256_matches_artifact_digest')?.status === 'MISSING') {
    gaps.push({
      id: 'zip_bytes_not_supplied_or_not_hash_linked',
      status: 'MISSING',
      detail: byId.get('zip_sha256_matches_artifact_digest')?.reason ?? 'No local zip bytes were verified against the artifact digest.',
    });
  }
  if (skippedJobs.length > 0) {
    gaps.push({
      id: 'skipped_jobs',
      status: 'SKIPPED',
      detail: `Skipped jobs are recorded separately and are never counted as PASS: ${skippedJobs.join(', ')}`,
    });
  }

  return {
    schemaVersion: 1,
    tool: 'verify-windows-artifact-evidence',
    generatedAt: new Date().toISOString(),
    status,
    exitCode: EXIT_CODES[status],
    expected,
    sources: {
      metadata: metadataSource,
      commands: metadataCommands,
      artifactDownload,
      archivePath: archive?.path ?? null,
    },
    run: run
      ? {
          id: run.id ?? null,
          name: run.name ?? null,
          path: run.path ?? null,
          event: run.event ?? null,
          headSha: run.head_sha ?? null,
          headBranch: run.head_branch ?? null,
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
          htmlUrl: run.html_url ?? null,
        }
      : null,
    jobs: jobSummaries,
    artifact: artifact
      ? {
          id: artifact.id ?? null,
          name: artifact.name ?? null,
          sizeInBytes: artifact.size_in_bytes ?? null,
          digest: artifact.digest ?? null,
          expired: artifact.expired ?? null,
          expiresAt: artifact.expires_at ?? null,
          createdAt: artifact.created_at ?? null,
          workflowRun: artifact.workflow_run ?? null,
        }
      : null,
    local: archive
      ? {
          mode: archive.mode,
          path: archive.path,
          zip: archive.zip,
          entries: archive.entries,
          exes: archive.exes,
          embeddedSourceSha: archive.embeddedSourceSha,
        }
      : null,
    checks,
    chain,
    summary: {
      passedJobs,
      skippedJobs,
      failedJobs,
      unknownJobs,
    },
    gaps,
  };
}

const USAGE = `Usage:
  node scripts/etf-screener/verify-windows-artifact-evidence.mjs \\
    --repo just2512/fund-boll-ledger --run-id <runId> --expected-sha <40-hex-sha> \\
    (--zip <artifact.zip> | --artifact-dir <extracted-dir> | --download-dir <dir> | --fixture <fixture.json>) \\
    [--workflow-name "..."] [--workflow-path "..."] [--job-name "..."] \\
    [--artifact-name "..."] [--app-exe-name "..."] [--out <evidence.json>]

Offline fixture mode:
  --fixture <fixture.json> --expected-sha <40-hex-sha> --zip <artifact.zip>
  fixture JSON shape: { run, jobs, artifacts, expected?: { sourceSha }, zip? }

Exit codes: 0 PASS, 1 FAIL, 2 MISSING, 3 UNKNOWN, 4 usage error.`;

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Usage error: ${error.message}\n\n${USAGE}`);
    process.exitCode = EXIT_CODES.USAGE;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  let fixture = null;
  let metadata = null;
  let metadataSource = 'local-only';
  let metadataCommands = [];
  let metadataError = null;
  let artifactDownload = null;
  let archive = null;

  try {
    if (options.fixture) {
      fixture = loadFixtureMetadata(options.fixture);
      metadata = {
        run: fixture.run,
        jobs: fixture.jobs,
        artifacts: fixture.artifacts,
      };
      metadataSource = `fixture:${path.resolve(options.fixture)}`;
    }

    const expectedSha = options.expectedSha ?? fixture?.fixtureExpected?.sourceSha ?? fixture?.fixtureExpected?.expectedSha ?? null;
    if (!expectedSha || !SOURCE_SHA_PATTERN.test(expectedSha)) {
      throw new Error('An expected source SHA (40 hex characters) is required via --expected-sha or fixture.expected.sourceSha');
    }
    const expectedRunIdRaw = options.runId ?? fixture?.fixtureExpected?.runId ?? fixture?.run?.id ?? null;
    const expectedRunId = parseNonNegativeInteger(expectedRunIdRaw, '--run-id');

    const expected = {
      repo: options.repo,
      runId: expectedRunId,
      sourceSha: expectedSha.toLowerCase(),
      workflowName: options.workflowName,
      workflowPath: options.workflowPath,
      jobName: options.jobName,
      artifactName: options.artifactName,
      appExeName: options.appExeName,
    };

    if (!fixture) {
      const requiresLiveMetadata = Boolean(options.runId) || Boolean(options.downloadDir);
      if (!options.runId && requiresLiveMetadata) {
        throw new Error('--download-dir requires --run-id metadata');
      }
      if (!options.runId && !options.zip && !options.artifactDir) {
        throw new Error('Provide --run-id (live metadata), --fixture (offline metadata), or local --zip / --artifact-dir');
      }
      if (!options.runId) {
        metadataSource = 'local-only:no-run-metadata';
        metadata = { run: null, jobs: null, artifacts: null };
      } else {
        if (!SOURCE_SHA_PATTERN.test(options.expectedSha ?? '')) {
          throw new Error('Live mode requires --expected-sha with 40 hex characters');
        }
        metadataSource = `gh-api:${options.repo}:run-${expectedRunId}`;
        try {
          const live = fetchLiveMetadata({ repo: options.repo, runId: expectedRunId });
          metadata = { run: live.run, jobs: live.jobs, artifacts: live.artifacts };
          metadataCommands = live.commands;
        } catch (error) {
          metadataError = error.message;
          metadata = { run: null, jobs: [], artifacts: [] };
        }
      }
    }

    let zipCandidate;
    let dirCandidate;
    if (options.zip || options.artifactDir) {
      zipCandidate = options.zip ?? null;
      dirCandidate = options.artifactDir ?? null;
    } else {
      zipCandidate = fixture?.fixtureZip ? path.resolve(fixture.fixtureDir, fixture.fixtureZip) : null;
      dirCandidate = fixture?.fixtureArtifactDir ? path.resolve(fixture.fixtureDir, fixture.fixtureArtifactDir) : null;
    }

    let zipPath = zipCandidate;
    if (!zipPath && !dirCandidate && options.downloadDir) {
      if (!metadata || metadataError) {
        metadataError = `${metadataError ?? 'Metadata unavailable'}; artifact download skipped`;
      } else {
        const artifact = (metadata.artifacts ?? []).find((candidate) => candidate?.name === expected.artifactName);
        if (!artifact) {
          metadataError = `Cannot download artifact: ${expected.artifactName} not found in run ${expected.runId}`;
        } else {
          try {
            const downloaded = downloadArtifactZip({ repo: expected.repo, artifact, downloadDir: options.downloadDir });
            zipPath = downloaded.path;
            artifactDownload = { command: downloaded.command, path: downloaded.path };
            metadataCommands = [...metadataCommands, downloaded.command];
          } catch (error) {
            metadataError = error.message;
          }
        }
      }
    }

    if (zipPath || dirCandidate) {
      archive = inspectArtifact({
        zipPath,
        artifactDir: dirCandidate,
        expectedSourceSha: expected.sourceSha,
        appExeName: expected.appExeName,
      });
    }

    const report = buildReport({
      expected,
      metadata,
      metadataSource,
      metadataCommands,
      metadataError,
      artifactDownload,
      archive,
    });

    if (options.out) {
      const outPath = path.resolve(options.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
    }
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.exitCode;
  } catch (error) {
    console.error(`Verification error: ${error.message}`);
    process.exitCode = EXIT_CODES.USAGE;
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
