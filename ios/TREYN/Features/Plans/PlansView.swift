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
                ForEach(Plan.allCases, id: \.self) { plan in
                    let options = store.products.filter { plan.sells($0.id) }
                    if !options.isEmpty {
                        PlanCard(
                            plan: plan,
                            options: options,
                            introEligible: store.introEligible,
                            purchasing: store.purchasing,
                        ) { product in
                            Task { await store.purchase(product) }
                        }
                    }
                }
            }
        }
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
            Text("Subscriptions renew automatically until cancelled. Cancel any time in Settings › your name › Subscriptions, at least a day before the renewal date.")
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

/// The two paid plans. Each is sold by the month and by the year.
private enum Plan: CaseIterable {
    case plus, tier777

    var name: String { self == .plus ? "Plus" : "777" }

    func sells(_ productId: String) -> Bool {
        productId.hasPrefix(self == .plus ? "plus_" : "tier777_")
    }

    /// What each plan adds — only what works in this build.
    ///
    /// Not the roadmap. This is the screen where money changes hands, so everything on it
    /// has to be something the person gets the moment they pay; a feature listed here and
    /// built later is a feature somebody paid for and did not receive. Apple rejects
    /// subscription screens that describe what the app does not yet do, for the same
    /// reason. Add a line here in the same change that ships the feature, never before.
    var features: [String] {
        switch self {
        case .plus:
            [
                "30 automatic documents a month",
                "Filters across your whole archive",
                "Your trips in your phone's Calendar",
                "Your year of travel added up — by destination and per kilometre",
                "Extra designs for your share card",
                "Earn status one and a half times as fast",
            ]
        case .tier777:
            [
                "Everything in Plus",
                "100 automatic documents a month, and 500 in your first month",
                "Invite up to 5 people to share the plan",
                "Your year as a PDF book",
                "Earn status twice as fast",
                "Priority support",
            ]
        }
    }
}

/// One plan: what it adds, then its yearly and monthly prices as the App Store states them.
private struct PlanCard: View {
    let plan: Plan
    let options: [Product]
    let introEligible: Set<Product.ID>
    let purchasing: Product.ID?
    let onBuy: (Product) -> Void

    private var yearly: Product? { options.first { $0.subscription?.subscriptionPeriod.unit == .year } }
    private var monthly: Product? { options.first { $0.subscription?.subscriptionPeriod.unit == .month } }

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .firstTextBaseline) {
                Text(plan.name)
                    .font(Type.section)
                    .foregroundStyle(Palette.ink)
                Spacer()
                if let saving {
                    Text(saving)
                        .font(Type.caption)
                        .foregroundStyle(Palette.brass)
                }
            }

            VStack(alignment: .leading, spacing: Space.xs) {
                ForEach(plan.features, id: \.self) { feature in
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

            if let yearly {
                VStack(alignment: .leading, spacing: Space.xs) {
                    Button { onBuy(yearly) } label: { label(for: yearly, text: yearlyText(yearly)) }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(purchasing != nil)
                        .opacity(purchasing != nil && purchasing != yearly.id ? 0.5 : 1)
                    if introOffer(for: yearly) != nil {
                        // Apple requires the price after the offer next to the offer itself,
                        // and somebody about to pay is owed it anyway.
                        Text("Then \(yearly.displayPrice) a year. Renews automatically until cancelled.")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            if let monthly {
                Button { onBuy(monthly) } label: { label(for: monthly, text: "\(monthly.displayPrice) a month") }
                    .buttonStyle(SecondaryButtonStyle())
                    .disabled(purchasing != nil)
                    .opacity(purchasing != nil && purchasing != monthly.id ? 0.5 : 1)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    private func label(for product: Product, text: String) -> some View {
        HStack(spacing: Space.s) {
            if purchasing == product.id { ProgressView().controlSize(.small) }
            // The App Store's own formatted price: currency, tax and rounding exactly as the
            // person will be charged.
            Text(purchasing == product.id ? "Confirming" : text)
        }
    }

    /// The introductory offer, when this Apple Account can still have it.
    ///
    /// Apple gives one per subscription group per account, and only the App Store knows
    /// whether this one has been used, so eligibility is asked, never assumed.
    private func introOffer(for product: Product) -> Product.SubscriptionOffer? {
        guard introEligible.contains(product.id) else { return nil }
        return product.subscription?.introductoryOffer
    }

    private func yearlyText(_ product: Product) -> String {
        guard let offer = introOffer(for: product) else { return "\(product.displayPrice) a year" }
        let length = Self.length(offer.period, times: offer.periodCount)
        switch offer.paymentMode {
        case .freeTrial: return "\(length.capitalizedFirst) free"
        case .payUpFront: return "\(offer.displayPrice) for the first \(length)"
        default: return "\(offer.displayPrice) a \(Self.unitName(offer.period.unit)) for \(length)"
        }
    }

    /// "year", "2 years", "month", "6 months".
    private static func length(_ period: Product.SubscriptionPeriod, times count: Int) -> String {
        let total = period.value * max(count, 1)
        let unit = unitName(period.unit)
        return total == 1 ? unit : "\(total) \(unit)s"
    }

    private static func unitName(_ unit: Product.SubscriptionPeriod.Unit) -> String {
        switch unit {
        case .day: "day"
        case .week: "week"
        case .month: "month"
        case .year: "year"
        @unknown default: "period"
        }
    }

    /// What yearly saves over twelve monthly payments, from this storefront's own prices.
    ///
    /// Computed, never written down: the two prices are set per country and do not keep the
    /// same ratio everywhere, so a fixed "save 30%" would be true in some countries and a
    /// small lie in the rest. And it replaces "most people choose this", which with no users
    /// yet was a claim about people who do not exist.
    private var saving: String? {
        guard let yearly, let monthly, monthly.price > 0 else { return nil }
        let twelveMonths = monthly.price * 12
        // Through Double, rounded down: NSDecimalNumber's intValue reads a long fraction like
        // 30.3511705685… as 0, which hid this line entirely.
        let percent = Int(NSDecimalNumber(decimal: (twelveMonths - yearly.price) / twelveMonths * 100).doubleValue)
        return percent >= 5 ? "Yearly saves \(percent)%" : nil
    }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
