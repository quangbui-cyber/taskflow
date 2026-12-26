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
  draftOwnerId?: string;
  participantUserIds?: readonly string[];
  hasProposal?: boolean;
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
  | "CANCEL_OWN_REQUEST"
  | "MANAGE_SCOPE"
  | "PLAN_HANDOVER"
  | "REVIEW_SUPPORT"
  | "CREATE_DRAFT"
  | "EDIT_OWN_DRAFT"
  | "SUBMIT_TASK_PLAN"
  | "CANCEL_OWN_TASK_PLAN"
  | "APPROVE_TASK_PLAN"
  | "APPLY_DRAFT_CHANGE"
  | "SWITCH_ACCOUNTING";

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
    case "MANAGE_SCOPE":
    case "PLAN_HANDOVER":
    case "REVIEW_SUPPORT":
    case "SWITCH_ACCOUNTING":
      return !!resource?.programId && managesProgram(actor, resource);
    case "CREATE_DRAFT":
      return resource?.programId
        ? managesProgram(actor, resource)
        : actor.role === "ADMIN" || actor.managedTeamIds.length > 0 || actor.coordinatedProgramIds.length > 0;
    case "EDIT_OWN_DRAFT":
      return resource?.draftOwnerId === actor.id && workloadCan(enabled, actor, "CREATE_DRAFT", resource);
    case "SUBMIT_TASK_PLAN":
      return !!resource?.programId && (resource.assigneeUserId === actor.id ||
        !!resource.participantUserIds?.includes(actor.id) || managesProgram(actor, resource));
    case "CANCEL_OWN_TASK_PLAN":
      return !!resource?.programId && resource.requestStatus === "PENDING" && resource.requestAuthorUserId === actor.id;
    case "APPROVE_TASK_PLAN":
      return !!resource?.programId && !!resource.requestAuthorUserId && resource.requestAuthorUserId !== actor.id &&
        resource.requestStatus === "PENDING" && managesProgram(actor, resource);
    case "APPLY_DRAFT_CHANGE":
      return !!resource?.programId && resource.requestStatus === "PENDING" && managesProgram(actor, resource) &&
        (resource.hasProposal === false ||
          (resource.hasProposal === true && !!resource.requestAuthorUserId && resource.requestAuthorUserId !== actor.id));
    case "REQUEST_CHANGE":
      return !!resource?.programId && resource.assigneeUserId === actor.id;
    case "VIEW_REQUEST":
      return !!resource?.programId && !!resource.requestAuthorUserId
        && (resource.requestAuthorUserId === actor.id || managesProgram(actor, resource));
    case "RESOLVE_REQUEST":
      return !!resource?.programId && !!resource.requestAuthorUserId && resource.requestAuthorUserId !== actor.id
        && resource.requestStatus === "PENDING" && managesProgram(actor, resource);
    case "CANCEL_OWN_REQUEST":
      return !!resource?.programId && resource.requestStatus === "PENDING"
        && resource.requestAuthorUserId === actor.id;
    default:
      return false;
  }
}
