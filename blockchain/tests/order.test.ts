import assert from "node:assert/strict";
import { test } from "node:test";

import type { Address, Cell } from "@ton/core";
import {
  Blockchain,
  type BlockchainTransaction,
  type SandboxContract,
  type SendMessageResult,
  type TreasuryContract,
} from "@ton/sandbox";

import { compile, expire, fund, instance, resolve } from "../contract.ts";

const code = await compile();
const id = 908917n;
const amount = 5_000_000_000n;
const start = 1_800_000_000;
const expires = start + 48 * 3600;

type Wallet = SandboxContract<TreasuryContract>;

type Fixture = ReturnType<typeof instance> & {
  chain: Blockchain;
  customer: Wallet;
  host: Wallet;
  platform: Wallet;
  outsider: Wallet;
};

async function fixture(): Promise<Fixture> {
  const chain = await Blockchain.create();
  chain.now = start;

  const customer = await chain.treasury("customer");
  const host = await chain.treasury("host");
  const platform = await chain.treasury("platform");
  const outsider = await chain.treasury("outsider");
  const order = instance(code, {
    orderId: id,
    amount,
    expires,
    payer: customer.address,
    provider: host.address,
    platform: platform.address,
  });

  return { ...order, chain, customer, host, platform, outsider };
}

function transaction(result: SendMessageResult, address: Address, exitCode: number): BlockchainTransaction {
  const tx = result.transactions.find(
    (item) => item.inMessage?.info.type === "internal" && item.inMessage.info.dest.equals(address),
  );

  assert.ok(tx);
  assert.equal(tx.description.type, "generic");
  assert.equal(tx.description.computePhase.type, "vm");
  assert.equal(tx.description.computePhase.exitCode, exitCode);
  assert.equal(tx.description.aborted, exitCode !== 0);

  return tx;
}

async function deposit(order: Fixture): Promise<void> {
  const result = await order.customer.send({
    to: order.address,
    init: order.init,
    value: amount + 80_000_000n,
    body: fund(id),
    bounce: true,
  });

  transaction(result, order.address, 0);
}

async function send(
  order: Fixture,
  from: Wallet,
  body: Cell,
  exitCode = 0,
  value = 30_000_000n,
): Promise<BlockchainTransaction> {
  const result = await from.send({ to: order.address, body, value, bounce: true });

  return transaction(result, order.address, exitCode);
}

function received(tx: BlockchainTransaction, wallet: Wallet): bigint {
  let total = 0n;

  for (const { info } of tx.outMessages.values()) {
    if (info.type === "internal" && info.dest.equals(wallet.address)) total += info.value.coins;
  }

  return total;
}

async function receipt(order: Fixture): Promise<bigint[]> {
  const { stackReader } = await order.chain.runGetMethod(order.address, "receipt");

  return Array.from({ length: 5 }, () => stackReader.readBigNumber());
}

test("settles billable time, floors the fee and returns unspent funds", async () => {
  const order = await fixture();
  await deposit(order);
  assert.deepEqual(await receipt(order), [id, 1n, amount, 0n, 0n]);

  const paid = 3_014_000_007n;
  const tx = await send(order, order.platform, resolve(id, paid));

  assert.equal(received(tx, order.host), paid - paid / 10n);
  assert.equal(received(tx, order.platform), paid / 10n);
  assert.ok(received(tx, order.customer) >= amount - paid);
  assert.deepEqual(await receipt(order), [id, 2n, amount, paid, paid / 10n]);
});

test("refund gives neither participant nor platform a fee", async () => {
  const order = await fixture();
  await deposit(order);

  const tx = await send(order, order.platform, resolve(id, 0n));
  assert.equal(received(tx, order.host), 0n);
  assert.equal(received(tx, order.platform), 0n);
  assert.ok(received(tx, order.customer) >= amount);
});

test("prevents opening another order and replaying a settlement", async () => {
  const order = await fixture();
  await deposit(order);
  await send(order, order.customer, fund(id), 400);
  const tx = await send(order, order.platform, resolve(id, amount));

  assert.equal(received(tx, order.host), (amount * 9n) / 10n);
  await send(order, order.platform, resolve(id, amount), 400);
  order.chain.now = expires;
  await send(order, order.customer, expire(id), 400);
  assert.deepEqual(await receipt(order), [id, 2n, amount, amount, amount / 10n]);
});

test("anyone can trigger expiry, only customer gets the refund", async () => {
  const order = await fixture();
  await deposit(order);
  await send(order, order.outsider, expire(id), 404);
  order.chain.now = expires;
  await send(order, order.platform, resolve(id, 1n), 404);

  const tx = await send(order, order.outsider, expire(id));
  assert.equal(received(tx, order.outsider), 0n);
  assert.equal(received(tx, order.host), 0n);
  assert.ok(received(tx, order.customer) >= amount);
  assert.deepEqual(await receipt(order), [id, 2n, amount, 0n, 0n]);
});

test("invalid roles, orders, budgets and fee reserves leave principal locked", async () => {
  const order = await fixture();
  await deposit(order);

  for (const actor of [order.host, order.customer, order.outsider]) {
    await send(order, actor, resolve(id, 100n), 401);
  }

  await send(order, order.platform, resolve(id + 1n, amount), 402);
  await send(order, order.platform, resolve(id, amount + 1n), 403);
  await send(order, order.platform, resolve(id, amount), 405, 25_000_000n);
  assert.deepEqual(await receipt(order), [id, 1n, amount, 0n, 0n]);
});

test("only the payer can fund and must include the fee reserve", async () => {
  for (const reason of [401, 405, 404]) {
    const order = await fixture();
    const from = reason === 401 ? order.outsider : order.customer;
    if (reason === 404) order.chain.now = expires;

    const result = await from.send({
      to: order.address,
      init: order.init,
      body: fund(id),
      value: reason === 405 ? amount : amount + 80_000_000n,
      bounce: true,
    });

    transaction(result, order.address, reason);
  }
});
