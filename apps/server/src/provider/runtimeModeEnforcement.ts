import type { ProviderDriverKind } from "@t3tools/contracts";

/**
 * Whether a thread's runtime mode really limits what this driver's agent does. False for agents
 * that are never told the mode: ZCode runs its tools without asking, and MiniMax Code is launched
 * the same way in every mode, so OOP only sees the approvals it chooses to ask for.
 */
export const enforcesRuntimeMode = (driverKind: ProviderDriverKind): boolean =>
  driverKind !== "zcode" && driverKind !== "minimax";
