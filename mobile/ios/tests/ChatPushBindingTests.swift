import Foundation

@main
struct ChatPushBindingTests {
    static func main() throws {
        func id() -> String { UUID().uuidString.lowercased() }
        let origin = URL(string: "https://ux.elynear.invalid")!
        let token = id(), cookie = id(), account = id(), session = id(), first = id(), second = id()
        let binding = id()
        func make(_ expiry: Int) -> ChatPushBinding {
            ChatPushBinding(accountId: account, sessionId: session, sessionDigest: ChatPushBinding.session(cookie, origin),
                            expiresAt: expiry, installationId: id(), environment: "sandbox", bindingId: binding,
                            tokenDigest: ChatPushBinding.digest(token))
        }
        var active = make(Int(Date().timeIntervalSince1970 * 1000) + 60000)
        let note = ["bindingId": binding, "deliveryId": first]
        precondition(active.owned(by: ["accountId": account, "sessionId": session]))
        precondition(!active.owned(by: ["accountId": id(), "sessionId": session]))
        precondition(!active.owned(by: ["accountId": account, "sessionId": id()]))
        precondition(active.sessionDigest != ChatPushBinding.session(cookie, URL(string: "https://other.invalid")!))
        precondition(active.sessionDigest != ChatPushBinding.session(id(), origin))
        precondition(!active.receive(["bindingId": id(), "deliveryId": first]))
        precondition(!active.receive(["bindingId": binding, "deliveryId": "invalid"]))
        precondition(active.receive(note))
        precondition(!active.receive(note))
        let saved = try JSONEncoder().encode(active)
        precondition(saved.range(of: Data(token.utf8)) == nil)
        precondition(saved.range(of: Data(cookie.utf8)) == nil)
        var restored = try JSONDecoder().decode(ChatPushBinding.self, from: saved)
        precondition(restored.consume() == note && restored.consume().isEmpty)
        precondition(!restored.receive(note))
        precondition(restored.receive(["bindingId": binding, "deliveryId": second]))
        precondition(restored.consume()["deliveryId"] == second)
        precondition(!restored.receive(note))
        for _ in 0..<50 {
            precondition(restored.receive(["bindingId": binding, "deliveryId": id()]))
            _ = restored.consume()
        }
        let bounded = try JSONEncoder().encode(restored)
        precondition(restored.consumed?.count == 32 && bounded.count < 4096)
        var expired = make(1)
        precondition(!expired.receive(note) && expired.consume().isEmpty)
        print("PASS notification ownership, session change, restoration, duplicate tap, expiry and private data")
    }
}
