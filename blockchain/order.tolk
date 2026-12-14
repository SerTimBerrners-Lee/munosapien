tolk 1.5

// One immutable set of participants and one funded order per contract address.
// This optional settlement path is exercised only in TON Sandbox.
struct Parties {
    payer: address
    provider: address
    platform: address
}

struct Storage {
    orderId: uint128
    principal: coins
    expires: uint32
    state: uint8
    paid: coins
    parties: Cell<Parties>
}

struct (0x4d554e01) Fund {
    orderId: uint128
}

struct (0x4d554e02) Resolve {
    orderId: uint128
    paid: coins
}

struct (0x4d554e03) Expire {
    orderId: uint128
}

type Input = Fund | Resolve | Expire

const ERR_CLOSED = 400
const ERR_ROLE = 401
const ERR_ORDER = 402
const ERR_AMOUNT = 403
const ERR_TIME = 404
const ERR_RESERVE = 405
const ERR_ADDRESS = 406

fun pay(dest: address, value: coins) {
    if (value > 0) {
        createMessage({
            bounce: BounceMode.NoBounce,
            dest: dest,
            value: value
        }).send(SEND_MODE_PAY_FEES_SEPARATELY);
    }
}

fun onInternalMessage(in: InMessage) {
    var s = Storage.fromCell(contract.getData());
    val people = s.parties.load();
    val msg = Input.fromSlice(in.body);
    var paid: coins = 0;

    match (msg) {
        Fund => {
            assert (s.state == 0) throw ERR_CLOSED;
            assert (msg.orderId == s.orderId && s.orderId != 0) throw ERR_ORDER;
            assert (in.senderAddress == people.payer) throw ERR_ROLE;
            assert (people.payer != people.provider && people.payer != people.platform && people.provider != people.platform) throw ERR_ADDRESS;
            assert (s.expires > blockchain.now() && s.expires <= blockchain.now() + 35 * 86400) throw ERR_TIME;
            assert (s.principal > 0 && s.principal <= 2000000000000) throw ERR_AMOUNT;
            assert (in.valueCoins >= s.principal + 80000000) throw ERR_RESERVE;
            s.state = 1;
            s.paid = 0;
            contract.setData(s.toCell());
            return;
        }
        Resolve => {
            assert (s.state == 1) throw ERR_CLOSED;
            assert (msg.orderId == s.orderId) throw ERR_ORDER;
            assert (in.senderAddress == people.platform) throw ERR_ROLE;
            assert (blockchain.now() < s.expires) throw ERR_TIME;
            assert (msg.paid <= s.principal) throw ERR_AMOUNT;
            paid = msg.paid;
        }
        Expire => {
            assert (s.state == 1) throw ERR_CLOSED;
            assert (msg.orderId == s.orderId) throw ERR_ORDER;
            assert (blockchain.now() >= s.expires) throw ERR_TIME;
        }
    }

    assert (in.valueCoins >= 30000000 && contract.getOriginalBalance() >= s.principal + 50000000) throw ERR_RESERVE;
    s.state = 2;
    s.paid = paid;
    contract.setData(s.toCell());

    // Retain a small storage balance for the final receipt. Forward the unused
    // service amount and remaining network allowance to the original payer.
    reserveGramsOnBalance(10000000, RESERVE_MODE_EXACT_AMOUNT);
    val fee = paid / 10;
    pay(people.provider, paid - fee);
    pay(people.platform, fee);
    createMessage({
        bounce: BounceMode.NoBounce,
        dest: people.payer,
        value: 0
    }).send(SEND_MODE_CARRY_ALL_BALANCE);
}

get fun receipt(): (int, int, int, int, int) {
    val s = Storage.fromCell(contract.getData());
    return (s.orderId, s.state, s.principal, s.paid, s.paid / 10);
}
