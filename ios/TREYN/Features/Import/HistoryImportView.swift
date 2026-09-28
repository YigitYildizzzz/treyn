import SwiftUI

/// Bulk history import: years of booking emails, forwarded in a few sends.
///
/// Nothing new to learn on our side of it — the import address already reads what it is
/// sent, and an email forwarded *as an attachment* is read as a booking of its own. What
/// people need is the part that happens in their mail app, said for the apps they use, and
/// an honest line about how many their plan reads and what happens to the rest.
struct HistoryImportView: View {
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var copied = false
    @State private var showingPlans = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                VStack(alignment: .leading, spacing: Space.s) {
                    Text("Bring your history")
                        .font(Type.display)
                        .foregroundStyle(Palette.ink)
                        .treynDisplayTracking()
                    Text("Years of booking emails can come in at once. Forward them to your TREYN address as attachments: every email you attach becomes a booking of its own, up to 100 in one message.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                step(1, "Copy your address") { address }

                step(2, "Forward as attachments") {
                    VStack(alignment: .leading, spacing: 0) {
                        client("Gmail, on a computer",
                               "Search for your bookings — an airline's name, or “booking confirmation”. Tick the ones you want, open the ⋮ menu above the list and choose Forward as attachment.")
                        Hairline(inset: Space.l)
                        client("Apple Mail on a Mac",
                               "Select the messages, then choose Message › Forward as Attachment.")
                        Hairline(inset: Space.l)
                        client("Outlook",
                               "Select the messages, then choose Forward as attachment.")
                    }
                    .cardSurface()
                    Text("Mail apps on iPhone forward one email at a time. That works too, it just takes longer.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                step(3, "Confirm what we found") {
                    Text("Each booking arrives as a draft in Journeys. Nothing is filed until you've checked it.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                allowance
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .background(Palette.paper)
        .scrollIndicators(.hidden)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingPlans, onDismiss: {
            Task { await archive.load(using: appSession, force: true) }
        }) {
            PlansView()
        }
    }

    private func step<Content: View>(
        _ number: Int,
        _ title: LocalizedStringKey,
        @ViewBuilder content: () -> Content,
    ) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: Space.s) {
                Text("\(number)")
                    .font(Type.label)
                    .foregroundStyle(Palette.paper)
                    .frame(width: 22, height: 22)
                    .background(Circle().fill(Palette.navy))
                Text(title)
                    .font(Type.section)
                    .foregroundStyle(Palette.ink)
            }
            .accessibilityElement(children: .combine)
            content()
        }
    }

    private func client(_ name: LocalizedStringKey, _ how: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name)
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
            Text(how)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var address: some View {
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
    }

    // MARK: How many are read

    /// What this plan reads, and what happens to the rest: kept, and read as allowance
    /// comes back. Said before anybody forwards two hundred emails, not after.
    @ViewBuilder
    private var allowance: some View {
        let quota = archive.importQuota
        VStack(alignment: .leading, spacing: Space.m) {
            Text(allowanceLine(quota))
                .font(Type.callout)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("Every email you attach counts once, whatever it turns out to be, so send bookings rather than newsletters.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
            if quota?.plan != "tier777" {
                Button("See 777") { showingPlans = true }
                    .buttonStyle(SecondaryButtonStyle())
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    private func allowanceLine(_ quota: ImportQuotaDTO?) -> String {
        guard let quota else {
            return String(localized: "Your plan reads a set number each month. Anything over waits, kept safe, and is read as the allowance comes back.")
        }
        let family = quota.sharedWithFamily == true ? " " + String(localized: "It's one allowance for your whole family.") : ""
        if quota.plan == "tier777" {
            let line = quota.firstMonth == true
                ? String(localized: "Your first month on 777 reads up to \(quota.allowance) bookings, so years of trips can come in now. After that it's 100 a month.")
                : String(localized: "777 reads \(quota.allowance) a month. Anything over waits, kept safe, and is read as the allowance comes back.")
            return line + family
        }
        return String(localized: "Your plan reads \(quota.allowance) a month. Anything over waits, kept safe, and is read as the allowance comes back. 777 reads up to 500 in its first month, so a decade of trips arrives at once.")
    }
}
