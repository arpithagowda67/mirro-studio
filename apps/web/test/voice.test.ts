import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { startApi, type TestApi } from "../../server/test/helpers.ts";
import { boardInDatabase, setupBoard } from "../../server/test/live-helpers.ts";
import { overlaps } from "../src/canvas/geometry.ts";
import { createCanvasStore } from "../src/canvas/store.ts";
import { addNotes, createVoice, deviceRecognition, MAX_NOTES, noteTexts, type RecognitionClass } from "../src/canvas/voice.ts";
import { closeEveryone, openCanvas } from "./live-helpers.ts";

/** Stands in for the browser's recognition. Tests decide what it hears. */
class Speech {
  static availability = "available";
  static installs = true;
  static made: Speech[] = [];
  static available = vi.fn(async (_: unknown) => Speech.availability);
  static install = vi.fn(async (_: unknown) => Speech.installs);
  lang = ""; continuous = false; interimResults = false; processLocally = false;
  onstart: any; onresult: any; onerror: any; onend: any;
  start = vi.fn(); stop = vi.fn(); abort = vi.fn();
  constructor() {
    Speech.made.push(this);
  }
  hear(...results: [string, boolean][]) {
    this.onresult?.({ results: results.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) });
  }
}
beforeEach(() => {
  Speech.availability = "available";
  Speech.installs = true;
  Speech.made = [];
  vi.clearAllMocks();
});
async function setup() {
  const voice = createVoice(Speech as unknown as RecognitionClass, "en-IN", 30);
  await voice.check();
  return { voice, s: () => voice.state.getState() };
}
async function listening() {
  const { voice, s } = await setup();
  voice.start();
  const mic = Speech.made.at(-1)!;
  mic.onstart();
  return { voice, s, mic };
}

it("uses the microphone only between start and stop, and only on the device", async () => {
  const { voice, s } = await setup();
  expect(Speech.available).toHaveBeenCalledWith({ langs: ["en-IN"], processLocally: true });
  expect(Speech.made).toHaveLength(0);
  voice.start();
  voice.start();
  const [mic] = Speech.made;
  expect(Speech.made).toHaveLength(1);
  expect(mic).toMatchObject({ lang: "en-IN", processLocally: true, continuous: true, interimResults: true });
  expect(s().status).toBe("starting");
  mic!.onstart();
  expect(s().status).toBe("listening");
  voice.stop();
  expect(s().status).toBe("stopping");
  expect(mic!.stop).toHaveBeenCalledOnce();
  mic!.hear(["the last words", true]);
  mic!.onend();
  expect(s()).toMatchObject({ status: "idle", text: "the last words", heard: "", problem: null });
});

it("shows words as they are heard and never repeats any", async () => {
  const { voice, s, mic } = await listening();
  mic.hear(["fix the", false]);
  expect(s()).toMatchObject({ heard: "fix the", text: "" });
  mic.hear(["fix the checkout", true], [" plan", false]);
  mic.hear(["fix the checkout", true], [" plan the sale", true]);
  mic.hear(["fix the checkout", true], [" plan the sale", true]);
  voice.stop();
  const late = mic.onresult;
  mic.onend();
  late({ results: [] });
  expect(s().text).toBe("fix the checkout\nplan the sale");
  expect(mic.onresult).toBeNull();
});

it("adds a second recording to the corrected text of the first", async () => {
  const { voice, s, mic } = await listening();
  mic.hear(["male the list", true]);
  voice.stop();
  mic.onend();
  voice.setText("Mail the list\n");
  voice.start();
  const again = Speech.made[1]!;
  again.onstart();
  again.hear(["call Mira", true]);
  voice.stop();
  again.onend();
  expect(s().text).toBe("Mail the list\ncall Mira");
  expect(noteTexts(" One \n\n  Two\n")).toEqual(["One", "Two"]);
});

it.each([
  ["not-allowed", /microphone is blocked/],
  ["audio-capture", /No microphone/],
  ["no-speech", /No speech/],
  ["something-new", /stopped working/],
])("explains the error %s and can start again", async (error, message) => {
  const { voice, s, mic } = await listening();
  mic.onerror({ error });
  mic.onend();
  expect(s().status).toBe("idle");
  expect(s().problem).toMatch(message);
  voice.start();
  expect(s()).toMatchObject({ status: "starting", problem: null });
});

it("keeps the words of an interrupted recording and says so", async () => {
  const { s, mic } = await listening();
  mic.hear(["half a sen", false]);
  mic.onend();
  expect(s()).toMatchObject({ status: "idle", text: "half a sen" });
  expect(s().problem).toMatch(/interrupted/);
});

it("says when stopping found no words, and doesn't wait forever for the end", async () => {
  const first = await listening();
  first.voice.stop();
  first.mic.onend();
  expect(first.s().problem).toMatch(/No speech/);
  const { voice, s, mic } = await listening();
  mic.hear(["some words", false]);
  voice.stop();
  await expect.poll(() => s().status).toBe("idle");
  expect(s().text).toBe("some words");
  expect(mic.abort).toHaveBeenCalled();
});

it("switches the microphone off and lets go of it when closed", async () => {
  const { voice, s, mic } = await listening();
  mic.hear(["kept", true]);
  voice.close();
  expect(mic.abort).toHaveBeenCalledOnce();
  expect([mic.onstart, mic.onresult, mic.onerror, mic.onend]).toEqual([null, null, null, null]);
  expect(s()).toMatchObject({ status: "idle", text: "kept", problem: null });
});

it("never records in a browser that can't do it on the device", async () => {
  expect(deviceRecognition()).toBeUndefined();
  const none = createVoice(undefined);
  none.start();
  expect(none.state.getState()).toMatchObject({ support: "unsupported", status: "idle" });
  // Like Edge: it has the functions, but only recognises speech online.
  Speech.availability = "unavailable";
  const { voice, s } = await setup();
  voice.start();
  expect(s().support).toBe("unsupported");
  expect(Speech.made).toHaveLength(0);
});

it("downloads a language only when asked to", async () => {
  Speech.availability = "downloadable";
  Speech.installs = false;
  const { voice, s } = await setup();
  expect(s().support).toBe("download");
  expect(Speech.install).not.toHaveBeenCalled();
  await voice.download();
  expect(s()).toMatchObject({ support: "download", problem: expect.stringMatching(/could not be downloaded/) });
  Speech.installs = true;
  await voice.download();
  expect(s()).toMatchObject({ support: "ready", problem: null });
});

it("places notes in view without covering each other or anything else", () => {
  const store = createCanvasStore({}, false);
  store.setState({ screen: { w: 1000, h: 800 } });
  const texts = ["A", "B".repeat(400), "C", "D", "E"];
  expect(addNotes(store, texts)).toBe(true);
  expect(addNotes(store, ["F"])).toBe(true);
  const notes = Object.values(store.getState().objects);
  expect(notes.map((n) => n.text).sort()).toEqual([...texts, "F"].sort());
  for (const a of notes) for (const b of notes) if (a !== b) expect(overlaps(a, b)).toBe(false);
  expect(addNotes(store, [])).toBe(false);
  expect(addNotes(store, Array(MAX_NOTES + 1).fill("x"))).toBe(false);
  const viewer = createCanvasStore({}, true);
  expect(addNotes(viewer, ["x"])).toBe(false);
  expect(viewer.getState().objects).toEqual({});
});

let api: TestApi;
beforeAll(async () => void (api = await startApi()));
afterEach(closeEveryone);
afterAll(() => api.stop());

it("shares the notes with everyone as one edit, which one undo takes back and one redo returns", async () => {
  const board = await setupBoard(api);
  const asha = await openCanvas(api, board.boardId, board.editor);
  const olga = await openCanvas(api, board.boardId, board.owner);
  const others = olga.add("sticky", 0);
  await expect.poll(() => asha.s().objects[others]).toBeTruthy();
  addNotes(asha.store, ["One", "Two", "Three"]);
  await asha.allSaved();
  const all = asha.s().objects;
  expect(Object.keys(all)).toHaveLength(4);
  await olga.shows(all);
  expect(await boardInDatabase(api, board.boardId)).toEqual(all);
  asha.s().undo();
  await asha.allSaved();
  await expect.poll(() => Object.keys(olga.s().objects)).toEqual([others]);
  asha.s().redo();
  await olga.shows(all);
});
