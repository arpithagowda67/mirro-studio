import { randomUUID } from "node:crypto";
import type { Person, PersonChange, Presence, ServerMessage } from "@mirro/board";

/** What this needs to know of a connection. */
export interface Participant {
  name: string;
  color: string;
  send(message: ServerMessage): void;
  /** True while much of what was sent before has not reached the browser yet. */
  isBehind(): boolean;
}

/** Everyone gets at most one message per this time, however many people move and however fast. */
const FLUSH_MS = 50;

/**
 * Who is on one board right now, where they point, what they have selected and what they are dragging.
 * None of it is saved: it exists only in memory, for as long as the connection lasts.
 */
export class PresenceBoard<P extends Participant> {
  readonly #people = new Map<P, Person>();
  /** What has changed since the last message. */
  #changes = new Map<P, PersonChange>();
  #left: string[] = [];
  /** Connections that were too slow for the last message. They get the full picture once they catch up. */
  readonly #missed = new Set<P>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #lastFlush = 0;

  enter(participant: P): void {
    const { name, color } = participant;
    const person: Person = { id: randomUUID(), name, color, cursor: null, selected: [], drag: [] };
    this.#people.set(participant, person);
    this.#changes.set(participant, person);
    this.#missed.add(participant);
    this.#schedule();
  }

  update(participant: P, change: Partial<Presence>): void {
    const person = this.#people.get(participant);
    if (!person) return;
    Object.assign(person, change);
    this.#changes.set(participant, { ...this.#changes.get(participant), ...change, id: person.id });
    this.#schedule();
  }

  leave(participant: P): void {
    const person = this.#people.get(participant);
    if (!person) return;
    this.#people.delete(participant);
    this.#changes.delete(participant);
    this.#missed.delete(participant);
    this.#left.push(person.id);
    this.#schedule();
  }

  #schedule() {
    this.#timer ??= setTimeout(() => this.#flush(), Math.max(0, this.#lastFlush + FLUSH_MS - Date.now()));
  }

  #flush() {
    this.#timer = undefined;
    this.#lastFlush = Date.now();
    const [changes, left] = [this.#changes, this.#left];
    this.#changes = new Map();
    this.#left = [];
    for (const participant of this.#people.keys()) {
      if (participant.isBehind()) {
        this.#missed.add(participant);
        continue;
      }
      const all = this.#missed.delete(participant);
      const here = [...(all ? this.#people : changes)].flatMap(([other, person]) => (other === participant ? [] : person));
      if (all || here.length > 0 || left.length > 0) {
        participant.send({ type: "people", all, here, left: all ? [] : left });
      }
    }
    if (this.#missed.size > 0) this.#schedule();
  }
}
