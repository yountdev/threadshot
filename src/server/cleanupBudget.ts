// Shared subrequest budget for the nightly cron so share cleanup and thumbnail
// cleanup together stay reliably under Workers Free's 50-subrequest ceiling.

export const CRON_SUBREQUEST_LIMIT = 45;
// Guarantees at least one full thumbnail sweep page (KV get + R2 list + D1
// query + R2 delete + KV put/delete) even under a heavy share backlog.
export const THUMBNAIL_RESERVED_SUBREQUESTS = 5;

export class SubrequestBudget {
  readonly limit: number;
  private usedCount = 0;
  private reservedCount = 0;

  constructor(limit = CRON_SUBREQUEST_LIMIT) {
    this.limit = Math.max(0, limit);
  }

  get used(): number {
    return this.usedCount;
  }

  get remaining(): number {
    return Math.max(0, this.limit - this.usedCount);
  }

  get available(): number {
    return Math.max(0, this.limit - this.usedCount - this.reservedCount);
  }

  reserve(count: number): void {
    this.reservedCount = Math.max(0, count);
  }

  canSpend(count = 1): boolean {
    return this.available >= count;
  }

  trySpend(count = 1): boolean {
    if (!this.canSpend(count)) {
      return false;
    }
    this.usedCount += count;
    return true;
  }
}

// A lost checkpoint can repeat a sweep. It should not prevent the other sweeps.
export const tryCursor = async <T>(key: string, operation: () => Promise<T>): Promise<T | null> => {
  try {
    return await operation();
  } catch (error) {
    console.error("Cleanup cursor unavailable", key, error);
    return null;
  }
};
