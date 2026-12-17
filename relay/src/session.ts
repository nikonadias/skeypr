/**
 * SessionDO — one Durable Object per relay session (idFromName(sessionId)).
 *
 * Direction of connections (Clauder pattern):
 *   - Desktop connects OUTBOUND only: it opens a WebSocket (GET /connect) or
 *     long-polls for commands (GET /commands). The relay never connects to the
 *     desktop; no inbound ports on user machines.
 *   - Phone POSTs commands (POST /command) and reads results (GET /results,
 *     long-poll with ?after=<seq> cursor).
 *
 * The Worker fetch handler authenticates + scopes tokens before forwarding
 * here, passing the verified role in the X-Skeypr-Role header. The DO itself
 * trusts that header only because it is unreachable except via the Worker.
 */

export interface RelayCommand {
  seq: number;
  id: string;
  /** unix ms */
  at: number;
  payload: unknown;
}

export interface RelayResult {
  seq: number;
  commandId: string | null;
  /** unix ms */
  at: number;
  payload: unknown;
}

const LONG_POLL_MS = 20_000;

interface Waiter {
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export class SessionDO implements DurableObject {
  private state: DurableObjectState;
  private desktopSocket: WebSocket | null = null;
  private commandWaiters: Waiter[] = [];
  private resultWaiters: Waiter[] = [];

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const role = request.headers.get('X-Skeypr-Role');
    const path = url.pathname;

    // Desktop endpoints
    if (role === 'desktop') {
      if (path === '/connect' && request.headers.get('Upgrade') === 'websocket') {
        return this.handleDesktopWebSocket();
      }
      if (path === '/commands' && request.method === 'GET') {
        return this.handleDesktopPoll(url);
      }
      if (path === '/result' && request.method === 'POST') {
        return this.handleDesktopResult(request);
      }
      return json({ error: 'not_found' }, 404);
    }

    // Phone endpoints
    if (role === 'phone') {
      if (path === '/command' && request.method === 'POST') {
        return this.handlePhoneCommand(request);
      }
      if (path === '/results' && request.method === 'GET') {
        return this.handlePhoneResults(url);
      }
      return json({ error: 'not_found' }, 404);
    }

    return json({ error: 'forbidden' }, 403);
  }

  // --- storage helpers -------------------------------------------------------

  private async nextSeq(counter: 'commandSeq' | 'resultSeq'): Promise<number> {
    const current = (await this.state.storage.get<number>(counter)) ?? 0;
    const next = current + 1;
    await this.state.storage.put(counter, next);
    return next;
  }

  private async readQueue<T>(key: 'commands' | 'results'): Promise<T[]> {
    return (await this.state.storage.get<T[]>(key)) ?? [];
  }

  private wake(waiters: Waiter[]): void {
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.resolve();
    }
  }

  private waitForWake(waiters: Waiter[]): Promise<void> {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          resolve();
        }, LONG_POLL_MS),
      };
      waiters.push(waiter);
    });
  }

  // --- desktop: outbound WebSocket --------------------------------------------

  private async handleDesktopWebSocket(): Promise<Response> {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    // Replace any previous connection (single desktop per session, v0).
    if (this.desktopSocket) {
      try {
        this.desktopSocket.close(1012, 'replaced');
      } catch {
        // already closed
      }
    }
    this.desktopSocket = server;

    server.addEventListener('message', (event) => {
      void this.acceptResultMessage(event.data);
    });
    const clear = () => {
      if (this.desktopSocket === server) this.desktopSocket = null;
    };
    server.addEventListener('close', clear);
    server.addEventListener('error', clear);

    // Flush queued commands to the freshly connected desktop.
    const queued = await this.readQueue<RelayCommand>('commands');
    for (const command of queued) {
      server.send(JSON.stringify({ type: 'command', command }));
    }
    await this.state.storage.put('commands', []);

    return new Response(null, { status: 101, webSocket: client });
  }

  private async acceptResultMessage(data: string | ArrayBuffer): Promise<void> {
    try {
      const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
      const parsed = JSON.parse(text) as { commandId?: string; payload?: unknown };
      await this.pushResult(parsed.commandId ?? null, parsed.payload);
    } catch {
      // malformed frame — drop
    }
  }

  // --- desktop: long-poll fallback ---------------------------------------------

  private async handleDesktopPoll(url: URL): Promise<Response> {
    const after = Number(url.searchParams.get('after') ?? '0');
    let commands = (await this.readQueue<RelayCommand>('commands')).filter((c) => c.seq > after);
    if (commands.length === 0) {
      await this.waitForWake(this.commandWaiters);
      commands = (await this.readQueue<RelayCommand>('commands')).filter((c) => c.seq > after);
    }
    return json({ commands });
  }

  private async handleDesktopResult(request: Request): Promise<Response> {
    let body: { commandId?: string; payload?: unknown };
    try {
      body = (await request.json()) as { commandId?: string; payload?: unknown };
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    const result = await this.pushResult(body.commandId ?? null, body.payload);
    return json({ ok: true, seq: result.seq });
  }

  private async pushResult(commandId: string | null, payload: unknown): Promise<RelayResult> {
    const result: RelayResult = {
      seq: await this.nextSeq('resultSeq'),
      commandId,
      at: Date.now(),
      payload,
    };
    const results = await this.readQueue<RelayResult>('results');
    results.push(result);
    // Keep a bounded backlog (v0: last 100 results).
    await this.state.storage.put('results', results.slice(-100));
    this.wake(this.resultWaiters);
    return result;
  }

  // --- phone -----------------------------------------------------------------

  private async handlePhoneCommand(request: Request): Promise<Response> {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return json({ error: 'invalid_json' }, 400);
    }
    const command: RelayCommand = {
      seq: await this.nextSeq('commandSeq'),
      id: crypto.randomUUID(),
      at: Date.now(),
      payload,
    };

    if (this.desktopSocket) {
      // Desktop is live over WebSocket: deliver immediately.
      try {
        this.desktopSocket.send(JSON.stringify({ type: 'command', command }));
        return json({ ok: true, commandId: command.id, delivered: 'websocket' });
      } catch {
        this.desktopSocket = null;
      }
    }

    // Queue for long-poll pickup.
    const commands = await this.readQueue<RelayCommand>('commands');
    commands.push(command);
    await this.state.storage.put('commands', commands.slice(-100));
    this.wake(this.commandWaiters);
    return json({ ok: true, commandId: command.id, delivered: 'queued' });
  }

  private async handlePhoneResults(url: URL): Promise<Response> {
    const after = Number(url.searchParams.get('after') ?? '0');
    let results = (await this.readQueue<RelayResult>('results')).filter((r) => r.seq > after);
    if (results.length === 0) {
      await this.waitForWake(this.resultWaiters);
      results = (await this.readQueue<RelayResult>('results')).filter((r) => r.seq > after);
    }
    return json({ results });
  }
}
