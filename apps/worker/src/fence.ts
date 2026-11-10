import { escapeUntrusted } from "@rift/core";

/** The shared fence (`@rift/core`): the worker's prompts and the toolhost's results use one. */
export { escapeUntrusted, fenceUntrusted, type UntrustedSource } from "@rift/core";

/** Neutralises anything that could close or open a fence inside untrusted text (OT-008). */
export const fenceText = escapeUntrusted;
