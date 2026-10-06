import Foundation
import Observation
import StoreKit

/// Buying a plan, and making sure the purchase reaches the account that paid for it.
///
/// One rule carries the whole design: **a transaction is finished only after the server has
/// recorded it.** StoreKit keeps re-delivering an unfinished transaction on every launch
/// until somebody finishes it. Finishing on the phone as soon as the payment clears — the
/// obvious thing — means a crash, a dropped connection or a server outage in the next second
/// leaves somebody charged with no plan on their account and nothing left to retry. Leaving
/// it unfinished until the server says yes turns every one of those into "it activates the
/// next time the app opens".
///
/// The phone never decides what somebody is entitled to. It forwards Apple's signed
/// transaction; the server checks Apple's signature and binds it to the signed-in account.
@Observable
final class Store {
    /// The plans, in the order they are offered. These exact identifiers must be used when
    /// the products are created in App Store Connect — the server maps them to plans by
    /// name, and a product it does not recognise grants nothing.
    static let productIds = ["plus_yearly", "plus_monthly", "tier777_yearly", "tier777_monthly"]

    private(set) var products: [Product] = []
    /// Products whose introductory offer this Apple Account can still take. Asked of the
    /// App Store, because only it knows whether the offer has been used.
    private(set) var introEligible: Set<Product.ID> = []
    private(set) var isLoading = false
    private(set) var purchasing: Product.ID?
    private(set) var message: Message?

    enum Message: Equatable {
        /// Paid, recorded, done.
        case activated(String)
        /// Paid, but the server has not recorded it yet. It retries on its own.
        case pendingActivation
        /// Waiting on something outside the app — Ask to Buy, a bank's approval.
        case awaitingApproval
        case failed(String)
    }

    private let session: AppSession
    private var updates: Task<Void, Never>?

    init(session: AppSession) {
        self.session = session
    }

    // MARK: Lifecycle

    /// Start listening for transactions that arrive outside a purchase on this screen:
    /// renewals, refunds, a purchase approved later by a parent, and — the important one —
    /// any earlier purchase that was never recorded because something failed in between.
    ///
    /// Started once, at launch. Anything that arrives before the listener exists is simply
    /// delivered to it when it starts; StoreKit holds unfinished transactions until then.
    func startListening() {
        guard updates == nil else { return }
        updates = Task(priority: .background) { [weak self] in
            for await result in Transaction.updates {
                await self?.deliver(result)
            }
        }
    }

    func loadProducts() async {
        guard products.isEmpty, !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await Product.products(for: Self.productIds)
            // In offer order, not whatever order the store returns them in.
            products = Self.productIds.compactMap { id in loaded.first { $0.id == id } }
            var eligible: Set<Product.ID> = []
            for product in products {
                guard let subscription = product.subscription, subscription.introductoryOffer != nil else { continue }
                if await subscription.isEligibleForIntroOffer { eligible.insert(product.id) }
            }
            introEligible = eligible
        } catch {
            message = .failed("We could not reach the App Store. Check your connection and try again.")
        }
    }

    // MARK: Buying

    func purchase(_ product: Product) async {
        guard purchasing == nil else { return }
        purchasing = product.id
        message = nil
        defer { purchasing = nil }

        do {
            var options: Set<Product.PurchaseOption> = []
            // Tells Apple which of our accounts this is for, so a server notification about
            // it can be matched even if this device never reports back.
            if let id = session.session.flatMap({ UUID(uuidString: $0.userId) }) {
                options.insert(.appAccountToken(id))
            }

            switch try await product.purchase(options: options) {
            case .success(let result):
                await deliver(result)
            case .userCancelled:
                // Not an error, and not worth a word. They changed their mind.
                break
            case .pending:
                message = .awaitingApproval
            @unknown default:
                message = .failed("The App Store answered in a way we do not recognise. Nothing was charged that we know of.")
            }
        } catch {
            message = .failed("The purchase did not go through. You have not been charged.")
        }
    }

    /// Ask the App Store for anything this Apple ID has already bought.
    ///
    /// Deliberately a button rather than something done on launch: `sync()` can prompt for
    /// the Apple ID password, and a password prompt nobody asked for is how an app looks
    /// like it is phishing.
    func restore() async {
        message = nil
        do {
            try await AppStore.sync()
            var restoredAny = false
            for await result in Transaction.currentEntitlements {
                if await deliver(result) { restoredAny = true }
            }
            if !restoredAny {
                message = .failed("This Apple ID has no TREYN plan to restore.")
            }
        } catch {
            message = .failed("We could not reach the App Store to restore purchases.")
        }
    }

    // MARK: Recording

    /// Hand a transaction to the server and finish it only once the server has it.
    @discardableResult
    private func deliver(_ result: VerificationResult<Transaction>) async -> Bool {
        // StoreKit checked Apple's signature on the phone; an unverified transaction is one
        // that failed it. Not forwarded, and not finished either — finishing would bury it,
        // and the server would reject it anyway.
        guard case .verified(let transaction) = result else {
            message = .failed("The App Store could not confirm this purchase. You have not been charged for anything we can see.")
            return false
        }

        do throws(APIError) {
            let confirmed = try await session.client.verifyPurchase(
                signedTransaction: result.jwsRepresentation,
            )
            // Only now. See the note at the top of this file.
            await transaction.finish()
            message = .activated(Self.planName(for: confirmed.productId))
            return true
        } catch {
            // Left unfinished on purpose, so StoreKit hands it back on the next launch and
            // this runs again. The person has paid; the plan will arrive.
            switch error {
            case .unauthorized:
                message = .failed("Sign in again and your plan will activate. The payment is safe.")
            default:
                message = .pendingActivation
            }
            return false
        }
    }

    static func planName(for productId: String) -> String {
        productId.hasPrefix("tier777") ? "777" : "Plus"
    }
}
