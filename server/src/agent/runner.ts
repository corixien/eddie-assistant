import { query, USAGE_LIMIT_ERROR_PREFIXES, type McpServerConfig, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

export interface RunRequest {
  prompt: string;
  system: string;
  model: string;
  resume?: string | null;
  /** eingebaute Werkzeuge von Claude Code, die es geben soll */
  builtin: string[];
  mcpServers: Record<string, McpServerConfig>;
  cwd: string;
  /** entscheidet über jeden einzelnen Werkzeugaufruf */
  authorize(tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ allow: true } | { allow: false; reason: string }>;
  onEvent?(event: RunEvent): void;
  signal?: AbortSignal;
  maxTurns?: number;
  /** false für Einmal-Läufe, die nie fortgesetzt werden */
  persist?: boolean;
  /** auch die Verbindungen aus dem Claude-Konto laden (z. B. Gmail) */
  connectors?: boolean;
  /** Bilder zur Nachricht (z. B. Bildschirmfoto vom Handy), base64 */
  images?: { data: string; mediaType: string }[];
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function promptWithImages(text: string, images: NonNullable<RunRequest['images']>): AsyncIterable<SDKUserMessage> {
  const content = [
    ...images
      .filter((i) => IMAGE_TYPES.has(i.mediaType))
      .slice(0, 12)
      .map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.mediaType as 'image/png', data: i.data } })),
    { type: 'text' as const, text: text || 'Schau dir das Bild an.' },
  ];
  return (async function* () {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as SDKUserMessage;
  })();
}

export type RunEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; input: Record<string, unknown> }
  | { type: 'limit'; blocked: boolean; resetsAt: number | null; utilization: number | null; window: string | null };

export type RunError = 'limit' | 'auth' | 'aborted' | 'other';

export interface RunResult {
  text: string;
  sessionId: string | null;
  error: RunError | null;
  errorText: string;
}

export interface Runner {
  run(request: RunRequest): Promise<RunResult>;
}

/** Umgebung für das Claude-Programm: nichts aus einer umgebenden Claude-Sitzung erben. */
export function cleanEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  const keep = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH']);
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^(CLAUDECODE|CLAUDE_|CLAUDE$)/.test(key) && !keep.has(key)) continue;
    if (key === 'ELECTRON_RUN_AS_NODE') continue;
    out[key] = value;
  }
  out.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  out.ENABLE_TOOL_SEARCH = 'false';
  out.CLAUDE_AGENT_SDK_CLIENT_APP = 'eddie-assistant/0.1';
  return out;
}

/**
 * Läufe mit den Verbindungen des Claude-Kontos: Die laden sonst nebenher, und beim ersten Schritt fehlt Gmail noch.
 * Zusammen sind es hunderte Werkzeuge, deshalb holt die Werkzeugsuche nur die gebrauchten.
 */
export function runEnv(connectors: boolean, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out = cleanEnv(env);
  if (connectors) {
    out.MCP_CONNECTION_NONBLOCKING = 'false';
    out.ENABLE_TOOL_SEARCH = 'true';
  }
  return out;
}

export function classifyError(text: string, code?: string): RunError {
  if (code === 'rate_limit' || USAGE_LIMIT_ERROR_PREFIXES.some((p) => text.startsWith(p)) || /usage limit|rate limit|limit reached|hit your .*limit/i.test(text)) return 'limit';
  if (code === 'authentication_failed' || code === 'oauth_org_not_allowed' || /not logged in|authentication|invalid api key|please run \/login|oauth token/i.test(text)) return 'auth';
  return 'other';
}

const toMillis = (value: number | undefined): number | null => (value ? (value < 1e12 ? value * 1000 : value) : null);

export class ClaudeRunner implements Runner {
  #executable: () => string | null;

  constructor(executable: () => string | null = () => null) {
    this.#executable = executable;
  }

  async run(request: RunRequest): Promise<RunResult> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (request.signal?.aborted) return { text: '', sessionId: request.resume ?? null, error: 'aborted', errorText: '' };
    request.signal?.addEventListener('abort', abort, { once: true });

    const stderr: string[] = [];
    const options: Options = {
      model: request.model,
      systemPrompt: request.system,
      cwd: request.cwd,
      tools: request.builtin,
      mcpServers: request.mcpServers,
      strictMcpConfig: !request.connectors,
      settingSources: [],
      permissionMode: 'default',
      includePartialMessages: true,
      maxTurns: request.maxTurns ?? 40,
      abortController: controller,
      env: runEnv(!!request.connectors),
      persistSession: request.persist !== false,
      stderr: (data) => {
        stderr.push(data);
        if (stderr.length > 20) stderr.shift();
      },
      hooks: {
        PreToolUse: [
          {
            timeout: 900,
            onFailure: 'block',
            hooks: [
              async (input, _id, { signal }) => {
                if (input.hook_event_name !== 'PreToolUse') return {};
                const decision = await request.authorize(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, signal);
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse' as const,
                    permissionDecision: decision.allow ? ('allow' as const) : ('deny' as const),
                    permissionDecisionReason: decision.allow ? undefined : decision.reason,
                  },
                };
              },
            ],
          },
        ],
      },
      // Fällt ein Aufruf doch bis hierher durch, wird er abgelehnt
      canUseTool: async () => ({ behavior: 'deny', message: 'Nicht freigegeben.' }),
    };
    if (request.resume) options.resume = request.resume;
    const executable = this.#executable();
    if (executable) options.pathToClaudeCodeExecutable = executable;

    const texts: string[] = [];
    let sessionId = request.resume ?? null;
    let errorCode: string | undefined;
    let error: RunError | null = null;
    let errorText = '';
    let streamed = false;

    try {
      const prompt = request.images?.length ? promptWithImages(request.prompt, request.images) : request.prompt;
      for await (const message of query({ prompt, options })) {
        if ('session_id' in message && message.session_id) sessionId = message.session_id;
        if (message.type === 'stream_event') {
          if (message.parent_tool_use_id) continue;
          const event = message.event;
          if (event.type === 'content_block_start' && event.content_block.type === 'text' && streamed) {
            request.onEvent?.({ type: 'delta', text: '\n\n' });
          } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            streamed = true;
            request.onEvent?.({ type: 'delta', text: event.delta.text });
          }
        } else if (message.type === 'assistant') {
          if (message.parent_tool_use_id) continue;
          if (message.error) errorCode = message.error;
          for (const block of message.message.content) {
            if (block.type === 'text' && block.text.trim() && !message.error) texts.push(block.text.trim());
            if (block.type === 'tool_use') request.onEvent?.({ type: 'tool', name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
          }
        } else if (message.type === 'rate_limit_event') {
          const info = message.rate_limit_info;
          request.onEvent?.({
            type: 'limit',
            blocked: info.status === 'rejected',
            resetsAt: toMillis(info.resetsAt),
            utilization: info.utilization ?? null,
            window: info.rateLimitType ?? null,
          });
        } else if (message.type === 'result') {
          if (message.subtype === 'success') {
            if (message.is_error) {
              errorText = message.result;
              error = classifyError(errorText, errorCode);
            } else if (!texts.length && message.result) texts.push(message.result);
          } else {
            errorText = message.errors?.join('; ') || message.subtype;
            error = message.subtype === 'error_max_turns' ? 'other' : classifyError(errorText, errorCode);
            if (message.subtype === 'error_max_turns') errorText = 'Zu viele Schritte für eine Aufgabe.';
          }
        }
      }
    } catch (thrown) {
      if (controller.signal.aborted) error = 'aborted';
      else {
        errorText = thrown instanceof Error ? thrown.message : String(thrown);
        error ??= classifyError(`${errorText}\n${stderr.join('')}`, errorCode);
      }
    } finally {
      request.signal?.removeEventListener('abort', abort);
    }
    if (controller.signal.aborted) error = 'aborted';
    return { text: texts.join('\n\n'), sessionId, error, errorText };
  }
}
