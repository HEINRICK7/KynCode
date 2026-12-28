import {
  validateRegistryReview,
  type RegistryEntry,
  type RegistryReview,
} from '../../domain/registry/model.js';
import { digest, identifier } from '../../domain/shared/record-validation.js';
import type { QualityScope, RecordStore } from '../quality/service.js';
export interface RegistrySource {
  entries(): Promise<{ entry: RegistryEntry; sourceSha256: string | null }[]>;
}
export class RegistryService {
  constructor(
    private readonly scope: QualityScope,
    private readonly source: RegistrySource,
    private readonly reviews: RecordStore<RegistryReview>,
    private readonly hash: (value: unknown) => string,
    private readonly slotId: (namespace: string, key: unknown) => string,
    private readonly now: () => string
  ) {}
  async history() {
    const reviews = (await this.reviews.list()).map(validateRegistryReview);
    const records = new Map<string, RegistryReview>();
    for (const review of reviews) {
      if (
        review.projectId !== this.scope.projectId ||
        review.id !==
          this.slotId('registry-review', [review.entryId, review.reviewDigest, review.decision]) ||
        records.has(review.id)
      )
        throw new Error('Invalid registry review identity or scope.');
      records.set(review.id, review);
    }
    for (const review of reviews.filter((r) => r.decision === 'revoke')) {
      const approved = records.get(
        this.slotId('registry-review', [review.entryId, review.reviewDigest, 'approve'])
      );
      if (!approved || approved.recordedAt > review.recordedAt)
        throw new Error('Registry revocation has no prior approval.');
    }
    return reviews.sort(
      (a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id)
    );
  }
  async list() {
    const reviews = new Map((await this.history()).map((r) => [r.id, r]));
    return (await this.source.entries()).map(({ entry, sourceSha256 }) => {
      if (entry.enabled && entry.source.kind === 'local') digest(sourceSha256);
      if (entry.source.kind === 'remote' && sourceSha256 !== null)
        throw new Error('Remote metadata cannot claim a verified content digest.');
      const reviewDigest = this.hash({ entry, sourceSha256 });
      const approval =
        reviews.get(this.slotId('registry-review', [entry.id, reviewDigest, 'approve'])) ?? null;
      const revoked =
        reviews.get(this.slotId('registry-review', [entry.id, reviewDigest, 'revoke'])) ?? null;
      return {
        ...entry,
        sourceSha256,
        reviewDigest,
        provenance:
          entry.source.kind === 'remote'
            ? 'remote-reference-unverified'
            : sourceSha256
              ? 'local-content-sha256'
              : 'disabled-not-read',
        status: !entry.enabled
          ? 'disabled'
          : revoked
            ? 'revoked'
            : approval
              ? 'approved'
              : 'pending',
        approval,
        revoked,
        scope: 'discovery-metadata-only',
      };
    });
  }
  async show(id: string) {
    identifier(id);
    const entry = (await this.list()).find((e) => e.id === id);
    if (!entry) throw new Error('Registry entry not found.');
    return entry;
  }
  async approve(id: string, reviewDigest: string, note: string) {
    digest(reviewDigest);
    const entry = await this.show(id);
    if (entry.reviewDigest !== reviewDigest || entry.status !== 'pending')
      throw new Error('Registry entry must be pending with matching current review digest.');
    return this.write(id, reviewDigest, 'approve', note);
  }
  async revoke(id: string, reviewDigest: string, note: string) {
    identifier(id);
    digest(reviewDigest);
    const history = await this.history();
    if (
      !history.some(
        (r) => r.entryId === id && r.reviewDigest === reviewDigest && r.decision === 'approve'
      ) ||
      history.some(
        (r) => r.entryId === id && r.reviewDigest === reviewDigest && r.decision === 'revoke'
      )
    )
      throw new Error('No unrevoked approval for this digest.');
    return this.write(id, reviewDigest, 'revoke', note);
  }
  private async write(
    entryId: string,
    reviewDigest: string,
    decision: 'approve' | 'revoke',
    note: string
  ) {
    const record = validateRegistryReview({
      schemaVersion: 1,
      id: this.slotId('registry-review', [entryId, reviewDigest, decision]),
      ...this.scope,
      recordedAt: this.now(),
      entryId,
      reviewDigest,
      decision,
      note,
    });
    await this.reviews.append(record);
    return { ...record, scope: 'discovery-metadata-only' };
  }
}
