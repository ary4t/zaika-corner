import { workerData, parentPort } from "node:worker_threads";
import { Store } from "../agent/lib/store.ts";
import { customer } from "../agent/lib/orders.ts";
const store = new Store(workerData.file);
const reply = customer(store, workerData.owner, "2", "haan");
store.db.close();
parentPort!.postMessage(reply);
