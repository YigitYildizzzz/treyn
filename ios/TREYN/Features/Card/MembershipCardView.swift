import PassKit
import SwiftUI

struct MembershipCardView: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.scenePhase) private var scenePhase

    /// The card showed "Plus" to somebody on the free plan. A membership card that states
    /// a plan they do not have is the one thing on this screen that has to be right, so
    /// what it says now comes from the server.
    @State private var account: AccountDTO?
    /// What the server said last time, shown while it cannot be asked: the card read
    /// "———— ———— ————" and "Checking" for as long as somebody was without a signal.
    @State private var saved: CardSnapshot?
    /// The server could not be reached on the last try.
    @State private var unreachable = false
    @State private var isFetchingPass = false
    @State private var walletError: String?
    @State private var pass: PKPass?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    header

                    MembershipCard(
                        // Their name, as they gave it. The card carries nothing beside it
                        // that a stranger could use: no flight, no hotel, no booking.
                        holder: holderName,
                        memberNumber: memberNumber,
                        tier: tier,
                        plan: account?.planLabel ?? saved?.planLabel ?? "—"
                    )
                    .padding(.horizontal, Space.gutter)

                    if unreachable {
                        offlineNote.padding(.horizontal, Space.gutter)
                    }

                    walletButtons
                        .padding(.horizontal, Space.gutter)

                    indicators
                        .padding(.horizontal, Space.gutter)

                    benefits
                        .padding(.horizontal, Space.gutter)

                    InviteSection()
                        .padding(.horizontal, Space.gutter)
                }
                .padding(.bottom, Space.xxxl)
            }
            .pageBackground()
            .scrollIndicators(.hidden)
            .navigationBarTitleDisplayMode(.inline)
        }
        .task { await loadAccount() }
        // Asked again on coming back to the app, or the phone coming back online, when the
        // last try failed: it used to be asked once, when the screen first appeared.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, account == nil || unreachable { Task { await loadAccount(again: true) } }
        }
        .task {
            for await online in Connectivity.changes() where online && (account == nil || unreachable) {
                await loadAccount(again: true)
            }
        }
        .sheet(isPresented: Binding(
            get: { pass != nil },
            set: { if !$0 { pass = nil } },
        )) {
            if let pass { AddPassSheet(pass: pass) }
        }
    }

    private func addToWallet() {
        isFetchingPass = true
        walletError = nil
        Task {
            defer { isFetchingPass = false }
            do throws(APIError) {
                let data = try await appSession.client.walletPass()
                do {
                    pass = try PKPass(data: data)
                } catch {
                    walletError = "The card file did not open. Try again in a moment."
                }
            } catch {
                appSession.handleExpiry(error)
                walletError = error.message
            }
        }
    }

    private func loadAccount(again: Bool = false) async {
        guard account == nil || again, let userId = appSession.session?.userId else { return }
        if saved == nil { saved = CardCache.load(for: userId) }
        // What this must never do is fill a gap with a plausible default: without an
        // answer it shows the last real one, says how old it is, or says it cannot check.
        do throws(APIError) {
            let fresh = try await appSession.client.account()
            account = fresh
            unreachable = false
            CardCache.save(CardSnapshot(ownerId: userId, account: fresh))
            // A name given on another phone reaches this one here.
            if let name = fresh.displayName, !name.isEmpty, name != appSession.session?.displayName {
                appSession.updateDisplayName(name)
            }
        } catch {
            appSession.handleExpiry(error)
            if error != .cancelled { unreachable = true }
        }
    }

    private var offlineNote: some View {
        let note: String = if let saved, account == nil {
            String(localized: "Can't reach TREYN · your card as of \(Fmt.dayMonth(saved.savedAt)), \(Fmt.time(saved.savedAt))")
        } else {
            String(localized: "Can't reach TREYN right now. Your card updates when it can.")
        }
        return Label(note, systemImage: "icloud.slash")
            .font(Type.caption)
            .foregroundStyle(Palette.inkSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// While nothing is known yet: still asking, or unable to ask.
    private var waiting: String {
        unreachable ? String(localized: "Can't check right now") : String(localized: "Checking")
    }

    /// The name the person gave for their card, from the session, which a change made on
    /// this phone updates at once. Nil until they have given one.
    private var holderName: String? {
        guard let name = appSession.session?.displayName, !name.isEmpty else { return nil }
        return name
    }

    /// The member number, as the server gives it: the same one the Wallet pass prints.
    ///
    /// It used to be the first twelve characters of the account id, which left one
    /// membership with two numbers once the pass carried its own. The server's number is
    /// random, so a photo of the card joins to nothing.
    private var memberNumber: String {
        account?.memberNumber ?? saved?.memberNumber ?? "———— ———— ————"
    }

    /// The rung the server says this person is on.
    ///
    /// This used to be the constant `.explorer`, with a comment claiming it was the first
    /// tier. It is the second — 150 points in — so every new account was shown a status it
    /// had not earned. The first rung is `.passenger`, which is also the answer while the
    /// account is still loading: showing somebody a tier above their own, even for a
    /// moment, is the error; showing the one below is merely incomplete.
    private var tier: MembershipTier {
        account.flatMap { MembershipTier(rawValue: $0.status.tier) }
            ?? saved.flatMap { MembershipTier(rawValue: $0.tier) }
            ?? .passenger
    }

    /// Points, and what the next rung needs — the thing a person can actually act on.
    private var qualifyingJourneys: String {
        let points = account?.status.points ?? saved?.points
        let next = account?.status.next ?? saved?.next
        let remaining = account?.status.pointsToNext ?? saved?.pointsToNext
        guard let points else { return waiting }
        if let next = next.flatMap(MembershipTier.init(rawValue:)), let remaining {
            return "\(points) points · \(remaining) to \(next.displayName)"
        }
        return "\(points) points"
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text("Your card")
                .font(Type.display)
                .foregroundStyle(Palette.ink)
                .treynDisplayTracking()
            Text("Your membership, your status, and what you can use")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.gutter)
        .padding(.top, Space.s)
    }

    /// Adding the card to Apple Wallet — or saying plainly that it is not available yet.
    ///
    /// This was the largest button on the screen and it did nothing. A pass has to be signed
    /// with a certificate that only exists once the Apple Developer account does, so until
    /// then the button says so instead of accepting a tap and failing.
    private var walletButtons: some View {
        VStack(spacing: Space.s) {
            if (account?.capabilities.wallet ?? saved?.wallet) == true {
                Button {
                    addToWallet()
                } label: {
                    HStack(spacing: Space.s) {
                        if isFetchingPass { ProgressView().controlSize(.small).tint(.white) }
                        Label("Add to Apple Wallet", systemImage: "wallet.bifold.fill")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(isFetchingPass)
            } else {
                // Not "with the App Store release": what a pass waits on is the signing
                // certificate, which exists as soon as the developer account does — in
                // Xcode builds and TestFlight too, long before anything is released.
                // Unknown is not "not yet": without an answer, it is the connection.
                Label(account == nil && saved == nil && unreachable
                      ? "Apple Wallet needs a connection"
                      : "Apple Wallet isn't available yet",
                      systemImage: "wallet.bifold")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Space.m)
                    .background(
                        RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                            .fill(Palette.sunken)
                    )
            }

            if let walletError {
                Text(walletError)
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
                    .multilineTextAlignment(.center)
            }

            Text("No room number, booking reference or address on the card. It is visible on a locked screen.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
        }
    }

    // MARK: Three indicators
    //
    // The white paper is emphatic that subscription, earned travel status and spendable
    // credit are three different things, and that letting people confuse them is how a
    // loyalty programme ends up owing money it never agreed to. So they get three rows,
    // three labels, and three separate explanations of how each one moves.

    private var indicators: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Your membership")

            VStack(spacing: 0) {
                IndicatorRow(
                    label: "Subscription",
                    value: account?.planLabel ?? saved?.planLabel ?? "—",
                    detail: account?.planDetail ?? saved?.planDetail ?? waiting,
                    explanation: "The feature plan you bought",
                    tint: Palette.navy
                )
                Hairline(inset: Space.l)
                IndicatorRow(
                    label: "Travel status",
                    value: tier.displayName,
                    detail: qualifyingJourneys,
                    explanation: "Your qualifying travel history",
                    tint: Palette.brass
                )
                Hairline(inset: Space.l)
                IndicatorRow(
                    label: "Reward credit",
                    value: "0",
                    detail: "No funded offers yet",
                    explanation: "Balance you can spend on specific offers",
                    tint: Palette.inkTertiary
                )
            }
            .cardSurface()

            Text("A subscription never earns status on its own. Paid plans multiply what qualifying travel earns, and status never converts to credit.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Benefits — honest empty state

    private var benefits: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Offers")

            VStack(alignment: .leading, spacing: Space.s) {
                Image(systemName: "tag")
                    .font(.system(size: 22, weight: .light))
                    .foregroundStyle(Palette.inkTertiary)
                    .padding(.bottom, Space.xs)

                Text("No offers available yet")
                    .font(Type.bodyEmphasis)
                    .foregroundStyle(Palette.ink)

                Text("Partner offers appear here with their full terms as they go live. Your card carries your archive and your membership either way.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Space.l)
            .background(
                RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                    .fill(Palette.sunken)
            )
        }
    }

}

// MARK: - Indicator row

private struct IndicatorRow: View {
    let label: LocalizedStringKey
    /// A plan or status name, which is a proper noun and stays as authored.
    let value: String
    /// Authored text, not a key: the plan detail comes from the server and the journey
    /// count is built at runtime, and neither can be looked up in a strings table.
    let detail: String
    let explanation: LocalizedStringKey
    let tint: Color

    var body: some View {
        HStack(alignment: .center, spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .font(Type.bodyEmphasis)
                    .foregroundStyle(Palette.ink)
                Text(explanation)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }

            Spacer(minLength: Space.s)

            VStack(alignment: .trailing, spacing: 2) {
                Text(value)
                    .font(Type.figure)
                    .foregroundStyle(tint)
                Text(detail)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                    .multilineTextAlignment(.trailing)
            }
        }
        .padding(Space.l)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - The card itself

/// The membership card.
///
/// Deep forest, brass foil, and a slow parallax tilt driven 1:1 by the finger. The tilt is
/// the only piece of decorative motion in the app and it earns its place: this is the one
/// object the user is meant to feel ownership of.
///
/// What is deliberately *not* on it: the next hotel, a room number, a PNR, a home address.
/// A Wallet card is visible on a locked phone in someone else's hand.
struct MembershipCard: View {
    /// The person's name, or nil before they have given one: the card then prints the line
    /// it has always printed in its place.
    let holder: String?
    let memberNumber: String
    let tier: MembershipTier
    let plan: String

    private var style: TierCardStyle { tier.style }

    @State private var tilt: CGSize = .zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let aspect: CGFloat = 1.586  // ISO/IEC 7810 ID-1, the credit-card ratio

    var body: some View {
        ZStack {
            background
            content
        }
        .aspectRatio(aspect, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .strokeBorder(style.sheen.opacity(0.09 * style.sheenStrength), lineWidth: 1)
        )
        .shadow(color: style.base.opacity(0.32), radius: 18, y: 10)
        .rotation3DEffect(.degrees(rotationX), axis: (x: 1, y: 0, z: 0), perspective: 0.6)
        .rotation3DEffect(.degrees(rotationY), axis: (x: 0, y: 1, z: 0), perspective: 0.6)
        .gesture(dragToTilt)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("TREYN membership card. \(holder ?? "Window Seat, Always"), \(tier.displayName) status, \(plan) plan.")
    }

    // Capped so the card leans rather than spins, and divided so the movement lags the
    // finger slightly — a card has mass.
    private var rotationX: Double { reduceMotion ? 0 : Double(-tilt.height / 14).clamped(to: -9...9) }
    private var rotationY: Double { reduceMotion ? 0 : Double(tilt.width / 14).clamped(to: -9...9) }

    private var dragToTilt: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { tilt = $0.translation }
            .onEnded { _ in
                withAnimation(.spring(response: 0.55, dampingFraction: 0.62)) { tilt = .zero }
            }
    }

    private var background: some View {
        ZStack {
            style.base

            // Light falling across the card from the top left.
            LinearGradient(
                colors: [
                    style.sheen.opacity(0.13 * style.sheenStrength),
                    .clear,
                    Color.black.opacity(style.isLight ? 0.07 : 0.16),
                ],
                startPoint: .topLeading, endPoint: .bottomTrailing
            )

            // A soft highlight that shifts with the tilt, so the surface reads as lacquered.
            RadialGradient(
                colors: [style.sheen.opacity(0.16 * style.sheenStrength), .clear],
                center: UnitPoint(x: 0.28 + tilt.width / 1400, y: 0.18 + tilt.height / 1400),
                startRadius: 6, endRadius: 320
            )

            EngravedRoutePattern()
                .stroke(style.sheen.opacity(0.055 * style.sheenStrength), lineWidth: 1)
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                Text("TREYN")
                    .font(.system(.title3, design: .serif, weight: .semibold))
                    .tracking(3.2)
                    .foregroundStyle(style.ink(0.95))

                Spacer()

                Image(systemName: "globe.europe.africa.fill")
                    .font(.system(size: 17, weight: .regular))
                    .foregroundStyle(style.accent.opacity(0.85))
            }

            Spacer()

            VStack(alignment: .leading, spacing: Space.xs) {
                // In the capitals of the name's own language: YİĞİT, not YIĞIT.
                Text(holder.map(Fmt.printedName) ?? "WINDOW SEAT, ALWAYS")
                    .font(.system(.subheadline, weight: .medium))
                    .tracking(1.6)
                    .foregroundStyle(style.ink(0.88))

                Text(memberNumber)
                    .font(.system(.body, design: .monospaced, weight: .medium))
                    .tracking(2.2)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [style.accent, style.numberHighlight, style.accent],
                            startPoint: .leading, endPoint: .trailing
                        )
                    )
            }

            Spacer().frame(height: Space.l)

            HStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Status")
                        .font(.system(size: 8, weight: .semibold))
                        .tracking(1.1)
                        .textCase(.uppercase)
                        .foregroundStyle(style.ink(0.62))
                    Text(tier.displayName)
                        .font(.system(.footnote, design: .serif, weight: .semibold))
                        .foregroundStyle(style.ink(0.92))
                }

                Spacer()

                Text(plan)
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.9)
                    .textCase(.uppercase)
                    .foregroundStyle(style.onAccent)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(style.accent))
            }
        }
        .padding(Space.l)
    }
}

/// Fine engraved arcs across the card, like the guilloché on a banknote.
/// Drawn rather than shipped as an image so it stays crisp at any size.
private nonisolated struct EngravedRoutePattern: Shape {
    nonisolated func path(in rect: CGRect) -> Path {
        var path = Path()
        let count = 7
        for i in 0..<count {
            let progress = CGFloat(i) / CGFloat(count - 1)
            let start = CGPoint(x: rect.minX - rect.width * 0.1,
                                y: rect.maxY * (0.42 + progress * 0.62))
            let end = CGPoint(x: rect.maxX + rect.width * 0.1,
                              y: rect.maxY * (0.08 + progress * 0.62))
            let control = CGPoint(x: rect.midX,
                                  y: rect.maxY * (0.05 + progress * 0.52))
            path.move(to: start)
            path.addQuadCurve(to: end, control: control)
        }
        return path
    }
}

private extension Double {
    func clamped(to range: ClosedRange<Double>) -> Double {
        Swift.min(Swift.max(self, range.lowerBound), range.upperBound)
    }
}

#Preview {
    MembershipCardView().environment(Archive())
}

/// All four cards together, because a tier ladder is only right when the rungs are seen
/// side by side: the paper card has to hold its own next to the graphite one.
#Preview("Tier ladder") {
    ScrollView {
        VStack(spacing: Space.l) {
            ForEach(MembershipTier.allCases, id: \.self) { tier in
                MembershipCard(
                    holder: tier == .passenger ? nil : "Yiğit Yıldız",
                    memberNumber: "0000 0000 0001",
                    tier: tier,
                    plan: tier == .passenger ? "Member" : "Plus"
                )
            }
        }
        .padding(Space.gutter)
    }
    .pageBackground()
}

/// Apple's own "Add to Wallet" sheet. The system shows the card and asks; the app does not
/// get to add anything to somebody's Wallet on its own.
private struct AddPassSheet: UIViewControllerRepresentable {
    let pass: PKPass

    func makeUIViewController(context: Context) -> UIViewController {
        PKAddPassesViewController(pass: pass) ?? UIViewController()
    }

    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}
