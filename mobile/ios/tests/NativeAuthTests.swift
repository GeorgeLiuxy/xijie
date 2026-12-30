import Foundation

@main
struct NativeAuthTests {
    static func main() throws {
        let site = NativeAuthOrigin("https://auth.elynear.invalid")!
        let id = UUID().uuidString.lowercased(), ticket = String(repeating: "x", count: 43)
        let success = site.value + NativeAuthOrigin.callbackPath + "?attemptId=\(id)&ticket=\(ticket)"
        for provider in ["apple", "google"] {
            for purpose in ["sign_in", "switch", "reauthenticate", "link_google"] where purpose != "link_google" || provider == "google" {
                var record = try NativeAuthRecord(origin: site.value, provider: provider, purpose: purpose,
                    expectedSessionId: purpose == "sign_in" ? nil : UUID().uuidString,
                    previousAccountId: purpose == "sign_in" ? nil : UUID().uuidString)
                precondition(record.publicState["verifier"] == nil)
                let link = site.value + "/v1/auth/native-launch/" + id + "?proof=" + record.launchProof
                _ = try site.launchURL(link, attemptId: id, proof: record.launchProof)
                precondition((try? site.launchURL(link + "&extra=1", attemptId: id, proof: record.launchProof)) == nil)
                record.attemptId = id
                record.stage = .waiting
                precondition(!record.recoverBrowser())
                record.browserProcess = NativeAuthRecord.process
                precondition(!record.recoverBrowser())
                let callback = URL(string: success)!
                precondition(site.applying(callback, to: record, startKey: UUID().uuidString) == nil)
                for raw in [success + "&other=value", success + "#fragment",
                            success.replacingOccurrences(of: id, with: UUID().uuidString),
                            success.replacingOccurrences(of: "https://", with: "http://"),
                            success.replacingOccurrences(of: ".invalid", with: ".invalid.other.invalid"),
                            success.replacingOccurrences(of: "ticket=", with: "attemptId="),
                            String(success.dropLast())] {
                    precondition(site.applying(URL(string: raw)!, to: record) == nil)
                }
                let verified = site.applying(callback, to: record, startKey: record.startKey)!
                precondition(verified.stage == .verified && verified.ticket == ticket && verified.provider == provider)
                precondition(verified.expectedSessionId == record.expectedSessionId && verified.redeemKey == record.redeemKey)
                precondition(site.applying(callback, to: verified) == nil)
                let denied = URL(string: site.value + NativeAuthOrigin.callbackPath + "?status=failed&attemptId=" + id)!
                precondition(site.applying(denied, to: record)?.failureCode == "AUTH_DENIED")
                var restored = try JSONDecoder().decode(NativeAuthRecord.self, from: JSONEncoder().encode(verified))
                restored.browserProcess = "old"
                precondition(!restored.recoverBrowser() && restored.ticket == ticket)
                var interrupted = record
                interrupted.browserProcess = "old"
                precondition(interrupted.recoverBrowser() && interrupted.failureCode == "AUTH_CANCELLED")
                record.expiresAt = NativeAuthRecord.now - 1
                precondition(site.applying(callback, to: record) == nil)
            }
        }
        print("PASS Apple and Google browser handoffs, switching, link, reauth, cancellation and stale returns")
    }
}
