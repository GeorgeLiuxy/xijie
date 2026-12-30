#if targetEnvironment(simulator)
import XCTest
import StoreKit
import StoreKitTest
@testable import App

final class PostageStoreTests: XCTestCase {
    @MainActor func testStoreKitUnfinishedPurchaseDeliveryAndRefund() async throws {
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
        defer { try? FileManager.default.removeItem(at: file) }
        let test = try SKTestSession(contentsOf: file)
        test.disableDialogs = true
        test.storefront = "SGP"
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
        func outstanding() async -> StoreKit.Transaction? {
            for await result in StoreKit.Transaction.unfinished {
                guard case .verified(let transaction) = result, transaction.id == tx.id else { continue }
                XCTAssertFalse(result.jwsRepresentation.isEmpty)
                return transaction
            }
            return nil
        }
        // A lost network response and a review both leave StoreKit responsible
        // for redelivery. A subsequent pass can finish only the matching ID.
        XCTAssertThrowsError(try PostageReceipt.delivery([:], transactionID: tx.id, revoked: false))
        let first = await outstanding()
        XCTAssertEqual(first?.id, tx.id)
        let waiting = try PostageReceipt.delivery(["status":"review","transactionId":String(tx.id)],
                                                   transactionID: tx.id, revoked: false)
        XCTAssertFalse(waiting.finish)
        let recovered = await outstanding()
        let delivered = try XCTUnwrap(recovered)
        let confirmed = try PostageReceipt.delivery(["status":"credited","transactionId":String(tx.id),
            "orderId":UUID().uuidString], transactionID: tx.id, revoked: false)
        guard confirmed.finish else { return XCTFail("Verified delivery was not acknowledged") }
        await delivered.finish()
        let remaining = await outstanding()
        XCTAssertNil(remaining)
        let local = try XCTUnwrap(test.allTransactions().first(where: { $0.identifier == UInt(tx.id) }))
        try test.refundTransaction(identifier: local.identifier)
        XCTAssertNotNil(test.allTransactions().first(where: { $0.identifier == local.identifier })?.cancelDate)
    }
}
#endif
