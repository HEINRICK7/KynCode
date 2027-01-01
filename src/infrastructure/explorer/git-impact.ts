import type { GitImpactPort } from '../../application/explorer/service.js';
import type { GitWorktreeDiff } from '../../domain/explorer/model.js';
import { gitBytes } from '../workspace/git-files.js';

export class LocalGitImpact implements GitImpactPort {
  constructor(private readonly root: string) {}

  async inspect(baselineCommit?: string): Promise<GitWorktreeDiff> {
    const branch = (await gitBytes(this.root, 'rev-parse', '--abbrev-ref', 'HEAD'))
      .toString('utf8')
      .trim();
    const headFull = (await gitBytes(this.root, 'rev-parse', 'HEAD')).toString('utf8').trim();
    const headCommit = headFull.slice(0, 12);
    const baseline = baselineCommit?.trim() || headCommit;

    const dirtyFiles = new Set<string>();
    const addedFiles = new Set<string>();
    const modifiedFiles = new Set<string>();
    const deletedFiles = new Set<string>();
    const renamedFiles: Array<{ from: string; to: string }> = [];
    const seenRenames = new Set<string>();
    const addRename = (from: string, to: string) => {
      const key = `${from}\0${to}`;
      if (seenRenames.has(key)) return;
      seenRenames.add(key);
      renamedFiles.push({ from, to });
    };

    // Porcelain v1 -z format:
    // - Normal: "XY path\0"
    // - Rename/Copy: "XY new_path\0old_path\0"
    const porcelain = (await gitBytes(this.root, 'status', '--porcelain', '-z')).toString('utf8');
    const statusTokens = porcelain.split('\0');
    let si = 0;
    while (si < statusTokens.length) {
      const entry = statusTokens[si++];
      if (!entry) break;
      const status = entry.slice(0, 2);
      const file = entry.slice(3);
      if (!file) continue;

      const isRename = status[0] === 'R' || status[1] === 'R';
      const isCopy = status[0] === 'C' || status[1] === 'C';
      if (isRename || isCopy) {
        const oldPath = statusTokens[si++] ?? '';
        if (oldPath) {
          addRename(oldPath, file);
          if (isRename) {
            dirtyFiles.add(oldPath);
            deletedFiles.add(oldPath);
          }
        }
        dirtyFiles.add(file);
        addedFiles.add(file);
      } else {
        dirtyFiles.add(file);
        if (status.includes('?') || status.includes('A')) addedFiles.add(file);
        else if (status.includes('D')) deletedFiles.add(file);
        else modifiedFiles.add(file);
      }
    }

    let baselineValid = true;
    let baselineWarning: string | undefined;

    if (baseline && !headFull.startsWith(baseline) && baseline !== headCommit) {
      try {
        await gitBytes(this.root, 'rev-parse', '--verify', `${baseline}^{commit}`);
        try {
          await gitBytes(this.root, 'merge-base', baseline, 'HEAD');
        } catch {
          baselineValid = false;
          baselineWarning = `Baseline "${baseline}" has no common ancestor with HEAD; showing worktree diff only.`;
        }
      } catch {
        baselineValid = false;
        baselineWarning = `Baseline commit "${baseline}" not found locally; showing worktree diff only.`;
      }

      if (baselineValid) {
        const diff = (
          await gitBytes(this.root, 'diff', '--name-status', '-z', `${baseline}...HEAD`)
        ).toString('utf8');
        const tokens = diff.split('\0');
        let di = 0;
        while (di < tokens.length) {
          const code = tokens[di++];
          if (!code) break;
          if (code.startsWith('R') || code.startsWith('C')) {
            const oldPath = tokens[di++];
            const newPath = tokens[di++];
            if (oldPath && newPath) {
              addRename(oldPath, newPath);
              if (code.startsWith('R')) deletedFiles.add(oldPath);
              addedFiles.add(newPath);
            }
          } else {
            const file = tokens[di++];
            if (!file) continue;
            if (code.startsWith('A')) addedFiles.add(file);
            else if (code.startsWith('D')) deletedFiles.add(file);
            else modifiedFiles.add(file);
          }
        }
      }
    }

    return {
      branch,
      headCommit,
      baselineCommit: baseline,
      baselineValid,
      ...(baselineWarning ? { baselineWarning } : {}),
      dirtyFiles: [...dirtyFiles].sort(),
      addedFiles: [...addedFiles].sort(),
      modifiedFiles: [...modifiedFiles].sort(),
      deletedFiles: [...deletedFiles].sort(),
      renamedFiles: renamedFiles.sort(
        (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
      ),
    };
  }
}
