/** Datenformen, die Server, PC-App und Handy-App miteinander austauschen. */

export type DeviceKind = 'pc' | 'phone';

export interface ChatMessage {
  id: number;
  ts: number;
  role: 'user' | 'eddie' | 'system';
  text: string;
  /** z. B. 'voice', 'call', 'briefing' */
  kind?: string | null;
}

export type ItemLevel = 'none' | 'list' | 'hint' | 'call';

export interface Item {
  id: number;
  source: string;
  ts: number;
  title: string;
  body: string;
  level: ItemLevel;
  summary: string;
  done: boolean;
}

export interface Reminder {
  id: number;
  due: number;
  kind: 'remind' | 'check';
  text: string;
  urgency: Urgency;
  repeat: 'daily' | 'weekly' | null;
}

export type Urgency = 'normal' | 'high';

export interface Call {
  id: number;
  created: number;
  text: string;
  urgency: Urgency;
  state: 'held' | 'ringing' | 'waiting' | 'accepted' | 'declined' | 'missed' | 'answered';
  attempts: number;
  reason?: string | null;
  reply?: string | null;
}

export interface Approval {
  id: string;
  created: number;
  title: string;
  detail: string;
  tool: string;
  /** true, wenn „immer erlauben“ angeboten werden darf */
  canRemember: boolean;
}

export interface Status {
  version: string;
  uptime: number;
  model: string;
  backgroundModel: string;
  busy: boolean;
  limit: { blockedUntil: number | null; utilization: number | null; type: string | null };
  devices: { id: string; name: string; kind: DeviceKind; online: boolean; lastSeen: number }[];
  watchers: { id: string; name: string; enabled: boolean; lastRun: number | null; error: string | null }[];
  keeper: 'off' | 'locked' | 'ready' | 'unreachable';
  quiet: string | null;
}

export interface Today {
  calls: Call[];
  reminders: Reminder[];
  items: Item[];
  approvals: Approval[];
}

export interface BrainEntry {
  path: string;
  dir: boolean;
  size: number;
  modified: number;
}

export const PROTOCOL_VERSION = 1;
