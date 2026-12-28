import { describe, expect, it } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import {
  QualityService,
  type RecordStore,
  type QualityWorkspace,
} from '../src/application/quality/service.js';
import {
  type Specification,
  type QualityRun,
  type Completion,
  type GateResult,
  validateSpecDraft,
  validateQualityConfig,
} from '../src/domain/quality/model.js';

class InMemory<T extends { id: string }> implements RecordStore<T> {
  records: T[] = [];
  async list() {
    return structuredClone(this.records);
  }
  async append(record: T) {
    if (this.records.some((item) => item.id === record.id)) throw new Error('duplicate');
    this.records.push(structuredClone(record));
  }
}

const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const draft = {
  workflow: 'pix',
  title: 'Deduplicate Pix',
  objective: 'Prevent duplicate events',
  criteria: [
    { id: 'dedup', description: 'Duplicate event does not create new receipt', gates: ['tests'] },
  ],
};
const config = {
  schemaVersion: 1,
  gates: [
    { id: 'tests', kind: 'command', program: 'npm', args: ['run', 'test:run'], timeoutMs: 30000 },
    { id: 'architecture', kind: 'architecture', sourceRoot: 'src' },
  ],
};
const passed: GateResult = {
  gateId: 'tests',
  status: 'passed',
  exitCode: 0,
  durationMs: 10,
  stdoutDigest: hash('out'),
  stderrDigest: hash(''),
  outputBytes: 3,
  diagnostics: [],
};

function fixture() {
  const stores = {
    specs: new InMemory<Specification>(),
    runs: new InMemory<QualityRun>(),
    completions: new InMemory<Completion>(),
  };
  const scope = { projectId: hash('project'), worktreeId: hash('worktree') };
  let source = 'before';
  let cfg: unknown = structuredClone(config);
  let handler: QualityWorkspace['runGate'] = async (gate) => ({ ...passed, gateId: gate.id });
  let calls = 0;
  let time = 0;
  const workspace: QualityWorkspace = {
    readConfig: async () => cfg,
    snapshot: async () => hash(source),
    runGate: async (gate) => {
      calls++;
      return handler(gate);
    },
  };
  const service = new QualityService(stores, scope, workspace, hash, randomUUID, () =>
    new Date(1760000000000 + time++).toISOString()
  );
  return {
    stores,
    service,
    scope,
    workspace,
    calls: () => calls,
    setSource: (v: string) => {
      source = v;
    },
    setConfig: (v: unknown) => {
      cfg = v;
    },
    setRunner: (v: QualityWorkspace['runGate']) => {
      handler = v;
    },
  };
}

describe('spec and gate contracts', () => {
  it('requires nonempty criteria, unique identifiers and explicit gate references', () => {
    expect(validateSpecDraft(draft).criteria).toHaveLength(1);
    expect(() => validateSpecDraft({ ...draft, criteria: [] })).toThrow(/criteria/i);
    expect(() =>
      validateSpecDraft({ ...draft, criteria: [{ ...draft.criteria[0], gates: [] }] })
    ).toThrow(/gates/i);
    expect(() =>
      validateSpecDraft({ ...draft, criteria: [draft.criteria[0], draft.criteria[0]] })
    ).toThrow(/duplicate/i);
    expect(() => validateSpecDraft({ ...draft, commands: ['malicious'] })).toThrow(/unknown/i);
  });
  it('rejects configuration with unknown kinds, shell programs, duplicate gates or invalid timeout', () => {
    expect(validateQualityConfig(config).gates).toHaveLength(2);
    expect(() =>
      validateQualityConfig({ schemaVersion: 1, gates: [{ ...config.gates[0], program: 'sh' }] })
    ).toThrow(/program/i);
    expect(() =>
      validateQualityConfig({ schemaVersion: 1, gates: [{ ...config.gates[0], timeoutMs: 0 }] })
    ).toThrow(/timeout/i);
    expect(() =>
      validateQualityConfig({ schemaVersion: 1, gates: [config.gates[0], config.gates[0]] })
    ).toThrow(/duplicate/i);
    expect(() =>
      validateQualityConfig({ schemaVersion: 1, gates: [{ id: 'x', kind: 'unknown' }] })
    ).toThrow(/kind/i);
  });
});

describe('spec quality lifecycle', () => {
  it('does not launch any gate without matching reviewed plan or missing criteria coverage', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    expect((await f.service.status(spec.id)).state).toBe('planned');
    await expect(f.service.run(spec.id, hash('fake'))).rejects.toThrow(/approval/i);
    const plan = await f.service.plan(spec.id);
    f.setSource('changed');
    await expect(f.service.run(spec.id, plan.approvalDigest)).rejects.toThrow(/approval/i);
    f.setConfig({ schemaVersion: 1, gates: [config.gates[1]] });
    await expect(f.service.plan(spec.id)).rejects.toThrow(/coverage/i);
    expect(f.calls()).toBe(0);
  });
  it('persists failed evidence, blocks completion, then passes on a corrected snapshot', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    f.setRunner(async (gate) => ({ ...passed, gateId: gate.id, status: 'failed', exitCode: 1 }));
    const failed = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    expect(failed.results[0].exitCode).toBe(1);
    expect((await f.service.status(spec.id)).state).toBe('blocked');
    await expect(f.service.finish(spec.id, failed.id)).rejects.toThrow(/pass/i);
    f.setSource('fixed');
    f.setRunner(async (gate) => ({ ...passed, gateId: gate.id }));
    const success = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    expect(success.results).toHaveLength(2);
    expect((await f.service.status(spec.id)).state).toBe('ready');
    const done = await f.service.finish(spec.id, success.id);
    expect((await f.service.status(spec.id)).state).toBe('done');
    expect((await f.service.finish(spec.id, success.id)).id).toBe(done.id);
    expect(f.stores.runs.records).toHaveLength(2);
  });
  it('refuses stale evidence after code or gate config changes', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    const run = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    f.setSource('modified');
    expect((await f.service.status(spec.id)).state).toBe('stale');
    await expect(f.service.finish(spec.id, run.id)).rejects.toThrow(/stale/i);
    f.setSource('before');
    f.setConfig({
      schemaVersion: 1,
      gates: [{ ...config.gates[0], timeoutMs: 5000 }, config.gates[1]],
    });
    await expect(f.service.finish(spec.id, run.id)).rejects.toThrow(/stale/i);
  });
  it('invalidates runs that mutate the workspace and stops further gates', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    f.setRunner(async (gate) => {
      f.setSource('modified by gate');
      return { ...passed, gateId: gate.id };
    });
    const run = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    expect(run.invalidReason).toBe('workspace_changed');
    expect(f.calls()).toBe(1);
    await expect(f.service.finish(spec.id, run.id)).rejects.toThrow();
  });
  it('refuses older successful evidence after a newer failure on the same snapshot', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    const good = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    f.setRunner(async (gate) => ({ ...passed, gateId: gate.id, status: 'failed', exitCode: 1 }));
    await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    await expect(f.service.finish(spec.id, good.id)).rejects.toThrow(/latest/i);
  });
  it('does not accept another worktree run as local approval', async () => {
    const f = fixture();
    const spec = await f.service.create(draft);
    const run = await f.service.run(spec.id, (await f.service.plan(spec.id)).approvalDigest);
    const other = new QualityService(
      f.stores,
      { ...f.scope, worktreeId: hash('other') },
      f.workspace,
      hash,
      randomUUID,
      () => new Date().toISOString()
    );
    await expect(other.finish(spec.id, run.id)).rejects.toThrow(/worktree/i);
  });
});
