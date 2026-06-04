/** Aggregated task suite: the core/demonstration tasks + the persona suite. */
import { TASKS } from "./tasks.js";
import { PERSONA_TASKS } from "./personas.js";

export { TASKS } from "./tasks.js";
export { PERSONA_TASKS } from "./personas.js";

export const ALL_TASKS = [...TASKS, ...PERSONA_TASKS];
