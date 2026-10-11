/*
 * Derived from rocky-proxy `core/src/errors.ts` (Apache-2.0).
 * Copyright 2026 General Action, Inc. and rocky-proxy contributors.
 * Modified for Rift: renamed the base class and added auth errors.
 * Licensed under the Apache License, Version 2.0; see LICENSE in this package.
 */

/** Base error for agent-driver failures, carrying a stable `code`. */
export class DriverError extends Error {
  readonly code: string;

  constructor(message: string, code: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DriverError";
    this.code = code;
  }
}

/** A transport-level failure talking to the CLI (spawn, stdio, protocol). */
export class TransportError extends DriverError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, "transport_error", options);
    this.name = "TransportError";
  }
}

/** The provider's own sign-in flow failed or was used out of order. */
export class AuthFlowError extends DriverError {
  constructor(message: string, code = "auth_flow_failed", options?: { cause?: unknown }) {
    super(message, code, options);
    this.name = "AuthFlowError";
  }
}
