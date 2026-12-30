import Foundation

// A web view may choose an offer. It cannot specify a token, a quantity,
// a destination service or a transaction to mark as finished.
enum PostageReceipt {
    static let product = "postage_40"

    static func matches(_ offer: CaptureObject, price: Decimal, currency: String) -> Bool {
        guard offer["productId"] as? String == product, currency == "SGD",
              offer["currency"] as? String == currency,
              let amount = try? captureNumber(offer["amount"], max: 99_999_999),
              let units = try? captureNumber(offer["units"]), units == 40 else { return false }
        return Decimal(amount) == price * 100
    }

    struct Decision {
        let outcome: CaptureObject
        let finish: Bool
    }

    static func delivery(_ value: CaptureObject, transactionID: UInt64, revoked: Bool) throws -> Decision {
        guard transactionID > 0, value["transactionId"] as? String == String(transactionID),
              let status = value["status"] as? String else { throw CaptureFailure.service }
        switch status {
        case "credited" where !revoked:
            let order = try captureID(value["orderId"])
            return Decision(outcome: ["status": status, "orderId": order], finish: true)
        case "refunded":
            return Decision(outcome: ["status": status], finish: true)
        case "review":
            return Decision(outcome: ["status": status], finish: false)
        default:
            throw CaptureFailure.service
        }
    }
}
