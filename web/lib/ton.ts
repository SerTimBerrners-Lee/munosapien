import type { TonConnectUI } from "@tonconnect/ui";
import type { Network } from "./api";

export type Transfer = {
  id: string;
  amount: number;
  src: string;
  dest: string;
  direction: "deposit" | "withdrawal";
  status: string;
  hash: string | null;
  created_at: string;
};

let service: Promise<TonConnectUI> | undefined;

async function start(): Promise<TonConnectUI> {
  const { TonConnectUI } = await import("@tonconnect/ui");
  const instance = new TonConnectUI({
    manifestUrl: new URL("/tonconnect-manifest.json", location.origin).href,
    language: "ru",
  });
  await instance.connectionRestored;
  return instance;
}

export async function connect(): Promise<TonConnectUI> {
  service ??= start().catch((e) => {
    service = undefined;
    throw e;
  });
  return service;
}

export function chainName(network: Network): string {
  switch (network) {
    case "mainnet":
      return "TON Mainnet";
    case "testnet":
      return "TON Testnet";
    default:
      return "Тестовый баланс";
  }
}

export async function address(network: Network): Promise<string> {
  if (network !== "mainnet" && network !== "testnet") throw new Error("Платежи не подключены");
  const { CHAIN } = await import("@tonconnect/ui");
  const wallet = await connect();
  if (!wallet.account) throw new Error("Сначала подключите кошелёк");
  if (wallet.account.chain !== (network === "mainnet" ? CHAIN.MAINNET : CHAIN.TESTNET))
    throw new Error("Переключите кошелёк на " + chainName(network));
  return wallet.account.address.toLowerCase();
}

export async function send(t: Transfer, network: Network): Promise<void> {
  const wallet = await connect();
  const from = await address(network);
  if (from !== t.src.toLowerCase()) throw new Error("Подключён другой кошелёк");
  const { CHAIN, toUserFriendlyAddress } = await import("@tonconnect/ui");
  const { Buffer } = await import("buffer");
  globalThis.Buffer ??= Buffer;
  const { beginCell } = await import("@ton/core/dist/boc/Builder");
  const payload = beginCell()
    .storeUint(0, 32)
    .storeStringTail("muno:" + t.id)
    .endCell()
    .toBoc()
    .toString("base64");
  await wallet.sendTransaction({
    network: network === "mainnet" ? CHAIN.MAINNET : CHAIN.TESTNET,
    from,
    validUntil: Math.floor(Date.now() / 1000) + 240,
    messages: [
      { address: toUserFriendlyAddress(t.dest, network === "testnet"), amount: String(t.amount), payload },
    ],
  });
}
