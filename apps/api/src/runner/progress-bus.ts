import { Injectable } from '@nestjs/common';
import { Observable, Subject, filter } from 'rxjs';
import type { ProgressSnapshot, TrialUpdate } from '@evals/shared';

export type BusMessage =
  { experimentId: string; event: 'progress'; data: ProgressSnapshot } | { experimentId: string; event: 'trial'; data: TrialUpdate };

/** In-process fan-out for SSE. One process, so a Subject is enough. */
@Injectable()
export class ProgressBus {
  private readonly subject = new Subject<BusMessage>();
  emit(msg: BusMessage): void {
    this.subject.next(msg);
  }
  stream(experimentId: string): Observable<BusMessage> {
    return this.subject.pipe(filter((m) => m.experimentId === experimentId));
  }
}
