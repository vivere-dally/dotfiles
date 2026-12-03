import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HUNGRY_AFTER_MS, PermitClient, permitAlive, permitStatus, permitStop, statusMarkdown, type Footprint } from "../lib/permits.ts";
import { servePermits, type PermitServer } from "../lib/permit-server.ts";

const f = (ram: number, cpu = ram): Footprint => ({ ram, cpu });

let socket: string;
let now: number;
let server: PermitServer | undefined;

beforeEach(() => {
  socket = join(tmpdir(), `bell-labs-permit-server-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);
  now = 1_000_000;
});

afterEach(async () => {
  await server?.close();
  server = undefined;
});

const serve = async (budget = f(100)) => {
  server = await servePermits(socket, budget, { log: () => {}, now: () => now });
};
const open = async (who: string, foot = f(10)) => {
  const client = await PermitClient.open(socket);
  return { client, answer: await client.take(who, foot) };
};
const until = async (condition: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    if (await condition()) return;
    await Bun.sleep(20);
  }
  throw new Error("the condition did not come");
};

describe("the permit server", () => {
  test("a run that fits gets its permit at once, and the close of its connection releases it", async () => {
    await serve({ ram: 100, cpu: 1000 });
    const { client, answer } = await open("api-264 api:go test", f(30, 300));
    expect(answer).toEqual({ op: "ok", id: 1 });
    const status = await permitStatus(socket);
    expect([status.budget, status.held, status.free]).toEqual([f(100, 1000), f(30, 300), f(70, 700)]);
    expect(status.holders).toEqual([{ id: 1, who: "api-264 api:go test", foot: f(30, 300) }]);
    client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
  });

  test("a run that does not fit waits, and enters when the holder closes", async () => {
    await serve();
    const a = await open("a", f(70));
    expect(a.answer.op).toBe("ok");
    const b = await open("b", f(50));
    expect(b.answer).toEqual({ op: "wait", foot: f(50) });
    const waiting = await permitStatus(socket);
    expect(waiting.queue).toEqual([{ who: "b", foot: f(50), waitedMs: 0, hungry: false }]);
    now += 5_000;
    expect((await permitStatus(socket)).queue[0].waitedMs).toBe(5_000);
    a.client.close();
    expect(await b.client.lines.next()).toEqual({ op: "ok", id: 2 });
    expect((await permitStatus(socket)).queue).toEqual([]);
    b.client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
  });

  test("a foot above the budget is capped to the budget, so a history that predates a change of permits.json is not refused", async () => {
    await serve({ ram: 100, cpu: 1000 });
    const { client, answer } = await open("api:go test", f(200, 2000));
    expect(answer).toEqual({ op: "ok", id: 1 });
    expect((await permitStatus(socket)).held).toEqual(f(100, 1000));
    client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
    const holder = await open("holder", f(70, 700));
    expect(holder.answer.op).toBe("ok");
    const waiting = await open("api:go test", f(200, 2000));
    expect(waiting.answer).toEqual({ op: "wait", foot: f(100, 1000) });
    holder.client.close();
    expect(await waiting.client.lines.next()).toEqual({ op: "ok", id: 3 });
    waiting.client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
  });

  test("a run that fits goes past a larger head, unless the head is hungry", async () => {
    await serve();
    const a = await open("a", f(60));
    const b = await open("big", f(50));
    expect(b.answer.op).toBe("wait");
    const c = await open("small", f(20));
    expect(c.answer.op).toBe("ok");
    now += HUNGRY_AFTER_MS;
    expect((await permitStatus(socket)).queue).toEqual([{ who: "big", foot: f(50), waitedMs: HUNGRY_AFTER_MS, hungry: true }]);
    const d = await open("later", f(10));
    expect(d.answer.op).toBe("wait");
    a.client.close();
    expect(await b.client.lines.next()).toEqual({ op: "ok", id: 3 });
    expect(await d.client.lines.next()).toEqual({ op: "ok", id: 4 });
    for (const client of [b.client, c.client, d.client]) client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
  });

  test("a waiting run that disconnects leaves the queue, and a connection takes one permit", async () => {
    await serve();
    const a = await open("a", f(70));
    const b = await open("b", f(50));
    b.client.socket.write(`${JSON.stringify({ op: "take", who: "b again", foot: f(1) })}\n`);
    expect(await b.client.lines.next()).toEqual({ op: "error", reason: "a connection takes one permit" });
    await until(async () => (await permitStatus(socket)).queue.length === 0);
    a.client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
  });

  test("release frees the permit, a bad line is an error that ends the connection, and stop ends the server", async () => {
    await serve();
    const { client } = await open("a");
    client.socket.write(`${JSON.stringify({ op: "release" })}\n`);
    expect(await client.lines.next()).toEqual({ op: "released" });
    expect((await permitStatus(socket)).held).toEqual(f(0));
    for (const [text, reason] of [
      ["nonsense\n", "not a JSON line"],
      [`${JSON.stringify({ op: "fly" })}\n`, "no op fly"],
      [`${JSON.stringify({ op: "take", who: 1 })}\n`, "take gives a who and a foot { ram, cpu }"],
    ]) {
      const other = await PermitClient.open(socket);
      other.socket.write(text);
      expect(await other.lines.next()).toEqual({ op: "error", reason });
    }
    await permitStop(socket);
    await until(async () => !(await permitAlive(socket)));
  });

  test("stop refuses while a permit is held or a run waits, and ends the server on a quiet book", async () => {
    await serve();
    const a = await open("a", f(70));
    const b = await open("b", f(50));
    expect(b.answer.op).toBe("wait");
    expect(await permitStop(socket)).toEqual({ stopped: false, reason: `${socket} holds 1 permit(s), and 1 run(s) wait. Stop it when they end.` });
    expect(await permitAlive(socket)).toBe(true);
    a.client.close();
    expect(await b.client.lines.next()).toEqual({ op: "ok", id: 2 });
    expect(await permitStop(socket)).toEqual({ stopped: false, reason: `${socket} holds 1 permit(s), and 0 run(s) wait. Stop it when they end.` });
    b.client.close();
    await until(async () => (await permitStatus(socket)).holders.length === 0);
    expect(await permitStop(socket)).toEqual({ stopped: true });
    await until(async () => !(await permitAlive(socket)));
  });

  test("a second server on a live socket is refused, and a stale socket file is removed", async () => {
    await serve();
    await expect(servePermits(socket, f(100), { log: () => {}, now: () => now })).rejects.toThrow(`a permit server already serves ${socket}`);
    await server?.close();
    server = undefined;
    writeFileSync(socket, "");
    await serve();
    expect(await permitAlive(socket)).toBe(true);
  });

  test("status as Markdown shows the budget, each permit, and the queue with its head", async () => {
    await serve();
    const a = await open("api-264 api:go test", f(60));
    const b = await open("api-265 api:vitest run", f(50));
    expect(b.answer.op).toBe("wait");
    now += HUNGRY_AFTER_MS;
    expect(statusMarkdown(await permitStatus(socket)).split("\n")).toEqual([
      "Budget: 100 MiB, 100% of a core. Held: 60 MiB, 60% of a core. Free: 40 MiB, 40% of a core.",
      "",
      "| Permit | Who | Reserved |",
      "| --- | --- | --- |",
      "| 1 | api-264 api:go test | 60 MiB, 60% of a core |",
      "",
      "| Queue | Who | Reserved | Waited |",
      "| --- | --- | --- | --- |",
      "| head, nothing passes it | api-265 api:vitest run | 50 MiB, 50% of a core | 60 s |",
    ]);
    a.client.close();
    b.client.close();
  });
});
