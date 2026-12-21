/**
 * Typed domain errors thrown by transactional repositories when concurrent
 * state transitions violate invariants (e.g., double-accept, stale status).
 */

export class ConflictError extends Error {
  readonly statusCode = 409 as const;

  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class ForbiddenStateError extends Error {
  readonly statusCode = 403 as const;

  constructor(message: string) {
    super(message);
    this.name = "ForbiddenStateError";
  }
}
