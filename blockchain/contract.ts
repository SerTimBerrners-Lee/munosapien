import { readFileSync } from "node:fs";
import { Address, beginCell, Cell, contractAddress, type StateInit } from "@ton/core";
import { runTolkCompiler } from "@ton/tolk-js";

export type Terms = {
  orderId: bigint;
  amount: bigint;
  expires: number;
  payer: Address;
  provider: Address;
  platform: Address;
};

export async function compile(): Promise<Cell> {
  const result = await runTolkCompiler({
    entrypointFileName: "order.tolk",
    fsReadCallback: (path) => readFileSync(new URL(path, import.meta.url), "utf8"),
  });

  if (result.status === "error") throw new Error(result.message);

  return Cell.fromBase64(result.codeBoc64);
}

export function instance(code: Cell, terms: Terms): { address: Address; init: StateInit } {
  const people = beginCell()
    .storeAddress(terms.payer)
    .storeAddress(terms.provider)
    .storeAddress(terms.platform)
    .endCell();

  const data = beginCell()
    .storeUint(terms.orderId, 128)
    .storeCoins(terms.amount)
    .storeUint(terms.expires, 32)
    .storeUint(0, 8)
    .storeCoins(0n)
    .storeRef(people)
    .endCell();
  const init = { code, data };

  return { init, address: contractAddress(0, init) };
}

export function fund(orderId: bigint): Cell {
  return beginCell().storeUint(0x4d554e01, 32).storeUint(orderId, 128).endCell();
}

export function resolve(orderId: bigint, paid: bigint): Cell {
  return beginCell().storeUint(0x4d554e02, 32).storeUint(orderId, 128).storeCoins(paid).endCell();
}

export function expire(orderId: bigint): Cell {
  return beginCell().storeUint(0x4d554e03, 32).storeUint(orderId, 128).endCell();
}
