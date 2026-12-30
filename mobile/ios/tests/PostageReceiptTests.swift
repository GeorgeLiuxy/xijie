import Foundation

@main struct PostageReceiptTests {
    static func main() throws {
        let quote: CaptureObject = ["productId": "postage_40", "currency": "SGD", "amount": 299, "units": 40]
        precondition(PostageReceipt.matches(quote, price: Decimal(299) / 100, currency: "SGD"))
        precondition(!PostageReceipt.matches(quote, price: Decimal(299) / 100, currency: "USD"))
        precondition(!PostageReceipt.matches(quote, price: Decimal(2991) / 1000, currency: "SGD"))
        let order = UUID().uuidString.lowercased()
        let confirmed = ["status": "credited", "orderId": order, "transactionId": "123"]
        let ok = try PostageReceipt.delivery(confirmed, transactionID: 123, revoked: false)
        precondition(ok.finish && ok.outcome["orderId"] as? String == order && ok.outcome["transactionId"] == nil)
        precondition((try? PostageReceipt.delivery(confirmed, transactionID: 124, revoked: false)) == nil)
        precondition((try? PostageReceipt.delivery(confirmed, transactionID: 123, revoked: true)) == nil)
        for state in ["credited", "pending", "unknown"] {
            let invalid = ["status": state, "transactionId": "123"]
            precondition((try? PostageReceipt.delivery(invalid, transactionID: 123, revoked: false)) == nil)
        }
        for state in ["review", "refunded"] {
            let decision = try PostageReceipt.delivery(["status": state, "transactionId": "123"],
                                                        transactionID: 123, revoked: true)
            precondition(decision.finish == (state == "refunded"))
        }
        print("PASS StoreKit offer, receipt ownership, refund and finish decisions")
    }
}
