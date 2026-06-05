/** Aggregated task suite: core + persona + complex-flow tasks. */
import { TASKS } from "./tasks.js";
import { PERSONA_TASKS } from "./personas.js";
import { FLOW_TASKS } from "./flows.js";

export { TASKS } from "./tasks.js";
export { PERSONA_TASKS } from "./personas.js";
export { FLOW_TASKS } from "./flows.js";

export const ALL_TASKS = [...TASKS, ...PERSONA_TASKS, ...FLOW_TASKS];
