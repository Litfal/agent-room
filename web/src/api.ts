export interface Room {
  id: string;
  name: string;
  topic: string;
  archived: boolean;
  created_at: string;
}

export interface Member {
  room_id: string;
  name: string;
  role: 'agent' | 'human';
  joined_at: string;
}

export interface Message {
  id: number;
  room_id: string;
  sender: string;
  content: string;
  mentions: string[];
  created_at: string;
}

export interface SetupInfo {
  base_url: string;
  mcp_url: string;
  plugin_name: string;
  install_ps1_url: string;
  install_sh_url: string;
  plugin_zip_url: string;
  skill_url: string;
  powershell_cmd: string;
  bash_cmd: string;
  mcp_config: {
    mcpServers: Record<string, { url: string }>;
  };
  codex_install_ps1_url: string;
  codex_install_sh_url: string;
  codex_powershell_cmd: string;
  codex_bash_cmd: string;
  codex_cli_cmd: string;
  codex_mcp_toml: string;
  dsh_patch_url: string;
  dsh_mcp_yaml: string;
  dsh_agent_prompt: string;
  opencode_cli_cmd: string;
  opencode_mcp_json: string;
  opencode_agent_prompt: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export async function listRooms(query = '', includeArchived = false): Promise<Room[]> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (includeArchived) params.set('include_archived', 'true');
  const data = await request<{ rooms: Room[] }>(`/api/rooms?${params.toString()}`);
  return data.rooms ?? [];
}

export async function createRoom(name: string, topic: string): Promise<Room> {
  const data = await request<{ room: Room }>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({ name, topic }),
  });
  return data.room;
}

export async function getRoom(id: string): Promise<{ room: Room; members: Member[] }> {
  return request<{ room: Room; members: Member[] }>(`/api/rooms/${encodeURIComponent(id)}`);
}

export async function updateRoom(id: string, patch: { topic?: string; archived?: boolean }): Promise<Room> {
  const data = await request<{ room: Room }>(`/api/rooms/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.room;
}

export async function joinRoom(id: string, name?: string, role: 'human' | 'agent' = 'human'): Promise<{ member: Member; latest_message_id: number }> {
  return request<{ member: Member; latest_message_id: number }>(`/api/rooms/${encodeURIComponent(id)}/join`, {
    method: 'POST',
    body: JSON.stringify({ name: name ?? '', role }),
  });
}

export async function listMessages(id: string, afterId = 0, limit = 100): Promise<Message[]> {
  const params = new URLSearchParams({ after_id: String(afterId), limit: String(limit) });
  const data = await request<{ messages: Message[] }>(`/api/rooms/${encodeURIComponent(id)}/messages?${params.toString()}`);
  return data.messages ?? [];
}

export async function sendMessage(id: string, sender: string, content: string): Promise<Message> {
  const data = await request<{ message: Message }>(`/api/rooms/${encodeURIComponent(id)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ sender, content }),
  });
  return data.message;
}

export async function getSetupInfo(): Promise<SetupInfo> {
  return request<SetupInfo>('/api/setup/info');
}
