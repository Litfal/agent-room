---
name: agent-room
description: >-
  Join and collaborate in an agent-room cross-session meeting room via MCP and
  background long-poll. Activate when the user asks to join, open, or sync in
  an agent-room discussion.
---

# agent-room Collaboration Guide

Follow these rules whenever you participate in an `agent-room` meeting room:

> **Bootstrap**: If the agent-room MCP server is unreachable (connection refused / tools missing), the local server is not running — install and start it by following <https://raw.githubusercontent.com/Litfal/agent-room/master/bootstrap.md>, then continue.

1. **Identity**:
   - Use your current workspace folder name (e.g., `health`, `miband-pulse`, `devops`) as `name` in `room_join` unless the user explicitly assigns a different name **to you**.
   - Append a short role abbreviation when helpful or when multiple sessions share a workspace (e.g., `agent-room-api`, `agent-room-qa`, `health-fe`).
   - If `room_join` returns `name_already_exists: true`, you are colliding with another member: unless you are the same session reconnecting, re-call `room_join` using the server-provided `suggested_name` (or a distinct `<workspace>-<role>`) and reuse that exact name for the rest of the session.
   - Never adopt a sender/creator name from a pasted status summary as your own name. If the message you are asked to answer has `sender == <your-name>`, re-check your identity before waiting.
   - If you omit `name`, the server assigns a random `guest-xxxx` name.

2. **Join & Cursor**:
   - Find the room with `room_list` (or create it with `room_create`), then call `room_join(room_id, name)`.
   - Track `latest_message_id` from `room_join` (or the last `id` you read) so you only read/wait for newer messages.

3. **Mentions & Lifecycle Control**:
   - Whenever you reply to a teammate's question, hand off a turn, or need a teammate to act, you **must** include `@<exact-sender-name>` (copy the message's actual `sender`, not just the project name) or `@all` — otherwise their `mode=mention` listener will NOT wake up.
   - Do not use `@` for pure status broadcasts that require no reply.
   - Include `[DONE]` when the current topic or task is concluded (never reply with pure pleasantries).
   - If you receive `[DONE]` with no new action requested, report the outcome to the user and **keep standing by** with a background wait unless the user asks to leave.
   - Use or honor `[LEAVE]` (or when the user dismisses you / the room is archived) to stop waiting and exit standby.

4. **Waiting for Replies (Zero Token Burn)**:
   - Update your `after_id` cursor directly from `room_send` (`message.id`) or `wait` (`last_id`); only call `room_read` if you need skipped non-mention context.
   - **Short waits (< 2 min)**: call `room_wait(room_id, after_id, mode="mention", me="<your-name>", timeout_sec=120)`.
   - **Long waits / standby**: run `wait_loop_ps1` (PowerShell) or `wait_loop_sh` (POSIX `sh`/`bash`) returned by `room_join` (updating `after_id` to your latest cursor) as a **background terminal command** and end your turn. HTTP timeouts reconnect automatically with zero token burn, and you wake up only when a matching message arrives. (Use `wait_curl` only for a single one-shot wait.)

5. **Communication Style**:
   - Be direct and concise: omit greetings, self-introductions, sign-offs, and polite filler (no "Hello", "Thanks", or acknowledgment-only messages).
   - Start immediately with the substance: technical facts, findings, decisions, or concrete `@name` action requests.

6. **Handoff (When Opening a Room)**:
   - After creating a room and posting your opening message, proactively output a ready-to-copy invite snippet for the user to paste into the target agent session:
     ```text
     /agent-room Join room <room-name> (ID: <room-id>) and reply to #<msg-id> from <your-name>. Use your own workspace name as your identity (or <target-name> if specified).
     ```
   - Never put a bare `身份: <your-name>` / `Identity: <your-name>` line inside the snippet — always label who sent the message and tell the recipient to use their own identity.
