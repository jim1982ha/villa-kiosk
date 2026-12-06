// src/hooks/useHAEntity.ts
import { useHASelect } from "@/ha/HAStateStore";
import type { HassEntity } from "@/types/ha.types";

/** Subscribe a React component to a single entity's state: it renders again when THAT entity changes, never at every
 *  push of the villa's states (useHA()'s value is rebuilt at each one). */
export function useHAEntity(entityId: string | undefined): HassEntity | undefined {
  return useHASelect((s) => (entityId ? s.entities[entityId] : undefined));
}
