import { mkdir, writeFile } from "node:fs/promises";
import { compile } from "./contract.ts";

const contract = await compile();
await mkdir("build", { recursive: true });
await writeFile("build/order.boc", contract.toBoc());
console.log(contract.hash().toString("hex"));
