/** The shared fence (`@rift/core`): the worker's prompts and the toolhost's results use one. */
export { escapeUntrusted, fenceUntrusted, type UntrustedSource } from "@rift/core";

/** Neutralises anything that could close or open a fence inside untrusted text. */
export const fenceText = (text: string) => text.replace(/<\s*\/?\s*untrusted/gi, "‹untrusted");
