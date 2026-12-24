import { parentPort, workerData } from "node:worker_threads";
import * as Y from "yjs";

// Loads an encoded document the way a restarted server would, and answers with what it then contains.
// Runs in a thread of its own, because for a large board this takes long enough to be felt by
// everyone on the server. Plain JavaScript, so that it runs without a loader.

const doc = new Y.Doc();
Y.applyUpdate(doc, workerData);
if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Parts of the document are missing");
parentPort.postMessage(Y.encodeSnapshot(Y.snapshot(doc)));
