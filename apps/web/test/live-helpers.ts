import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { expect } from "vitest";
import type { TestApi } from "../../server/test/helpers.ts";
import { connectCanvas, createLiveCanvas } from "../src/canvas/connectCanvas.ts";
import { createLiveBoard } from "../src/canvas/live.ts";
import type { CanvasStore } from "../src/canvas/store.ts";
import type { ObjectType } from "../src/canvas/types.ts";

/** One person's network. It can be cut, or go silent without either side noticing. */
export async function startNetwork(target: { url: string }) {
  const pipes = new Set<Socket>();
  let port = Number(new URL(target.url).port);
  let up = true;
  let silent = false;
  let connections = 0;
  let holding = false;
  const server = createServer((near) => {
    if (!up) return void near.destroy();
    connections++;
    const far = connect(port, "localhost");
    for (const [from, to] of [[near, far], [far, near]] as const) {
      pipes.add(from);
      from.on("data", (data) => {
        // The message that ends a WebSocket connection has four bytes and begins with this one.
        const ends = holding && from === far && data.at(-4) === 0x88;
        if (!silent) to.write(ends ? data.subarray(0, -4) : data);
      });
      from.on("error", () => {});
      from.on("close", () => (pipes.delete(from), to.destroy()));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return {
    url: `ws://localhost:${(server.address() as AddressInfo).port}/api/live`,
    get connections() {
      return connections;
    },
    cut() {
      up = false;
      for (const pipe of pipes) pipe.destroy();
    },
    /** `to` is for a server that has moved. */
    restore(to?: { url: string }) {
      if (to) port = Number(new URL(to.url).port);
      up = true;
    },
    /** Passes everything on except for the end of the connection, as some proxies do. */
    holdEnd: () => void (holding = true),
    goSilent: (value: boolean) => void (silent = value),
    close() {
      this.cut();
      server.close();
    },
  };
}

const open = new Set<() => void>();
export function closeEveryone() {
  for (const close of open) close();
  open.clear();
}

/** Someone with the board open in the real canvas, minus the drawing on screen. */
export async function openCanvas(api: TestApi, boardId: string, user: { id?: string; token: string }, { silenceMs = 15_000 } = {}) {
  const network = await startNetwork(api);
  const token = { value: user.token as string | null };
  const live = createLiveBoard({
    userId: user.id ?? "someone", boardId, url: network.url, getToken: () => token.value, retryMs: { first: 30, longest: 200 }, silenceMs,
  });
  open.add(() => (live.close(), network.close()));
  await expect.poll(() => live.state.getState().loaded || live.state.getState().ended).toBeTruthy();
  const store: CanvasStore = createLiveCanvas(live);
  const leavePage = connectCanvas(store, live);
  const s = () => store.getState();
  return {
    live, network, token, s, store, leavePage,
    status: () => live.state.getState(),
    add(type: ObjectType = "sticky", x = 0) {
      const o = s().build(type, { x, y: 0, w: 100, h: 100 });
      s().edit({ [o.id]: o });
      return o.id;
    },
    type(id: string, text: string) {
      s().startEdit(id);
      s().preview({ [id]: { text } });
      s().finishEdit();
    },
    text: (id: string) => s().objects[id]?.text,
    remove: (id: string) => s().edit({ [id]: null }),
    allSaved: () =>
      expect.poll(() => live.state.getState()).toMatchObject({ connected: true, unsaved: false }),
    goOffline: () => {
      network.cut();
      return expect.poll(() => live.state.getState().connected).toBe(false);
    },
    goOnline(to?: { url: string }) {
      network.restore(to);
      return expect.poll(() => live.state.getState().connected).toBe(true);
    },
    shows: (objects: unknown) => expect.poll(() => s().objects).toEqual(objects),
  };
}
export type Person = Awaited<ReturnType<typeof openCanvas>>;
