// Pure OpenAPI/schema contract lock and manual-edit violation checker (no Node/FS imports).

export interface ContractLock {
  schemaVersion: 1;
  syncedAt: string;
  triggerDigests: Record<string, string>;
  protectedDigests: Record<string, string>;
}

export interface ContractSyncStatus {
  schemaVersion: 1;
  ok: boolean;
  lockPresent: boolean;
  syncRequired: boolean;
  changedTriggers: string[];
  manualEditViolations: string[];
  missingProtected: string[];
}

export function evaluateContractSyncState(
  lock: ContractLock | null,
  currentTriggers: Record<string, string>,
  currentProtected: Record<string, string>
): ContractSyncStatus {
  if (!lock) {
    return {
      schemaVersion: 1,
      ok: false,
      lockPresent: false,
      syncRequired: true,
      changedTriggers: Object.keys(currentTriggers).sort(),
      manualEditViolations: [],
      missingProtected: Object.keys(currentProtected).length === 0 ? ['(none generated yet)'] : [],
    };
  }

  const allTriggerPaths = new Set([
    ...Object.keys(lock.triggerDigests),
    ...Object.keys(currentTriggers),
  ]);
  const changedTriggers = [...allTriggerPaths]
    .filter((path) => lock.triggerDigests[path] !== currentTriggers[path])
    .sort();

  const manualEditViolations: string[] = [];
  const missingProtected: string[] = [];
  const allProtectedPaths = new Set([
    ...Object.keys(lock.protectedDigests),
    ...Object.keys(currentProtected),
  ]);

  for (const path of [...allProtectedPaths].sort()) {
    const locked = lock.protectedDigests[path];
    const current = currentProtected[path];
    if (current === undefined) {
      missingProtected.push(path);
    } else if (locked !== current) {
      manualEditViolations.push(path);
    }
  }

  const syncRequired = changedTriggers.length > 0 || missingProtected.length > 0;
  return {
    schemaVersion: 1,
    ok: !syncRequired && manualEditViolations.length === 0,
    lockPresent: true,
    syncRequired,
    changedTriggers,
    manualEditViolations,
    missingProtected,
  };
}
