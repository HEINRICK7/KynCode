import type { ControlWorkspace } from '../../application/control/service.js';
import {
  contentFinding,
  decide,
  pathName,
  sensitivePath,
  type Contract,
  type Finding,
} from '../../domain/control/model.js';
import { gitBytes, readSafeFile, safeFile } from '../workspace/git-files.js';
import { gitSnapshot } from '../quality/git-snapshot.js';

const decode = (b: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(b);
const paths = (b: Buffer) => decode(b).split('\0').filter(Boolean);
const maxFile = 1024 * 1024;
export class GitControl implements ControlWorkspace {
  constructor(private readonly root: string) {}
  private git(...args: string[]) {
    return gitBytes(this.root, ...args);
  }
  private async branch() {
    return decode(await this.git('symbolic-ref', '--quiet', 'HEAD')).trim();
  }
  private async checkIndex() {
    if (paths(await this.git('ls-files', '-v', '-z')).some((p) => /^[a-zS] /.test(p)))
      throw new Error('Contract refuses hidden index entries (assume-unchanged or skip-worktree).');
  }
  async targetSafe(path: string): Promise<boolean> {
    try {
      // Refuse symlink/non-regular ancestors and ignored paths; absent future files are allowed.
      await safeFile(this.root, path);
      try {
        await this.git('check-ignore', '-q', '--no-index', '--', path);
        return false;
      } catch (error) {
        return (error as { code?: unknown }).code === 1;
      }
    } catch {
      return false;
    }
  }
  snapshot() {
    return gitSnapshot(this.root);
  }
  async baseline() {
    await this.checkIndex();
    const branch = await this.branch();
    const baseline = decode(await this.git('rev-parse', '--verify', 'HEAD')).trim();
    if (
      (
        await this.git(
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=all',
          '--ignore-submodules=none'
        )
      ).length
    )
      throw new Error('Contract creation requires a clean committed worktree.');
    const snapshot = await this.snapshot();
    if (
      branch !== (await this.branch()) ||
      baseline !== decode(await this.git('rev-parse', '--verify', 'HEAD')).trim() ||
      (
        await this.git(
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=all',
          '--ignore-submodules=none'
        )
      ).length
    )
      throw new Error('Workspace changed during baseline capture.');
    return { baseline, branch, snapshot };
  }
  async assertBaseline(contract: Contract) {
    await this.checkIndex();
    if ((await this.branch()) !== contract.branch) throw new Error('Contract branch changed.');
    await this.git('merge-base', '--is-ancestor', contract.baseline, 'HEAD').catch(() => {
      throw new Error('Contract baseline is not an ancestor of HEAD.');
    });
  }
  async inspect(contract: Contract) {
    await this.assertBaseline(contract);
    const snapshot = await this.snapshot();
    const changed = [
      ...new Set(
        (
          await Promise.all([
            this.git(
              'diff',
              '--name-only',
              '--no-renames',
              '--no-ext-diff',
              '-z',
              contract.baseline,
              '--'
            ),
            this.git(
              'diff',
              '--cached',
              '--name-only',
              '--no-renames',
              '--no-ext-diff',
              '-z',
              contract.baseline,
              '--'
            ),
            this.git(
              'diff',
              '--name-only',
              '--no-renames',
              '--no-ext-diff',
              '-z',
              contract.baseline,
              'HEAD',
              '--'
            ),
            this.git('ls-files', '--others', '--exclude-standard', '-z'),
          ])
        ).flatMap(paths)
      ),
    ].sort();
    if (changed.length > 2000) throw new Error('Contract audit exceeds 2000 changed paths.');
    const index = new Map(
      paths(await this.git('ls-files', '--stage', '-z')).map((p) => {
        const i = p.indexOf('\t');
        return [p.slice(i + 1), p.slice(0, i)] as const;
      })
    );
    const head = new Map(
      paths(await this.git('ls-tree', '-r', '-z', 'HEAD')).map((p) => {
        const i = p.indexOf('\t');
        return [p.slice(i + 1), p.slice(0, i)] as const;
      })
    );
    const findings: Finding[] = [];
    const validPaths: string[] = [];
    let total = 0;
    const add = (path: string, code: Finding['code']) => {
      if (!findings.some((f) => f.path === path && f.code === code)) findings.push({ path, code });
    };
    const scan = (path: string, b: Buffer) => {
      total += b.length;
      if (b.length > maxFile || total > 16 * maxFile) {
        add(path, 'unscanned');
        return;
      }
      try {
        const found = contentFinding(path, decode(b));
        if (found) add(path, found.code);
      } catch {
        add(path, 'unscanned');
      }
    };
    for (const raw of changed) {
      let path: string;
      try {
        path = pathName(raw);
      } catch {
        add('[unsupported path]', 'unscanned');
        continue;
      }
      validPaths.push(path);
      if (decide(contract.policy, { kind: 'write', target: path, args: [] }) !== 'allow')
        add(path, sensitivePath(path) ? 'sensitive_path' : 'outside_scope');
      // Inspect working bytes and staged/committed bytes independently, not just the final file.
      try {
        if (await safeFile(this.root, path))
          scan(path, await readSafeFile(this.root, path, maxFile));
      } catch {
        add(path, 'unscanned');
      }
      for (const [entry, object] of [
        [index.get(path), ':' + path],
        [head.get(path), 'HEAD:' + path],
      ] as const) {
        if (!entry) continue;
        if (!/^100(?:644|755) /.test(entry)) {
          add(path, 'unscanned');
          continue;
        }
        try {
          scan(path, await this.git('cat-file', 'blob', object));
        } catch {
          add(path, 'unscanned');
        }
      }
    }
    await this.checkIndex();
    if ((await this.snapshot()) !== snapshot)
      throw new Error('Workspace changed during contract inspection.');
    return { snapshot, paths: validPaths, findings };
  }
}
