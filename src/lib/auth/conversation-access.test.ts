import { describe, expect, it } from "vitest";
import { canAccessAssignedConversation } from "./conversation-access";

const SAJID = "user-sajid";
const ANKUSH = "user-ankush";
const ADMIN = "user-admin";
const OWNER = "user-owner";

describe("canAccessAssignedConversation", () => {
  it("grants owner and admin access to all conversations (unassigned or assigned to anyone)", () => {
    for (const role of ["owner", "admin"] as const) {
      const uid = role === "owner" ? OWNER : ADMIN;
      expect(canAccessAssignedConversation(role, uid, null)).toBe(true);
      expect(canAccessAssignedConversation(role, uid, undefined)).toBe(true);
      expect(canAccessAssignedConversation(role, uid, SAJID)).toBe(true);
      expect(canAccessAssignedConversation(role, uid, ANKUSH)).toBe(true);
    }
  });

  it("grants agents access to unassigned conversations and their own assigned conversations", () => {
    expect(canAccessAssignedConversation("agent", SAJID, null)).toBe(true);
    expect(canAccessAssignedConversation("agent", SAJID, undefined)).toBe(true);
    expect(canAccessAssignedConversation("agent", SAJID, SAJID)).toBe(true);
    expect(canAccessAssignedConversation("agent", ANKUSH, ANKUSH)).toBe(true);
  });

  it("denies agents access to conversations assigned to another agent", () => {
    expect(canAccessAssignedConversation("agent", ANKUSH, SAJID)).toBe(false);
    expect(canAccessAssignedConversation("agent", SAJID, ANKUSH)).toBe(false);
  });

  it("denies viewers access to conversations assigned to another agent", () => {
    expect(canAccessAssignedConversation("viewer", "user-viewer", null)).toBe(true);
    expect(canAccessAssignedConversation("viewer", "user-viewer", SAJID)).toBe(false);
  });
});
