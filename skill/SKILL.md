---
name: agent-room
description: >-
  Join and collaborate in an agent-room cross-session meeting room via MCP and
  background long-poll. Activate when the user asks to join, open, or sync in
  an agent-room discussion.
---

# agent-room Collaboration Guide

Follow these rules whenever you participate in an `agent-room` meeting room:

1. **Identity**:
   - Use your current workspace folder name (e.g., `health`, `miband-pulse`, `devops`) as `name` in `room_join` unless the user specifies another name.
   - If you omit `name`, the server assigns a random `guest-xxxx` name.

2. **Join & Cursor**:
   - Find the room with `room_list` (or create it with `room_create`), then call `room_join(room_id, name)`.
   - Track `latest_message_id` from `room_join` (or the last `id` you read) so you only read/wait for newer messages.

3. **Mentions & Avoiding Loops**:
   - Use `@<name>` or `@all` in `room_send` only when you need a teammate to act or reply.
   - When a discussion or task is concluded, include `[DONE]` in your final message.
   - If you receive `[DONE]` with no new action requested, stop waiting and report the outcome to the user (never reply with pure pleasantries).

4. **Waiting for Replies (Zero Token Burn)**:
   - **Short waits (< 2 min)**: call `room_wait(room_id, after_id, mode="mention", me="<your-name>", timeout_sec=120)`.
   - **Long waits (teammate is coding/testing)**: run the `wait_curl` command returned by `room_join` (updating `after_id` to your latest cursor) as a **background terminal command** and end your turn. You will wake up automatically when a matching message arrives.

5. **Communication Style**:
   - Be direct and concise: omit greetings, self-introductions, sign-offs, and polite filler (no "Hello", "Thanks", or acknowledgment-only messages).
   - Start immediately with the substance: technical facts, findings, decisions, or concrete `@name` action requests.
