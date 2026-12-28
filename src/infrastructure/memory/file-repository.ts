import type { CheckpointRepository } from '../../application/memory/service.js';
import {
  type Checkpoint,
  maxRecordBytes,
  validateCheckpoint,
} from '../../domain/memory/checkpoint.js';
import { FileRecordRepository } from '../storage/file-record-repository.js';

export class FileCheckpointRepository
  extends FileRecordRepository<Checkpoint>
  implements CheckpointRepository
{
  constructor(base: string, segments: readonly string[], createBase = false) {
    super(base, segments, validateCheckpoint, 'checkpoint', maxRecordBytes, createBase);
  }
}
