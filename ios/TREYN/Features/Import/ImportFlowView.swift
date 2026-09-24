import SwiftUI

struct ImportFlowView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    intro
                    primaryMethods
                    connections
                    manual
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxxl)
            }
            .background(Palette.paper)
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
        }
        .animation(.snappy(duration: 0.2), value: copied)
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

    /// Manual entry belongs here and is genuinely planned: the quota rules already make it
    /// free, because the person did the work themselves. It is not drawn yet rather than
    /// drawn as a button that goes nowhere.
    private var manual: some View { EmptyView() }
}

// MARK: - Method card

private struct MethodCard: View {
    let symbol: String
    let title: LocalizedStringKey
    let subtitle: LocalizedStringKey
    let tint: Color
    /// The user's own import address — never translated.
    var trailing: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Space.l) {
                ZStack {
                    RoundedRectangle(cornerRadius: Radius.medium, style: .continuous)
                        .fill(tint.opacity(0.10))
                    Image(systemName: symbol)
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(tint)
                }
                .frame(width: 48, height: 48)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                        .multilineTextAlignment(.leading)
                    Text(subtitle)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    if let trailing {
                        Text(trailing)
                            .font(Type.code)
                            .foregroundStyle(tint)
                            .padding(.top, 3)
                    }
                }

                Spacer(minLength: 0)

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

// MARK: - Draft review

/// The screen the whole product rests on.
///
/// The parser produced a draft; the user confirms it. Two rules shape the design:
/// nothing enters the archive without a look, and a field the parser was unsure about is
/// marked as a *question*, not an error. Get this wrong and every later feature inherits
/// bad data that the user never agreed to.
struct DraftReviewView: View {
    let segment: Segment
    @Environment(\.dismiss) private var dismiss

    @State private var mode: TransportMode
    @State private var origin: String
    @State private var destination: String
    @State private var departure: Date
    @State private var arrival: Date
    @State private var carrier: String
    @State private var resolved: Set<String> = []

    init(segment: Segment) {
        self.segment = segment
        _mode = State(initialValue: segment.mode)
        _origin = State(initialValue: segment.origin.city)
        _destination = State(initialValue: segment.destination.city)
        _departure = State(initialValue: segment.scheduledDeparture)
        _arrival = State(initialValue: segment.scheduledArrival)
        _carrier = State(initialValue: segment.carrier)
    }

    private var outstanding: Int {
        segment.uncertainFields.subtracting(resolved).count
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                intro
                fields
                actions
                footnote
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .background(Palette.paper)
        .scrollIndicators(.hidden)
        .navigationTitle("Check the draft")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            Text(outstanding == 0
                 ? "This all looks right"
                 : "\(outstanding) fields we are unsure about")
                .font(Type.title)
                .foregroundStyle(Palette.ink)
                .treynDisplayTracking()
                .contentTransition(.opacity)

            Text(outstanding == 0
                 ? "Add it to your archive. You can edit or delete it at any time."
                 : "Here is what we read from your document. Check the flagged fields. We never file anything we are not sure about.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Space.s)
        .animation(.spring(response: 0.35, dampingFraction: 0.85), value: outstanding)
    }

    private var fields: some View {
        VStack(spacing: 0) {
            DraftFieldRow(label: "Type", value: mode.label, symbol: mode.symbol, isUncertain: false)
            Hairline(inset: Space.l)
            DraftFieldRow(label: "From", value: origin, isUncertain: false)
            Hairline(inset: Space.l)
            DraftFieldRow(label: "To", value: destination, isUncertain: false)
            Hairline(inset: Space.l)
            DraftFieldRow(label: "Departs", value: "\(Fmt.dayMonth(departure)) · \(Fmt.time(departure))", isUncertain: false)
            Hairline(inset: Space.l)
            DraftFieldRow(
                label: "Arrives",
                value: "\(Fmt.dayMonth(arrival)) · \(Fmt.time(arrival))",
                isUncertain: isUncertain("arrival"),
                hint: "The arrival time was not legible",
                onConfirm: { confirm("arrival") }
            )
            Hairline(inset: Space.l)
            DraftFieldRow(
                label: "Operator",
                value: carrier,
                isUncertain: isUncertain("carrier"),
                hint: "Two operator names appear on the document",
                onConfirm: { confirm("carrier") }
            )
        }
        .cardSurface()
    }

    private func isUncertain(_ field: String) -> Bool {
        segment.uncertainFields.contains(field) && !resolved.contains(field)
    }

    private func confirm(_ field: String) {
        withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) {
            _ = resolved.insert(field)
        }
    }

    private var actions: some View {
        VStack(spacing: Space.s) {
            Button {
                dismiss()
            } label: {
                Text(outstanding == 0 ? "Add to archive" : "Add anyway")
            }
            .buttonStyle(PrimaryButtonStyle())

            Button("Edit manually") {}
                .buttonStyle(SecondaryButtonStyle())
        }
    }

    private var footnote: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(spacing: Space.s) {
                Image(systemName: "doc.text")
                    .font(.system(size: 11))
                Text("Source: milan-zurich-EC314.pdf · 2 pages")
                    .font(Type.caption)
            }
            .foregroundStyle(Palette.inkTertiary)

            Text("The original file is deleted 30 days after you confirm it. Keep it in your archive if you would rather hold on to it.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Draft field row

private struct DraftFieldRow: View {
    let label: LocalizedStringKey
    /// The parsed value itself — shown as read from the document.
    let value: String
    var symbol: String?
    var isUncertain: Bool
    var hint: LocalizedStringKey?
    var onConfirm: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(spacing: Space.m) {
                Text(label)
                    .font(Type.label)
                    .foregroundStyle(Palette.inkSecondary)
                    .frame(width: 76, alignment: .leading)

                HStack(spacing: 6) {
                    if let symbol {
                        Image(systemName: symbol)
                            .font(.system(size: 12))
                            .foregroundStyle(Palette.inkSecondary)
                    }
                    Text(value)
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                }

                Spacer(minLength: 0)

                if isUncertain {
                    Image(systemName: "questionmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundStyle(Palette.unverified)
                        .transition(.scale.combined(with: .opacity))
                } else {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Palette.mode(.train))
                        .transition(.scale.combined(with: .opacity))
                }
            }

            if isUncertain, let hint {
                HStack(spacing: Space.s) {
                    Text(hint)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)

                    Spacer(minLength: Space.s)

                    Button("Correct") { onConfirm?() }
                        .font(Type.label)
                        .foregroundStyle(Palette.navy)
                        .padding(.horizontal, Space.m)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(Palette.navy.opacity(0.10)))
                        .buttonStyle(.plain)
                }
                .padding(.leading, 76 + Space.m)
            }
        }
        .padding(Space.l)
        .background(isUncertain ? Palette.unverified.opacity(0.05) : .clear)
    }
}

#Preview {
    ImportFlowView()
}
