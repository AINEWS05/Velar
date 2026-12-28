/**
 * The versions of what is sent, apart from the schemas: the hooks of the CLI
 * need only these, and loading zod for them took a third of the time of a hook.
 */
export const WIRE_SCHEMA_VERSION = 1 as const
export const ACTION_ENVELOPE_VERSION = 1 as const
export const LIFECYCLE_EVENT_VERSION = 1 as const
