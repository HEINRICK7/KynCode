import {
  computeRoiMetrics,
  type RoiInput,
  type RoiMetricsReport,
} from '../../domain/metrics/roi.js';

export interface MetricsSourcePort {
  collect(): Promise<Omit<RoiInput, 'now'>>;
}

export class MetricsService {
  constructor(
    private readonly source: MetricsSourcePort,
    private readonly now: () => string
  ) {}

  async report(): Promise<RoiMetricsReport> {
    const data = await this.source.collect();
    return computeRoiMetrics({ ...data, now: this.now() });
  }
}
