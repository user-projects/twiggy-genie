export type ErrorCode =
  | "NOT_FOUND" | "INVALID_INPUT" | "UNAUTHORIZED" | "FORBIDDEN" | "RATE_LIMITED" | "CONFLICT"
  | "DIET_VIOLATION" | "ALLERGEN_BLOCKED" | "RESTAURANT_CLOSED" | "NOT_DELIVERABLE" | "CART_RESTAURANT_CONFLICT"
  | "CART_EMPTY" | "OVER_LIMIT"
  | "CONFIRMATION_INVALID" | "CONFIRMATION_EXPIRED" | "CONFIRMATION_USED" | "CART_CHANGED"
  | "SECOND_CONFIRMATION_REQUIRED" | "NOT_CANCELLABLE";

const STATUS: Partial<Record<ErrorCode, number>> = {
  NOT_FOUND: 404, UNAUTHORIZED: 401, FORBIDDEN: 403, RATE_LIMITED: 429, INVALID_INPUT: 400,
};

/** An expected failure. `message` is safe to show to a user or an agent; `data` carries machine-readable detail. */
export class AppError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly data: Record<string, unknown> = {}) {
    super(message);
  }
  get status() {
    return STATUS[this.code] ?? 409;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.data } };
  }
}
