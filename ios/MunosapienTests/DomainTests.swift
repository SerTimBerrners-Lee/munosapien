import XCTest

@testable import Munosapien

final class DomainTests: XCTestCase {
    func testStopReplacesMovementAndDuplicates() throws {
        let move = Message(
            actor: "A", code: "MOVE_FORWARD", body: "Go", category: "command",
            createdAt: "2026-03-11T00:00:00Z", seq: 10, validUntil: "2026-03-11T00:00:05Z")
        let stop = Message(
            actor: "A", code: "STOP", body: "Stop", category: "command",
            createdAt: "2026-03-11T00:00:02Z", seq: 11, validUntil: "2026-03-11T00:00:07Z")
        let delivery = Delivery(id: "test", status: "live", supersedes: true, controlVersion: 2, event: stop)
        let history = delivery.merged(with: [move])
        XCTAssertFalse(history[0].valid(stop.createdAt.time))
        XCTAssertTrue(history[1].valid(stop.createdAt.time))
        XCTAssertEqual(delivery.merged(with: history).count, 2)
    }

    func testInput() {
        XCTAssertEqual("0,000000001".nanos, 1)
        XCTAssertEqual("12.5".nanos, 12_500_000_000)
        for value in ["-3", ".", "0.1234567890", "1e-8", "∞", "1,5,0"] { XCTAssertEqual(value.nanos, 0) }
    }

    func testPausedOrderAndCommandTime() throws {
        let wire = #"""
            {
              "id":"a","customer":"b","customer_name":"Max","city":"tokyo","label":"Tokyo","task":"Walk",
              "status":"paused","paused_by":"b","kind":"errand","my_role":"customer","control_version":4,
              "demo_scene":0,"delegated":true,"demo":false,"my_review":false,"lat":35.6,"lon":139.7,
              "amount":6000000000,"fee":0,"final_cost":0,"rate":12000000000,"duration":1800,"elapsed":20,
              "scheduled_at":"2026-03-01T10:00:00Z","deadline":"2026-03-01T10:02:20Z",
              "server_time":"2026-03-01T10:00:25Z","created_at":"2026-03-01T10:00:00Z"
            }
            """#
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let order = try decoder.decode(Order.self, from: Data(wire.utf8))
        let sent = order.serverTime.time.addingTimeInterval(0.25)
        let context = order.commandContext(at: sent)
        let issued = try XCTUnwrap(context["issued_at"] as? String)
        XCTAssertEqual(issued.time.timeIntervalSince(sent), 0, accuracy: 0.001)
        XCTAssertEqual(context["control_version"] as? Int64, 4)
        XCTAssertTrue(order.customerPause)
        XCTAssertTrue(order.delegated)
        XCTAssertEqual(order.used(sent.addingTimeInterval(35)), 20)
        XCTAssertEqual(order.extra(15), 3 * gram)
    }

    func testPrice() {
        XCTAssertEqual(price(12 * gram, seconds: 1800), 6 * gram)
        XCTAssertEqual(price(1, seconds: 1), 1)
        XCTAssertEqual(price(1000 * gram, seconds: 7200), 2000 * gram)
        XCTAssertEqual((gram + 1).grams(), "1.000000001")
    }

    func testClock() {
        XCTAssertEqual(clock(-10), "00:00")
        XCTAssertEqual(clock(3599), "59:59")
        XCTAssertEqual(clock(7200), "2:00:00")
    }

    func testObsoleteCommands() throws {
        let wire =
            #"{"actor":null,"code":"MOVE_FORWARD","category":"command","body":"Go","seq":5,"created_at":"2026-03-11T00:00:00Z","valid_until":"2026-03-11T00:00:05.000000+00:00"}"#
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let value = try decoder.decode(Message.self, from: Data(wire.utf8))
        XCTAssertTrue(value.valid(value.createdAt.time.addingTimeInterval(4)))
        XCTAssertFalse(value.valid(value.createdAt.time.addingTimeInterval(6)))
    }
}
