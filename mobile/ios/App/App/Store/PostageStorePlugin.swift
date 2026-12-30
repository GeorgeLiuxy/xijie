import Capacitor
import StoreKit
import UIKit

typealias PostageTransaction = VerificationResult<StoreKit.Transaction>

// StoreKit can return a successful purchase before it appears in unfinished.
// Keep the verified receipt through a network failure or manual review. Never
// store the signed payload in web storage, and only acknowledge its exact version.
struct PendingPostage {
    private(set) var receipts: [UInt64: PostageTransaction] = [:]

    @discardableResult
    mutating func remember(_ result: PostageTransaction) -> Bool {
        guard case .verified(let tx) = result, tx.productID == PostageReceipt.product,
              tx.productType == .consumable else { return false }
        if let previous = receipts[tx.id], case .verified(let prior) = previous {
            guard tx.signedDate >= prior.signedDate,
                  tx.signedDate != prior.signedDate || prior.revocationDate == nil || tx.revocationDate != nil
            else { return false }
        }
        receipts[tx.id] = result
        return true
    }

    mutating func removeFinished(_ result: PostageTransaction) {
        guard case .verified(let tx) = result,
              receipts[tx.id]?.jwsRepresentation == result.jwsRepresentation else { return }
        receipts.removeValue(forKey: tx.id)
    }
}

@objc(PostageStorePlugin)
final class PostageStorePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PostageStorePlugin"
    let jsName = "PostageStore"
    let pluginMethods: [CAPPluginMethod] = ["offer", "buy", "cancel", "sync", "refund"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private var listener: Task<Void, Never>?
    @MainActor private var busy = false
    @MainActor private var opening: String?
    @MainActor private var pending = PendingPostage()

    // Register on the first signed-in sync. The logged-out landing screen
    // should not access the App Store. Unfinished receipts cover cold starts.
    @MainActor private func observeTransactions() {
        guard listener == nil else { return }
        listener = Task { @MainActor [weak self] in
            for await result in StoreKit.Transaction.updates {
                guard !Task.isCancelled, let self else { return }
                if self.pending.remember(result) { self.changed() }
            }
        }
    }
    deinit { listener?.cancel() }

    @MainActor private func source() throws -> CaptureAuthority {
        let source = try CaptureAuthority(webView, configuredServer: bridge?.config.serverURL)
        guard let path = source.webView.url?.path(percentEncoded: true), ["", "/"].contains(path),
              source.webView.url?.query == nil else { throw CaptureFailure.invalid }
        return source
    }

    @MainActor private func changed() {
        guard (try? source()) != nil else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('xijie:store-changed'))")
    }

    @MainActor private func scene(_ auth: CaptureAuthority) throws -> UIWindowScene {
        guard let scene = auth.webView.window?.windowScene, scene.activationState == .foregroundActive,
              try source().webView === auth.webView else { throw CaptureFailure.changed }
        return scene
    }

    @MainActor private func product(_ auth: CaptureAuthority, _ owner: [String: String],
                                    _ cookie: String) async throws -> (Product, Int)? {
        guard AppStore.canMakePayments else { return nil }
        let offer = try await auth.store(.products, owner: owner, cookie: cookie)
        guard !offer.isEmpty else { return nil }
        let products = try await Product.products(for: [PostageReceipt.product])
        guard products.count == 1, let p = products.first, p.type == .consumable, p.id == PostageReceipt.product,
              !p.displayPrice.isEmpty, PostageReceipt.matches(offer, price: p.price, currency: p.priceFormatStyle.currencyCode)
        else { return nil }
        return (p, try captureNumber(offer["amount"]))
    }

    @MainActor private func deliver(_ result: PostageTransaction, expected: UUID?, auth: CaptureAuthority,
                                    owner: [String: String], cookie: String) async throws -> CaptureObject {
        guard case .verified(let tx) = result, tx.productID == PostageReceipt.product,
              tx.productType == .consumable, tx.purchasedQuantity == 1, tx.appAccountToken != nil,
              expected == nil || tx.appAccountToken == expected else { throw CaptureFailure.invalid }
        let data = try await auth.store(.purchase(jws: result.jwsRepresentation), owner: owner, cookie: cookie)
        let decision = try PostageReceipt.delivery(data, transactionID: tx.id, revoked: tx.revocationDate != nil)
        if decision.finish {
            await tx.finish()
            pending.removeFinished(result)
        }
        return decision.outcome
    }

    @MainActor private func reconcile(_ auth: CaptureAuthority, _ owner: [String: String]) async throws -> CaptureObject {
        // No sign-in, catalog request or permission prompt when there's nothing to deliver.
        for await result in StoreKit.Transaction.unfinished { pending.remember(result) }
        let receipts = pending.receipts
        guard !receipts.isEmpty else { return ["status": "idle"] }
        let cookie = try await auth.verifySession(owner)
        var last: CaptureObject = ["status": "idle"]
        var needsReview = false, retry = false, otherOwner = false
        for key in receipts.keys.sorted() {
            guard let result = receipts[key] else { continue }
            do {
                let value = try await deliver(result, expected: nil, auth: auth, owner: owner, cookie: cookie)
                if value["status"] as? String == "review" { needsReview = true }
                else { last = value }
            } catch let failure as CaptureFailure where failure.code == "APP_STORE_ACCOUNT_CHANGED" {
                // Never finish a transaction from a different signed-in account.
                otherOwner = true
            } catch { retry = true }
        }
        if retry || needsReview {
            return ["status": retry ? "retry" : "review", "changed": last["status"] as? String != "idle"]
        }
        if otherOwner && last["status"] as? String == "idle" { return ["status": "other"] }
        return last
    }

    @MainActor private func purchase(_ auth: CaptureAuthority, _ owner: [String: String], _ cents: Int, _ launch: String) async throws -> CaptureObject {
        opening = launch
        defer { opening = nil }
        // Avoid a second charge after a disconnect that left an unfinished transaction.
        let previous = try await reconcile(auth, owner)
        if previous["status"] as? String != "idle" { return previous }
        guard opening == launch else { return ["status": "cancelled"] }
        let cookie = try await auth.verifySession(owner)
        guard let (p, current) = try await product(auth, owner, cookie), cents == current
        else { throw CaptureFailure(409, "APP_STORE_PRICE_CHANGED") }
        let intent = try await auth.store(.intent(amount: cents), owner: owner, cookie: cookie)
        guard PostageReceipt.matches(intent, price: p.price, currency: p.priceFormatStyle.currencyCode),
              let token = UUID(uuidString: try captureID(intent["appAccountToken"])),
              try await auth.verifySession(owner) == cookie else { throw CaptureFailure.changed }
        guard opening == launch else { return ["status": "cancelled"] }
        opening = nil
        let window = try scene(auth)
        let result: Product.PurchaseResult
        if #available(iOS 17.0, *) {
            result = try await p.purchase(confirmIn: window, options: [.appAccountToken(token)])
        } else {
            result = try await p.purchase(options: [.appAccountToken(token)])
        }
        switch result {
        case .userCancelled: return ["status": "cancelled"]
        case .pending: return ["status": "pending"]
        case .success(let receipt):
            guard pending.remember(receipt) else { return ["status": "review"] }
            do {
                return try await deliver(receipt, expected: token, auth: auth, owner: owner, cookie: cookie)
            } catch let failure as CaptureFailure where failure.code == "APP_STORE_ACCOUNT_CHANGED" {
                return ["status": "other"]
            } catch {
                // StoreKit keeps it unfinished until a fresh authenticated session can submit it.
                return ["status": "retry"]
            }
        @unknown default: return ["status": "retry"]
        }
    }

    @MainActor private func requestRefund(_ auth: CaptureAuthority, _ owner: [String: String], _ order: String) async throws -> CaptureObject {
        let cookie = try await auth.verifySession(owner)
        let target = try await auth.store(.refund(order: order), owner: owner, cookie: cookie)
        guard target["productId"] as? String == PostageReceipt.product,
              let raw = target["transactionId"] as? String, let id = UInt64(raw), id > 0, String(id) == raw
        else { throw CaptureFailure.invalid }
        let response = try await StoreKit.Transaction.beginRefundRequest(for: id, in: scene(auth))
        return ["status": response == .success ? "requested" : "cancelled"]
    }

    private enum Action { case offer, buy, sync, refund }
    private func run(_ action: Action, _ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let auth = try self.source()
                let keys = action == .buy ? ["amount", "launchId"] : action == .refund ? ["orderId"] : []
                let fields = try captureFields(call.options, ["accountId", "sessionId"] + keys)
                let owner = ["accountId": try captureID(fields["accountId"]), "sessionId": try captureID(fields["sessionId"])]
                self.observeTransactions()
                if action == .offer {
                    let cookie = try await auth.verifySession(owner)
                    if let (product, amount) = try await self.product(auth, owner, cookie),
                       try await auth.cookie() == cookie, try self.source().webView === auth.webView {
                        call.resolve(["status": "ready", "price": product.displayPrice, "amount": amount])
                    } else { call.resolve(["status": "unavailable"]) }
                    return
                }
                guard !self.busy else { call.resolve(["status": "busy"]); return }
                self.busy = true
                defer { self.busy = false }
                let value: CaptureObject
                switch action {
                case .sync: value = try await self.reconcile(auth, owner)
                case .buy: value = try await self.purchase(auth, owner, captureNumber(fields["amount"]), captureID(fields["launchId"]))
                case .refund: value = try await self.requestRefund(auth, owner, captureID(fields["orderId"]))
                case .offer: throw CaptureFailure.invalid
                }
                guard try self.source().webView === auth.webView else { throw CaptureFailure.changed }
                call.resolve(value)
            } catch StoreKitError.userCancelled {
                call.resolve(["status": "cancelled"])
            } catch let error as CaptureFailure where error.code == "APP_STORE_PRICE_CHANGED" {
                call.resolve(["status": "priceChanged"])
            } catch {
                call.reject("App Store unavailable.", "APP_STORE_UNAVAILABLE")
            }
        }
    }

    // Closing the checkout during the asynchronous price check must not
    // present an Apple payment sheet afterwards. Once shown, Apple owns it.
    @objc func cancel(_ call: CAPPluginCall) {
        Task { @MainActor in
            if (try? self.source()) != nil, let id = try? captureID(call.options["launchId"]), self.opening == id {
                self.opening = nil
            }
            call.resolve()
        }
    }

    @objc func offer(_ call: CAPPluginCall) { run(.offer, call) }
    @objc func buy(_ call: CAPPluginCall) { run(.buy, call) }
    @objc func sync(_ call: CAPPluginCall) { run(.sync, call) }
    @objc func refund(_ call: CAPPluginCall) { run(.refund, call) }
}
