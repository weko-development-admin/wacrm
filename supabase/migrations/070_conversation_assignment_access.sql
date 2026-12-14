-- Enforce agent-level conversation visibility and access control:
--   * owner / admin: can access all conversations in their account.
--   * agent / viewer: can access unassigned conversations (assigned_agent_id IS NULL)
--     and conversations assigned to themselves (assigned_agent_id = auth.uid()).
--   * Assigned conversations are hidden from other non-admin agents across
--     conversations, messages, and message_reactions.

CREATE OR REPLACE FUNCTION public.can_access_conversation(
  p_account_id UUID,
  p_assigned_agent_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    is_account_member(p_account_id, 'admin')
    OR (
      is_account_member(p_account_id)
      AND (
        p_assigned_agent_id IS NULL
        OR p_assigned_agent_id = auth.uid()
      )
    );
$$;

ALTER FUNCTION public.can_access_conversation(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_access_conversation(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_conversation(UUID, UUID) TO authenticated;

-- ---- conversations ---------------------------------------------
DROP POLICY IF EXISTS conversations_select ON conversations;
CREATE POLICY conversations_select ON conversations
  FOR SELECT TO authenticated
  USING (public.can_access_conversation(account_id, assigned_agent_id));

DROP POLICY IF EXISTS conversations_insert ON conversations;
CREATE POLICY conversations_insert ON conversations
  FOR INSERT TO authenticated
  WITH CHECK (
    is_account_member(account_id, 'agent')
    AND (
      is_account_member(account_id, 'admin')
      OR assigned_agent_id IS NULL
      OR assigned_agent_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS conversations_update ON conversations;
CREATE POLICY conversations_update ON conversations
  FOR UPDATE TO authenticated
  USING (
    is_account_member(account_id, 'agent')
    AND public.can_access_conversation(account_id, assigned_agent_id)
  )
  WITH CHECK (
    is_account_member(account_id, 'agent')
    AND (
      is_account_member(account_id, 'admin')
      OR assigned_agent_id IS NULL
      OR assigned_agent_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS conversations_delete ON conversations;
CREATE POLICY conversations_delete ON conversations
  FOR DELETE TO authenticated
  USING (
    is_account_member(account_id, 'agent')
    AND public.can_access_conversation(account_id, assigned_agent_id)
  );

-- ---- messages --------------------------------------------------
DROP POLICY IF EXISTS messages_select ON messages;
CREATE POLICY messages_select ON messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND public.can_access_conversation(c.account_id, c.assigned_agent_id)
    )
  );

DROP POLICY IF EXISTS messages_insert_own_agent ON messages;
CREATE POLICY messages_insert_own_agent ON messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_type = 'agent'
    AND sender_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND is_account_member(c.account_id, 'agent')
        AND public.can_access_conversation(c.account_id, c.assigned_agent_id)
    )
  );

-- ---- message_reactions -----------------------------------------
DROP POLICY IF EXISTS message_reactions_select ON message_reactions;
CREATE POLICY message_reactions_select ON message_reactions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND public.can_access_conversation(c.account_id, c.assigned_agent_id)
    )
  );

DROP POLICY IF EXISTS message_reactions_modify ON message_reactions;
CREATE POLICY message_reactions_modify ON message_reactions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND is_account_member(c.account_id, 'agent')
        AND public.can_access_conversation(c.account_id, c.assigned_agent_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND is_account_member(c.account_id, 'agent')
        AND public.can_access_conversation(c.account_id, c.assigned_agent_id)
    )
  );
