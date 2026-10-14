import SwiftUI

struct ImportFlowView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var copied = false
    @State private var showingManual = false
    @State private var showingConsent = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    intro
                    if archive.aiConsent?.granted == false { consentCard }
                    primaryMethods
                    manual
                    if ProviderConnections.shown { connections }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxxl)
            }
            .pageBackground()
            .scrollIndicators(.hidden)
            .navigationTitle("Add a record")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }
                        .tint(Palette.inkSecondary)
                }
            }

        }
    }

    private var intro: some View {
        Text("How would you like to add it?")
            .font(Type.title)
            .foregroundStyle(Palette.ink)
            .treynDisplayTracking()
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, Space.s)
    }

    // MARK: Forwarding
    //
    // The one method that works end to end today, so it is the only one presented as a
    // method. Picking a document is a real plan and a real endpoint away; offering the
    // button now would take somebody to a screen that invents a booking, which is the
    // worst thing this particular app could do.

    private var primaryMethods: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("Forward the confirmation to your own TREYN address. We read it and show you what we found before anything is filed.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)

            if let address = appSession.importAddress {
                Button {
                    UIPasteboard.general.string = address
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        copied = false
                    }
                } label: {
                    HStack(spacing: Space.s) {
                        Text(address)
                            .font(Type.code)
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                        Spacer(minLength: Space.s)
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .foregroundStyle(copied ? Palette.forest : Palette.navy)
                    }
                    .padding(Space.l)
                    .cardSurface()
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Copy your import address, \(address)")
            }

            Text("It is yours alone and you can replace it at any time. Flights, trains, buses, ferries and stays all work.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)

            // Bulk history import: the same address, many emails at once.
            NavigationLink {
                HistoryImportView()
            } label: {
                HStack(spacing: Space.m) {
                    Image(systemName: "tray.full")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Palette.navy)
                        .frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Bring in years of bookings")
                            .font(Type.bodyEmphasis)
                            .foregroundStyle(Palette.ink)
                        Text("Forward old confirmations as attachments, up to 100 at a time.")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: Space.s)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                }
                .padding(Space.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface()
            }
            .buttonStyle(Pressable(scale: 0.985))
        }
        .animation(.snappy(duration: 0.2), value: copied)
    }

    // MARK: Permission
    //
    // Asked here, before the first booking is forwarded, rather than discovered afterwards
    // as a booking that never turned into a draft.

    private var consentCard: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text("Before we read your bookings")
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
            Text("Forwarded bookings are read by an AI model from \(archive.aiConsent?.provider ?? "Anthropic"). We ask once, and only read them with your permission.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("Read how it works") { showingConsent = true }
                .buttonStyle(SecondaryButtonStyle())
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
        .sheet(isPresented: $showingConsent) {
            AIConsentView()
        }
    }

    // MARK: Account connections
    //
    // Three states, shown separately and labelled truthfully. Listing Booking.com under a
    // heading that implies a working connection would be the single fastest way to burn
    // the trust this product is built on — so it sits under "waiting", greyed, untappable.

    private var connections: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Connect an account")

            VStack(spacing: 0) {
                ProviderRow(
                    name: "Gmail",
                    detail: "Find travel emails automatically",
                    state: .review
                )
                Hairline(inset: Space.l)
                ProviderRow(
                    name: "Booking.com",
                    detail: "Sync your booking history",
                    state: .awaitingAccess
                )
                Hairline(inset: Space.l)
                ProviderRow(
                    name: "Trip.com",
                    detail: "Sync your booking history",
                    state: .awaitingAccess
                )
            }
            .cardSurface()

            Text("You sign in on the provider's own screen. TREYN never asks for your password and never stores it.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: By hand
    //
    // Second, under forwarding, because a booking is always the better record: it earns
    // status and a typed-in trip does not. But a trip whose ticket is long gone still
    // happened, and belongs on the map. Free on every plan — nothing is read.

    private var manual: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "No ticket to forward?")

            Button {
                showingManual = true
            } label: {
                HStack(spacing: Space.m) {
                    Image(systemName: "hand.draw")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(Palette.navy)
                        .frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Add a trip by hand")
                            .font(Type.bodyEmphasis)
                            .foregroundStyle(Palette.ink)
                        Text("On your map and in your archive. It doesn't earn status.")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: Space.s)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                }
                .padding(Space.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface()
            }
            .buttonStyle(Pressable(scale: 0.985))
        }
        // Filing a record closes this sheet too: the trip is what the person came for, and
        // it is on the Journeys screen underneath.
        .sheet(isPresented: $showingManual) {
            ManualRecordView(onFiled: { dismiss() })
        }
    }
}

// MARK: - Provider row

private struct ProviderRow: View {
    /// A brand name, which stays as authored in every language.
    let name: String
    let detail: LocalizedStringKey
    let state: ConnectionState

    enum ConnectionState {
        case available
        /// Technically possible, but gated behind Google's restricted-scope review.
        case review
        /// No verified consumer API. Shown, but never dressed up as connectable.
        case awaitingAccess

        var label: String {
            switch self {
            case .available:      String(localized: "Connect", comment: "Provider connection state")
            case .review:         String(localized: "In review", comment: "Provider connection state")
            case .awaitingAccess: String(localized: "Coming soon", comment: "Provider connection state")
            }
        }

        var isEnabled: Bool { self == .available }

        var tint: Color {
            switch self {
            case .available:      Palette.navy
            case .review:         Palette.inkSecondary
            case .awaitingAccess: Palette.inkTertiary
            }
        }
    }

    var body: some View {
        HStack(spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name)
                    .font(Type.bodyEmphasis)
                    .foregroundStyle(state.isEnabled ? Palette.ink : Palette.inkSecondary)
                Text(detail)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }

            Spacer(minLength: Space.s)

            Text(state.label)
                .font(Type.eyebrow)
                .tracking(0.4)
                .textCase(.uppercase)
                .foregroundStyle(state.tint)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Capsule().fill(state.tint.opacity(0.10)))
        }
        .padding(Space.l)
        .opacity(state.isEnabled ? 1 : 0.75)
        .accessibilityElement(children: .combine)
        .accessibilityHint(state.isEnabled ? "" : "Not available yet")
    }
}

#Preview {
    ImportFlowView()
}
