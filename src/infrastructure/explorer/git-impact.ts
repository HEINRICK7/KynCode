import type { GitImpactPort } from '../../application/explorer/service.js';
import type { GitWorktreeDiff } from '../../domain/explorer/model.js';
import { gitBytes } from '../workspace/git-files.js';

export class LocalGitImpact implements GitImpactPort {
  constructor(private readonly root: string) {}

  async inspect(baselineCommit?: string): Promise<GitWorktreeDiff> {
    const branch = (await gitBytes(this.root, 'rev-parse', '--abbrev-ref', 'HEAD'))
      .toString('utf8')
      .trim();
    const headCommit = (await gitBytes(this.root, 'rev-parse', '--short=12', 'HEAD'))
      .toString('utf8')
      .trim();
    const baseline = baselineCommit?.trim() || headCommit;

    const dirtyFiles = new Set<string>();
    const addedFiles = new Set<string>();
    const modifiedFiles = new Set<string>();
    const deletedFiles = new Set<string>();

    const porcelain = (await gitBytes(this.root, 'status', '--porcelain', '-z')).toString('utf8');
    for (const entry of porcelain.split('\0').filter(Boolean)) {
      const status = entry.slice(0, 2);
      const file = entry.slice(3);
      if (!file) continue;
      dirtyFiles.add(file);
      if (status.includes('?') || status.includes('A')) addedFiles.add(file);
      else if (status.includes('D')) deletedFiles.add(file);
      else modifiedFiles.add(file);
    }

    if (baseline && baseline !== headCommit) {
      try {
        const diff = (
          await gitBytes(this.root, 'diff', '--name-status', '-z', `${baseline}...HEAD`)
        ).toString('utf8');
        const tokens = diff.split('\0').filter(Boolean);
        for (let i = 0; i < tokens.length; i += 2) {
          const code = tokens[i];
          const file = tokens[i + 1];
          if (!file) continue;
          if (code.startsWith('A')) addedFiles.add(file);
          else if (code.startsWith('D')) deletedFiles.add(file);
          else modifiedFiles.add(file);
        }
      } catch {
        // Baseline SHA may not exist in shallow clones; continue with live worktree diff only.
      }
    }

    return {
      branch,
      headCommit,
      baselineCommit: baseline,
      dirtyFiles: [...dirtyFiles].sort(),
      addedFiles: [...addedFiles].sort(),
      modifiedFiles: [...modifiedFiles].sort(),
      deletedFiles: [...deletedFiles].sort(),
    };
  }
}
