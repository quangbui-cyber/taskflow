import type { WorkloadRequestStatus } from "./types";

/** Construct from the current session and DB grants, never submitted form fields. */
export type WorkloadActor = {
  id: string;
  role: string;
  isActive: boolean;
  deletedAt: Date | null;
  managedTeamIds: readonly string[];
  coordinatedProgramIds: readonly string[];
};

/** Re-read the program/assignment/request from the DB before every mutation. */
export type WorkloadResource = {
  programId: string;
  teamId: string | null;
  assigneeUserId: string | null;
  requestAuthorUserId?: string | null;
  requestStatus?: WorkloadRequestStatus;
};

export type WorkloadAction =
  | "VIEW"
  | "CONFIGURE"
  | "MANAGE_ACCESS"
  | "SET_STAFF_PROFILE"
  | "LOCK_PERIOD"
  | "ASSIGN"
  | "REQUEST_CHANGE"
  | "VIEW_REQUEST"
  | "RESOLVE_REQUEST"
  | "CANCEL_OWN_REQUEST";

function managesProgram(actor: WorkloadActor, resource: WorkloadResource): boolean {
  return actor.role === "ADMIN"
    || actor.coordinatedProgramIds.includes(resource.programId)
    || (resource.teamId !== null && actor.managedTeamIds.includes(resource.teamId));
}

/**
 * Everyone active can view the company summary; mutation grants are explicit.
 * Financial, project-detail and CRM-source permissions remain separate checks.
 */
export function workloadCan(
  enabled: boolean,
  actor: WorkloadActor | null,
  action: WorkloadAction,
  resource?: WorkloadResource,
): boolean {
  if (!enabled || !actor || !actor.id || !actor.isActive || actor.deletedAt !== null) {
    return false;
  }
  switch (action) {
    case "VIEW":
      return true;
    case "CONFIGURE":
    case "MANAGE_ACCESS":
    case "SET_STAFF_PROFILE":
    case "LOCK_PERIOD":
      return actor.role === "ADMIN";
    case "ASSIGN":
      return !!resource?.programId && managesProgram(actor, resource);
    case "REQUEST_CHANGE":
      return !!resource?.programId && resource.assigneeUserId === actor.id;
    case "VIEW_REQUEST":
      return !!resource?.programId && !!resource.requestAuthorUserId
        && (resource.requestAuthorUserId === actor.id || managesProgram(actor, resource));
    case "RESOLVE_REQUEST":
      return !!resource?.programId && !!resource.requestAuthorUserId
        && resource.requestStatus === "PENDING" && managesProgram(actor, resource);
    case "CANCEL_OWN_REQUEST":
      return !!resource?.programId && resource.requestStatus === "PENDING"
        && resource.requestAuthorUserId === actor.id;
    default:
      return false;
  }
}
