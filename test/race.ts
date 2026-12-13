import { workerData, parentPort } from "node:worker_threads";
import { Store } from "../agent/lib/store.ts";
import { customer } from "../agent/lib/orders.ts";
const store = new Store(workerData.file);
const reply = await customer(store, workerData.owner, "2", "haan");
await store.close();
parentPort!.postMessage(reply);
