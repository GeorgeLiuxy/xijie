import UIKit
import UserNotifications

@MainActor
final class ChatPushCenter {
    static let shared = ChatPushCenter()
    private(set) var token: String?
    private var attempt: UUID?
    private var waiters = [CheckedContinuation<String, Error>]()
    var changed: (() -> Void)?

    static var environment: String {
        Bundle.main.object(forInfoDictionaryKey: "XijiePushEnvironment") as? String == "production" ? "production" : "sandbox"
    }

    func registerIfNeeded() {
        guard token == nil, attempt == nil else { return }
        let id = UUID()
        attempt = id
        UIApplication.shared.registerForRemoteNotifications()
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(12))
            if self.attempt == id { self.didRegister(nil) }
        }
    }

    func registration() async throws -> String {
        if let token { return token }
        return try await withCheckedThrowingContinuation { continuation in
            waiters.append(continuation)
            registerIfNeeded()
        }
    }

    func didRegister(_ bytes: Data?) {
        guard attempt != nil || token != nil else { return }
        attempt = nil
        let prior = token
        if let bytes, !bytes.isEmpty, bytes.count <= 1024 {
            token = bytes.map { String(format: "%02x", $0) }.joined()
        } else { token = nil }
        for waiter in waiters {
            if let token { waiter.resume(returning: token) }
            else { waiter.resume(throwing: CaptureFailure.unavailable) }
        }
        waiters.removeAll()
        if token != nil && token != prior { changed?() }
    }

    func open(_ response: UNNotificationResponse) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              response.notification.request.trigger is UNPushNotificationTrigger,
              var binding = try? ChatPushJournal.load(), binding.environment == Self.environment,
              binding.receive(response.notification.request.content.userInfo) else { return }
        do {
            try ChatPushJournal.save(binding)
            changed?()
        } catch { /* Without durable ownership, never resolve a target. */ }
    }

    func clear() throws {
        didRegister(nil)
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        try ChatPushJournal.clear()
    }
}
