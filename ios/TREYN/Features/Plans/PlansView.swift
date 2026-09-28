import StoreKit
import SwiftUI

/// Choosing a plan.
///
/// Every price on this screen comes from the App Store, never from the app. Prices are set
/// per country and include that country's tax; a figure typed into the code is correct in
/// one storefront and wrong in all the others, and a plan screen that shows somebody the
/// wrong price is one they cannot trust with their card.
///
/// It also says plainly what stays free. A paywall that implies the archive is held
/// hostage would be untrue — the archive, the map and export are free on every plan — and
/// somebody who finds that out afterwards stops believing the rest of the screen.
struct PlansView: View {
    @Environment(\.dismiss) private var dismiss
    /// The app's one store, already listening. See `TREYNApp`.
    @Environment(Store.self) private var appStore
    @State private var store: Store?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    heading

                    if let store {
                        plans(store)
                        if let message = store.message { messageView(message) }
                        footer(store)
                    } else {
                        LoadingNote(label: "Loading plans")
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxxl)
            }
            .background(Palette.paper)
            .scrollIndicators(.hidden)
            .navigationTitle("Plans")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }
                }
            }
        }
        .task {
            store = appStore
            await appStore.loadProducts()
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text("More automatic, more insight")
                .font(Type.title)
                .foregroundStyle(Palette.ink)
            Text("Your archive, map, card and export stay free on every plan. A plan pays for the reading and the analysis.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, Space.s)
    }

    // MARK: Plans

    @ViewBuilder
    private func plans(_ store: Store) -> some View {
        if store.isLoading && store.products.isEmpty {
            LoadingNote(label: "Loading plans")
        } else if store.products.isEmpty {
            // Most often a build without its products configured — a simulator run without
            // the StoreKit test file, or before the App Store has them. Said as such rather
            // than as a failure the person caused.
            Text("Plans are not available right now. They appear here once the App Store has them.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(Space.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface()
        } else {
            VStack(spacing: Space.m) {
                ForEach(store.products, id: \.id) { product in
                    PlanCard(
                        product: product,
                        badge: badge(for: product, among: store.products),
                        isPurchasing: store.purchasing == product.id,
                        isDisabled: store.purchasing != nil,
                    ) {
                        Task { await store.purchase(product) }
                    }
                }
            }
        }
    }

    /// What yearly saves over twelve monthly payments, from this storefront's own prices.
    ///
    /// Computed, never written down: the two prices are set per country and do not keep the
    /// same ratio everywhere, so a fixed "save 30%" would be true in some countries and a
    /// small lie in the rest. And it replaces "most people choose this", which with no users
    /// yet was a claim about people who do not exist.
    private func badge(for product: Product, among products: [Product]) -> String? {
        guard product.id == "plus_yearly",
              let monthly = products.first(where: { $0.id == "plus_monthly" }),
              monthly.price > 0
        else { return nil }
        let twelveMonths = monthly.price * 12
        let saving = (twelveMonths - product.price) / twelveMonths
        let percent = NSDecimalNumber(decimal: saving * 100).intValue
        return percent >= 5 ? "Saves \(percent)% over monthly" : nil
    }

    @ViewBuilder
    private func messageView(_ message: Store.Message) -> some View {
        switch message {
        case .activated(let plan):
            note("\(plan) is active. Thank you.", tint: Palette.forest, symbol: "checkmark.circle.fill")
        case .pendingActivation:
            note("Your payment went through. We are activating your plan — if it is not on your account yet, it will be the next time you open TREYN.",
                 tint: Palette.navy, symbol: "clock.fill")
        case .awaitingApproval:
            note("This purchase is waiting for approval. Your plan starts as soon as it is approved.",
                 tint: Palette.navy, symbol: "hourglass")
        case .failed(let text):
            note(text, tint: Palette.alert, symbol: "exclamationmark.circle.fill")
        }
    }

    private func note(_ text: String, tint: Color, symbol: String) -> some View {
        HStack(alignment: .top, spacing: Space.s) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(text)
                .font(Type.callout)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Space.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                .fill(tint.opacity(0.08))
        )
    }

    private func footer(_ store: Store) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Button("Restore purchases") {
                Task { await store.restore() }
            }
            .font(Type.callout)
            .tint(Palette.navy)

            // What Apple requires on a subscription screen, and what somebody about to pay
            // is owed anyway: that it renews, and how to stop it.
            Text("Subscriptions renew automatically until cancelled. Cancel any time in Settings › Apple ID › Subscriptions, at least a day before the renewal date.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: Space.l) {
                Link("Terms", destination: URL(string: "https://www.treyn.app/terms")!)
                Link("Privacy", destination: URL(string: "https://www.treyn.app/privacy")!)
            }
            .font(Type.caption)
            .tint(Palette.navy)
        }
    }
}

/// One plan, with what it adds and its price as the App Store states it.
private struct PlanCard: View {
    let product: Product
    let badge: String?
    let isPurchasing: Bool
    let isDisabled: Bool
    let onBuy: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(Type.section)
                        .foregroundStyle(Palette.ink)
                    Text(period)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                }
                Spacer()
                if let badge {
                    Text(badge)
                        .font(Type.caption)
                        .foregroundStyle(Palette.brass)
                }
            }

            VStack(alignment: .leading, spacing: Space.xs) {
                ForEach(features, id: \.self) { feature in
                    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                        Image(systemName: "checkmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(Palette.brass)
                        Text(feature)
                            .font(Type.callout)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            Button(action: onBuy) {
                HStack(spacing: Space.s) {
                    if isPurchasing { ProgressView().controlSize(.small).tint(.white) }
                    // The App Store's own formatted price: currency, tax and rounding exactly
                    // as the person will be charged.
                    Text(isPurchasing ? "Confirming" : "\(product.displayPrice) \(periodSuffix)")
                }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(isDisabled)
            .opacity(isDisabled && !isPurchasing ? 0.5 : 1)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    private var title: String {
        product.id.hasPrefix("tier777") ? "777" : "Plus"
    }

    private var period: String {
        switch product.id {
        case "plus_monthly": "Billed monthly"
        default: "Billed yearly"
        }
    }

    private var periodSuffix: String {
        product.id == "plus_monthly" ? "a month" : "a year"
    }

    /// What each plan adds — only what works in this build.
    ///
    /// Not the roadmap. This is the screen where money changes hands, so everything on it
    /// has to be something the person gets the moment they pay; a feature listed here and
    /// built later is a feature somebody paid for and did not receive. Apple rejects
    /// subscription screens that describe what the app does not yet do, for the same
    /// reason. Add a line here in the same change that ships the feature, never before.
    private var features: [String] {
        if product.id.hasPrefix("tier777") {
            return [
                "100 automatic documents a month",
                "Your year of travel added up — by destination and per kilometre",
                "Earn status twice as fast",
                "Priority support",
            ]
        }
        return [
            "30 automatic documents a month",
            "Your year of travel added up — by destination and per kilometre",
            "Earn status one and a half times as fast",
        ]
    }
}
