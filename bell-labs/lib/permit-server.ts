import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { fmt, HUNGRY_AFTER_MS, isFootprint, Ledger, type Footprint, permitAlive, permitLogPath, PermitQueue, type PermitStatus, withinBudget } from "./permits.ts";

export type PermitServerOpts = { log: (line: string) => void; now: () => number };
export const DEFAULT_PERMIT_SERVER_OPTS: PermitServerOpts = { log: (line) => process.stderr.write(`${line}\n`), now: () => Date.now() };

export type PermitServer = { close: () => Promise<void> };

type Client = { socket: Socket };
type Held = { id: number; who: string; foot: Footprint };

const line = (message: unknown): string => `${JSON.stringify(message)}\n`;

/**
 * Serves the permits of one machine on a Unix socket. Each line is a JSON message: `take` with a `who`
 * and a `foot`, `release`, `status`, or `stop`. Each reservation is at most the budget. A connection
 * takes at most one permit and holds it until it ends: the FIN of the client is the release, thus a
 * crashed agent gives its permit back. One process serves each connection, thus each step sees the
 * book after the step before it. The log of the server starts again each time a server takes the socket.
 */
export const servePermits = async (path: string, budget: Footprint, opts: PermitServerOpts = DEFAULT_PERMIT_SERVER_OPTS): Promise<PermitServer> => {
  const ledger = new Ledger(budget);
  const queue = new PermitQueue<Client>();
  const held = new Map<Socket, Held>();
  const sockets = new Set<Socket>();
  const log = (event: string, who: string, foot: Footprint) => opts.log(`${new Date(opts.now()).toISOString()} ${event} ${who} ${fmt(foot)}`);

  const status = (): PermitStatus => {
    const now = opts.now();
    const head = queue.head;
    return {
      op: "status",
      budget,
      held: ledger.held,
      free: ledger.free,
      holders: ledger.holders(),
      queue: queue.items().map((w) => ({ who: w.who, foot: w.foot, waitedMs: now - w.arrived, hungry: w === head && now - w.arrived >= HUNGRY_AFTER_MS })),
    };
  };

  const admit = (): void => {
    for (const w of queue.drain(opts.now(), ledger, HUNGRY_AFTER_MS)) {
      held.set(w.value.socket, { id: w.permit, who: w.who, foot: w.foot });
      w.value.socket.write(line({ op: "ok", id: w.permit }));
      log("ok", w.who, w.foot);
    }
  };

  const drop = (socket: Socket) => {
    sockets.delete(socket);
    const permit = held.get(socket);
    if (permit) {
      ledger.release(permit.id);
      held.delete(socket);
      log("release", permit.who, permit.foot);
    }
    queue.remove((w) => w.value.socket === socket);
    admit();
  };

  const onLine = (socket: Socket, text: string) => {
    const fail = (reason: string) => socket.end(line({ op: "error", reason }));
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return fail("not a JSON line");
    }
    // Each field is read and checked below, thus a line of another shape ends with an error.
    const message = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    switch (message.op) {
      case "take": {
        if (typeof message.who !== "string" || !isFootprint(message.foot)) return fail("take gives a who and a foot { ram, cpu }");
        // The server owns the budget. A reservation above it, from a history that predates a change of permits.json, becomes the budget.
        const foot = withinBudget({ ram: message.foot.ram, cpu: message.foot.cpu }, budget);
        if (held.has(socket) || queue.items().some((w) => w.value.socket === socket)) return fail("a connection takes one permit");
        queue.push({ who: message.who, foot, arrived: opts.now(), value: { socket } });
        admit();
        if (held.has(socket)) return;
        log("wait", message.who, foot);
        return void socket.write(line({ op: "wait", foot }));
      }
      case "release":
        drop(socket);
        return socket.end(line({ op: "released" }));
      case "status":
        return socket.end(line(status()));
      case "stop": {
        // A stop drops the reservations of the runs in progress, thus it waits for a quiet book.
        const holders = ledger.holders().length;
        const waiters = queue.items().length;
        if (holders > 0 || waiters > 0) return fail(`${path} holds ${holders} permit(s), and ${waiters} run(s) wait. Stop it when they end.`);
        opts.log(`${new Date(opts.now()).toISOString()} stop ${path}`);
        return socket.end(line({ op: "stopped" }), () => void close());
      }
      default:
        return fail(`no op ${String(message.op)}`);
    }
  };

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (text) => {
      buffer += text;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        onLine(socket, buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
      }
    });
    socket.on("error", () => drop(socket));
    // The FIN of the client is the release. The writable side stays open until it is ended here, and `close` waits for both sides.
    socket.on("end", () => {
      socket.end();
      drop(socket);
    });
    socket.on("close", () => drop(socket));
  });

  if (existsSync(path)) {
    if (await permitAlive(path)) throw new Error(`a permit server already serves ${path}`);
    rmSync(path);
  }
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(path, () => {
      server.off("error", fail);
      ok();
    });
  });
  // The log starts here, with the server that holds the socket. A second server that lost the socket appends its error and ends.
  closeSync(openSync(permitLogPath(path), "w"));
  const close = () =>
    new Promise<void>((ok) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => {
        rmSync(path, { force: true });
        ok();
      });
    });
  opts.log(`${new Date(opts.now()).toISOString()} serving ${path}, budget ${fmt(budget)}`);
  return { close };
};
