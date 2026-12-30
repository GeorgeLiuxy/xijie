#if targetEnvironment(simulator)
import XCTest
import StoreKit
import StoreKitTest
@testable import App

// Start the local catalog before either test can attach a StoreKit listener.
// Switching to a local store after a signed-in WebView has started a listener
// can leave the process on the sandbox storefront instead.
@MainActor final class LocalPostageStore {
    static let shared = Result { try LocalPostageStore() }
    let session: SKTestSession
    private let configuration: URL

    private init() throws {
        // The test-specific store is created in temporary storage. No product
        // configuration, test price or simulated transaction enters the app.
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".storekit")
        let fixture = """
        {
          "identifier":"836771EC","nonRenewingSubscriptions":[],
          "products":[{"displayPrice":"2.99","familyShareable":false,"internalID":"9034567921",
            "localizations":[{"description":"Simulator purchase","displayName":"40 postage","locale":"en_US"}],
            "productID":"postage_40","referenceName":"Simulator 40","type":"Consumable"}],
          "settings":{"_failTransactionsEnabled":false,"_locale":"en_US","_storefront":"SGP",
                      "_storeKitErrors":[],"_timeRate":0},
          "subscriptionGroups":[],"version":{"major":3,"minor":0}
        }
        """
        try Data(fixture.utf8).write(to: file)
        configuration = file
        session = try SKTestSession(contentsOf: file)
        session.disableDialogs = true
        session.storefront = "SGP"
    }

    deinit { try? FileManager.default.removeItem(at: configuration) }
}

final class PostageStoreTests: XCTestCase {
    @MainActor func testStoreKitUnfinishedPurchaseDeliveryAndRefund() async throws {
        let test = try LocalPostageStore.shared.get().session
        test.clearTransactions()
        defer { test.clearTransactions() }
        let products = try await Product.products(for: [PostageReceipt.product])
        let product = try XCTUnwrap(products.first)
        XCTAssertEqual(product.type, .consumable)
        let offer: CaptureObject = ["productId": product.id, "currency": "SGD", "amount": 299, "units": 40]
        XCTAssertTrue(PostageReceipt.matches(offer, price: product.price, currency: product.priceFormatStyle.currencyCode))
        let token = UUID()
        var tx = try await test.buyProduct(identifier: product.id, options: [.appAccountToken(token)])
        // Xcode can number the first local fixture zero. Such IDs are never
        // accepted by the server. Retire this Xcode-only fixture first.
        if tx.id == 0 {
            XCTAssertThrowsError(try PostageReceipt.delivery(["status":"review","transactionId":"0"],
                                                             transactionID: tx.id, revoked: false))
            guard tx.environment == .xcode else { return XCTFail("Only the local test store may be used") }
            await tx.finish()
            tx = try await test.buyProduct(identifier: product.id, options: [.appAccountToken(token)])
        }
        XCTAssertGreaterThan(tx.id, 0)
        XCTAssertEqual(tx.environment, .xcode)
        XCTAssertEqual(tx.appAccountToken, token)
        XCTAssertEqual(tx.purchasedQuantity, 1)
        // The transaction list updates asynchronously after buy and finish.
        // Check both visibility transitions, including the gap before the first.
        func outstanding(present: Bool) async throws -> PostageTransaction? {
            for attempt in 0...50 {
                var found: PostageTransaction?
                for await result in StoreKit.Transaction.unfinished {
                    guard case .verified(let transaction) = result, transaction.id == tx.id else { continue }
                    XCTAssertEqual(transaction.appAccountToken, token)
                    XCTAssertFalse(result.jwsRepresentation.isEmpty)
                    found = result
                    break
                }
                if (found != nil) == present { return found }
                if attempt < 50 { try await Task.sleep(nanoseconds: 100_000_000) }
            }
            XCTFail("The test store did not reach the expected transaction state")
            return nil
        }
        var pending = PendingPostage()
        let first = try await outstanding(present: true)
        let receipt = try XCTUnwrap(first)
        XCTAssertTrue(pending.remember(receipt))
        // A lost network response and a review both leave StoreKit responsible
        // for redelivery. A subsequent pass can finish only the matching ID.
        XCTAssertThrowsError(try PostageReceipt.delivery([:], transactionID: tx.id, revoked: false))
        XCTAssertEqual(pending.receipts[tx.id]?.jwsRepresentation, receipt.jwsRepresentation)
        let waiting = try PostageReceipt.delivery(["status":"review","transactionId":String(tx.id)],
                                                   transactionID: tx.id, revoked: false)
        XCTAssertFalse(waiting.finish)
        let recovered = try await outstanding(present: true)
        XCTAssertTrue(try pending.remember(XCTUnwrap(recovered)))
        XCTAssertEqual(pending.receipts.count, 1)
        let active = try XCTUnwrap(pending.receipts[tx.id])
        guard case .verified(let delivered) = active else { return XCTFail("Unverified redelivery") }
        let confirmed = try PostageReceipt.delivery(["status":"credited","transactionId":String(tx.id),
            "orderId":UUID().uuidString], transactionID: tx.id, revoked: false)
        guard confirmed.finish else { return XCTFail("Verified delivery was not acknowledged") }
        await delivered.finish()
        pending.removeFinished(active)
        XCTAssertTrue(pending.receipts.isEmpty)
        let remaining = try await outstanding(present: false)
        XCTAssertNil(remaining)
        let local = try XCTUnwrap(test.allTransactions().first(where: { $0.identifier == UInt(tx.id) }))
        try test.refundTransaction(identifier: local.identifier)
        XCTAssertNotNil(test.allTransactions().first(where: { $0.identifier == local.identifier })?.cancelDate)
    }
}
#endif
