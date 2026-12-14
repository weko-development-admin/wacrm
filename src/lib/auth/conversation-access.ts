import { hasMinRole, type AccountRole } from "./roles";

/**
 * Whether `userId` with `role` may access a conversation assigned to
 * `assignedAgentId`:
 *   - owner / admin: all conversations in their account
 *   - agent / viewer: unassigned conversations (`null`/`undefined`) or
 *     conversations assigned to themselves
 */
export function canAccessAssignedConversation(
  role: AccountRole,
  userId: string,
  assignedAgentId: string | null | undefined,
): boolean {
  if (hasMinRole(role, "admin")) return true;
  return !assignedAgentId || assignedAgentId === userId;
}
