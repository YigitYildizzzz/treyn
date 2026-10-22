import SwiftUI

/// Account, plan, address, privacy.
///
/// Everything here is either about what the user bought, what they've connected, or what
/// leaves their phone. Grouping it that way — rather than as one long settings list — means
/// the two questions people actually arrive with ("what am I paying for?" and "who can see
/// this?") each have an obvious place to land.
///
/// Every figure on this screen comes from the server. It used to come from constants at the
/// top of this file, which meant the one place a person goes to check what is true about
/// their account showed them a convincing description of somebody who does not exist.
struct AccountView: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    @State private var model: AccountModel?
    @State private var addressCopied = false
    @State private var showingDeleteConfirmation = false
    @State private var showingResetConfirmation = false
    @State private var showingCalendarReset = false
    @State private var showingPlans = false
    @State private var editingName = false
    @State private var showingFamily = false
    @State private var showingConsent = false
    @State private var showingConsentOff = false
    @State private var isExporting = false
    @State private var exportedFile: URL?
    @State private var exportError: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    if let account = model?.account {
                        Button { editingName = true } label: { identity(account) }
                            .buttonStyle(Pressable())
                            .accessibilityHint("Changes the name on your card")
                        plan(account)
                        if account.family != nil { familySection(account) }
                        calendarSection(account)
                        importAddressSection(account)
                        if ProviderConnections.shown { connections }
                        privacy
                        support
                        signOutSection
                    } else if let message = model?.errorMessage {
                        RetryNote(message: message) {
                            Task { await model?.load(force: true) }
                        }
                    } else {
                        LoadingNote(label: "Loading your account")
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxxl)
            }
            .pageBackground()
            .scrollIndicators(.hidden)
            .navigationTitle("Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Done") { dismiss() }
                        .tint(Palette.navy)
                }
            }
            .confirmationDialog(
                "Delete your account?",
                isPresented: $showingDeleteConfirmation,
                titleVisibility: .visible
            ) {
                Button("Delete everything", role: .destructive) {
                    Task {
                        if await model?.deleteAccount() == true { dismiss() }
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This removes your records, files, connections and card. Your App Store subscription is cancelled separately.")
            }
            .confirmationDialog(
                "Get a new import address?",
                isPresented: $showingResetConfirmation,
                titleVisibility: .visible
            ) {
                Button("Replace address", role: .destructive) {
                    Task { await model?.resetImportAddress() }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Mail sent to your current address will stop arriving. Anything already in your archive stays.")
            }
            // Inside the stack: a destination declared outside it has nothing to push onto.
            .navigationDestination(isPresented: $showingFamily) {
                FamilyView(family: model?.account?.family) {
                    // Joining or leaving changes the plan, and the plan decides what every
                    // other screen offers.
                    Task {
                        await model?.load(force: true)
                        await archive.load(using: appSession, force: true)
                    }
                }
            }
        }
        .sheet(isPresented: $showingPlans, onDismiss: {
            // A purchase changes the plan; show the new one rather than the old.
            Task { await model?.load(force: true) }
        }) {
            PlansView()
        }
        .sheet(item: $exportedFile) { url in
            ShareSheet(items: [url])
        }
        .sheet(isPresented: $editingName) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: Space.xl) {
                        Text("As it goes on your membership card, here and in Apple Wallet. A card already in Wallet shows the new name once it refreshes: open it, tap ··· and pull down.")
                            .font(Type.callout)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                        NameForm(current: model?.account?.displayName, actionTitle: "Save") { _ in
                            editingName = false
                            Task { await model?.load(force: true) }
                        }
                    }
                    .padding(.horizontal, Space.gutter)
                    .padding(.vertical, Space.l)
                }
                .pageBackground()
                .navigationTitle("Your name")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Cancel") { editingName = false }
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
        .task {
            if model == nil { model = AccountModel(session: appSession) }
            await model?.load()
        }
    }

    // MARK: Identity

    private func identity(_ account: AccountDTO) -> some View {
        HStack(spacing: Space.l) {
            ZStack {
                Circle().fill(Palette.forest)
                Text(initials(of: account.presentedName))
                    .font(.system(.title3, design: .serif, weight: .semibold))
                    .foregroundStyle(Palette.paper)
            }
            .frame(width: 58, height: 58)

            VStack(alignment: .leading, spacing: 2) {
                Text(account.presentedName)
                    .font(Type.place)
                    .foregroundStyle(Palette.ink)
                Text(account.email)
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                // Their own history, not an invented membership number: how long they
                // have been here is a fact, and it is the one worth showing.
                Text("Member since \(Fmt.dayMonth(account.memberSince))")
                    .font(Type.code)
                    .foregroundStyle(Palette.inkTertiary)
            }

            Spacer(minLength: 0)

            Image(systemName: "pencil")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.inkTertiary)
        }
        .padding(.top, Space.s)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func initials(of name: String) -> String {
        let parts = name.split(whereSeparator: { $0 == " " || $0 == "." })
        let letters = parts.prefix(2).compactMap(\.first).map(String.init).joined()
        return letters.isEmpty ? "T" : letters.uppercased()
    }

    // MARK: Plan

    private func plan(_ account: AccountDTO) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Plan")

            VStack(spacing: 0) {
                HStack {
                    Text(account.planLabel)
                        .font(Type.callout)
                        .foregroundStyle(Palette.ink)
                    Spacer()
                    Text(account.planDetail)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
                .padding(Space.l)

                Hairline(inset: Space.l)

                VStack(alignment: .leading, spacing: Space.s) {
                    HStack {
                        Text("Automatic documents")
                            .font(Type.callout)
                            .foregroundStyle(Palette.ink)
                        Spacer()
                        Text("\(account.quota.used) of \(account.quota.allowance)")
                            .font(Type.figureSmall)
                            .foregroundStyle(Palette.inkSecondary)
                    }

                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Palette.sunken)
                            Capsule()
                                .fill(Palette.navy)
                                .frame(width: max(geo.size.width * quotaFraction(account), 4))
                        }
                    }
                    .frame(height: 5)

                    Text(quotaNote(account))
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(Space.l)

                // Shown only for a subscription the App Store actually holds. A free
                // account has nothing to manage, and a month earned by inviting friends
                // is not cancellable there.
                Hairline(inset: Space.l)
                if account.planSource == "store" {
                    Row(title: "Manage subscription", detail: nil, value: nil, chevron: true) {
                        openURL(URL(string: "https://apps.apple.com/account/subscriptions")!)
                    }
                } else {
                    Row(title: account.plan == "member" ? "See plans" : "Change plan",
                        detail: nil, value: nil, chevron: true) {
                        showingPlans = true
                    }
                }
            }
            .cardSurface()
        }
    }

    private func quotaNote(_ account: AccountDTO) -> String {
        var parts: [String] = []
        if account.quota.firstMonth == true {
            parts.append(String(localized: "Your first month on 777 reads up to 500, so years of past trips can come in at once."))
        }
        if account.quota.sharedWithFamily == true {
            parts.append(String(localized: "One allowance for your whole family."))
        }
        parts.append(String(localized: "Resets on the \(ordinal(account.quota.resetsOnDay)). Failed processing and re-sending the same document don't count."))
        return parts.joined(separator: " ")
    }

    // MARK: Family

    private func familySection(_ account: AccountDTO) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Family")
            VStack(spacing: 0) {
                Row(
                    title: LocalizedStringKey(familyTitle(account.family)),
                    detail: LocalizedStringKey(familyDetail(account.family)),
                    value: nil,
                    chevron: true,
                ) {
                    showingFamily = true
                }
            }
            .cardSurface()
        }
    }

    private func familyTitle(_ family: FamilyDTO?) -> String {
        guard let family else { return "" }
        if family.isMember {
            return String(localized: "\(family.owner?.presentedName ?? "Your")'s family")
        }
        return family.isOwner ? String(localized: "Your family") : String(localized: "Join a family")
    }

    private func familyDetail(_ family: FamilyDTO?) -> String {
        guard let family else { return "" }
        if family.isMember {
            return family.active
                ? String(localized: "You're on 777 through their family.")
                : String(localized: "Their 777 has ended, so you're on your own plan.")
        }
        if family.isOwner {
            if family.members.isEmpty && family.invites.isEmpty {
                return String(localized: "Share 777 with up to \(family.seats) people.")
            }
            let joined = String(localized: "\(family.members.count) of \(family.seats) joined")
            return family.invites.isEmpty
                ? joined
                : joined + String(localized: ", \(family.invites.count) invited")
        }
        return String(localized: "Enter a code somebody on 777 sent you.")
    }

    private func quotaFraction(_ account: AccountDTO) -> Double {
        account.quota.allowance > 0
            ? min(Double(account.quota.used) / Double(account.quota.allowance), 1)
            : 0
    }

    /// "14th", "1st", "22nd" — the day their allowance comes back.
    private func ordinal(_ day: Int) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .ordinal
        formatter.locale = Fmt.appLocale
        return formatter.string(from: NSNumber(value: day)) ?? "\(day)"
    }

    // MARK: Import address

    // MARK: Calendar

    /// Trips in the phone's own calendar: upcoming legs with reminders, and a look back on
    /// each trip's anniversary. Subscribed once; the calendar keeps itself up to date.
    private func calendarSection(_ account: AccountDTO) -> some View {
        let calendar = account.calendar
        return VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Calendar")
            VStack(spacing: 0) {
                if calendar?.included == true {
                    Row(
                        title: calendar?.url == nil ? "Add your trips to Calendar" : "Add to Calendar again",
                        detail: "Upcoming trips with reminders, and a look back on the anniversary of each one.",
                        value: nil,
                        chevron: true,
                    ) {
                        Task { await subscribeToCalendar(reset: false) }
                    }
                    if calendar?.url != nil {
                        Hairline(inset: Space.l)
                        Row(
                            title: "Reset calendar link",
                            detail: "The old link stops updating. Add it to Calendar again afterwards.",
                            value: nil,
                        ) {
                            showingCalendarReset = true
                        }
                    }
                } else {
                    Row(
                        title: "Your trips in Calendar",
                        detail: "Upcoming trips with reminders, and a look back each year. Comes with Plus.",
                        value: "Plus",
                        chevron: true,
                    ) {
                        showingPlans = true
                    }
                }
            }
            .cardSurface()
        }
        .confirmationDialog(
            "Reset the calendar link?",
            isPresented: $showingCalendarReset,
            titleVisibility: .visible,
        ) {
            Button("Reset and add again") {
                Task { await subscribeToCalendar(reset: true) }
            }
        } message: {
            Text("Anything subscribed to the old link stops updating.")
        }
    }

    /// `webcal://` is what makes iOS offer to subscribe, rather than download a file once.
    private func subscribeToCalendar(reset: Bool) async {
        guard let link = await model?.calendarLink(reset: reset),
              var components = URLComponents(url: link, resolvingAgainstBaseURL: false)
        else { return }
        components.scheme = "webcal"
        if let webcal = components.url { openURL(webcal) }
    }

    private func importAddressSection(_ account: AccountDTO) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Your import address")

            VStack(alignment: .leading, spacing: Space.m) {
                HStack(spacing: Space.s) {
                    Text(account.importAddress)
                        .font(Type.code)
                        .foregroundStyle(Palette.navy)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .padding(.horizontal, Space.m)
                        .padding(.vertical, Space.s)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                                .fill(Palette.sunken)
                        )

                    Button {
                        UIPasteboard.general.string = account.importAddress
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                            addressCopied = true
                        }
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            withAnimation { addressCopied = false }
                        }
                    } label: {
                        Image(systemName: addressCopied ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 14, weight: .semibold))
                            .frame(width: 42, height: 38)
                            .foregroundStyle(Palette.paper)
                            .background(
                                RoundedRectangle(cornerRadius: Radius.small, style: .continuous)
                                    .fill(addressCopied ? Palette.forest : Palette.navy)
                            )
                    }
                    .buttonStyle(Pressable())
                    .accessibilityLabel("Copy import address")
                }

                Text("Forward any booking email here and it becomes a draft for you to confirm.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)

                if model?.addressJustReset == true {
                    Text("This is your new address. The old one no longer accepts mail.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.forest)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Hairline()

                // A leaked inbound address is a spam funnel straight into someone's archive,
                // so replacing it has to be one tap away rather than a support request.
                Button {
                    showingResetConfirmation = true
                } label: {
                    HStack {
                        Text("Reset address")
                            .font(Type.callout)
                            .foregroundStyle(Palette.navy)
                        Spacer()
                        if model?.busyAction == .resetAddress {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Palette.navy)
                        }
                    }
                }
                .buttonStyle(.plain)
                .disabled(model?.busyAction != nil)
            }
            .padding(Space.l)
            .cardSurface()
        }
    }

    // MARK: Connections

    private var connections: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Connected accounts")

            // Status, not buttons. Each of these is a real integration that is not open
            // yet, and a row that looks tappable and is not is worse than one that reads
            // as a label.
            VStack(spacing: 0) {
                StatusRow(title: "Gmail", detail: "Find travel emails automatically", status: "In review")
                Hairline(inset: Space.l)
                StatusRow(title: "Booking.com", detail: "Sync your booking history", status: "Coming soon")
                Hairline(inset: Space.l)
                StatusRow(title: "Trip.com", detail: "Sync your booking history", status: "Coming soon")
            }
            .cardSurface()

            Text("You sign in on the provider's own screen. TREYN never asks for your password.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Privacy

    private var privacy: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Privacy and data")

            VStack(spacing: 0) {
                Row(title: "Export your archive",
                    detail: "Everything you have confirmed, as one JSON file",
                    value: isExporting ? "Preparing" : nil, chevron: !isExporting) {
                    exportArchive()
                }
                .disabled(isExporting)
                if let exportError {
                    Text(exportError)
                        .font(Type.caption)
                        .foregroundStyle(Palette.alert)
                        .padding(.horizontal, Space.l)
                        .padding(.bottom, Space.s)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let consent = model?.account?.aiConsent {
                    Hairline(inset: Space.l)
                    Row(
                        title: "Reading bookings with AI",
                        detail: LocalizedStringKey("Forwarded bookings are read by \(consent.provider)'s model"),
                        value: consent.granted ? "On" : "Off",
                        chevron: true,
                    ) {
                        if consent.granted { showingConsentOff = true } else { showingConsent = true }
                    }
                }
                Hairline(inset: Space.l)
                StatusRow(
                    title: "Stored documents",
                    detail: "Originals are deleted after 30 days",
                    status: "\(archive.journeys.count)",
                )
            }
            .cardSurface()
        }
        .sheet(isPresented: $showingConsent) {
            AIConsentView { _ in Task { await model?.load(force: true) } }
        }
        .confirmationDialog(
            "Stop reading bookings with AI?",
            isPresented: $showingConsentOff,
            titleVisibility: .visible,
        ) {
            Button("Turn off", role: .destructive) {
                Task {
                    do throws(APIError) {
                        _ = try await appSession.client.setAIConsent(granted: false)
                    } catch {
                        appSession.handleExpiry(error)
                    }
                    await model?.load(force: true)
                    await archive.load(using: appSession, force: true)
                }
            }
        } message: {
            Text("Bookings you forward from now on are kept, unread, until you turn it on again. Nothing already in your archive changes.")
        }
    }

    /// Fetch the archive and hand it to the share sheet.
    ///
    /// Downloaded rather than linked: a link would have to carry the session token in its
    /// query string, and a token in a URL ends up in browser history and server logs. The
    /// share sheet then lets the person put the file wherever they keep things — Files,
    /// mail, another app — which is what "your archive is yours" has to mean in practice.
    private func exportArchive() {
        Task {
            isExporting = true
            defer { isExporting = false }
            // Typed explicitly: `Task` widens a typed throw to `any Error`, and without
            // this the catch would silently stop being about APIError at all.
            do throws(APIError) {
                exportedFile = try await appSession.client.exportArchive()
            } catch {
                appSession.handleExpiry(error)
                exportError = error.message
            }
        }
    }

    // MARK: Support

    private var support: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Support")

            VStack(spacing: 0) {
                Row(title: "Help", detail: "Answers to what people ask most", value: nil, chevron: true) {
                    openURL(URL(string: "https://www.treyn.app/support")!)
                }
                Hairline(inset: Space.l)
                Row(title: "Contact us", detail: nil, value: nil, chevron: true) {
                    if let mail = supportMail { openURL(mail) }
                }
                Hairline(inset: Space.l)
                Row(title: "Terms", detail: nil, value: nil, chevron: true) {
                    openURL(URL(string: "https://www.treyn.app/terms")!)
                }
                Hairline(inset: Space.l)
                Row(title: "Privacy", detail: nil, value: nil, chevron: true) {
                    openURL(URL(string: "https://www.treyn.app/privacy")!)
                }
            }
            .cardSurface()

            // The credit the place data's licence asks for, where the other fine print is.
            Text("Place data: [GeoNames](https://www.geonames.org), CC BY 4.0, OurAirports and [Wikidata](https://www.wikidata.org).")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .tint(Palette.inkSecondary)
                .padding(.horizontal, Space.s)
        }
    }

    /// A message to support, marked when it comes from 777 so it is answered first — the
    /// priority support the plan promises, kept by the subject line anyone can read.
    private var supportMail: URL? {
        var components = URLComponents()
        components.scheme = "mailto"
        components.path = "support@treyn.app"
        let is777 = model?.account?.plan == "tier777"
        components.queryItems = [URLQueryItem(name: "subject", value: is777 ? "TREYN 777 support" : "TREYN support")]
        return components.url
    }

    // MARK: Sign out / delete

    private var signOutSection: some View {
        VStack(spacing: Space.m) {
            Button("Sign out") {
                Task {
                    await model?.signOut()
                    dismiss()
                }
            }
            .buttonStyle(SecondaryButtonStyle())
            .disabled(model?.busyAction != nil)

            Button("Delete account") {
                showingDeleteConfirmation = true
            }
            .font(Type.callout)
            .foregroundStyle(Palette.alert)
            .padding(.vertical, Space.s)
            .disabled(model?.busyAction != nil)

            if let message = model?.errorMessage, model?.account != nil {
                Text(message)
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Text("Deleting your account is different from cancelling your subscription. We'll show you how to do both.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Rows

/// One settings line that does something. Kept as a single component so every row in every
/// group lands on the same baselines and inner padding.
private struct Row: View {
    let title: LocalizedStringKey
    let detail: LocalizedStringKey?
    let value: LocalizedStringKey?
    var chevron: Bool = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Space.m) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(Type.callout)
                        .foregroundStyle(Palette.ink)
                    if let detail {
                        Text(detail)
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkTertiary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: Space.s)
                if let value {
                    Text(value)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
                if chevron {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                }
            }
            .padding(Space.l)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A line that reports something rather than offering an action.
///
/// Visually distinct from `Row` by having no chevron and not responding to a tap, so the
/// difference between "you can do this" and "here is how it stands" is legible before
/// anybody presses it.
private struct StatusRow: View {
    let title: LocalizedStringKey
    let detail: LocalizedStringKey?
    let status: String

    var body: some View {
        HStack(spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(Type.callout)
                    .foregroundStyle(Palette.ink)
                if let detail {
                    Text(detail)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: Space.s)
            Text(status)
                .font(Type.caption)
                .foregroundStyle(Palette.inkSecondary)
        }
        .padding(Space.l)
        .accessibilityElement(children: .combine)
    }
}

/// The system share sheet, for handing a file to wherever the person keeps things.
private struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// `sheet(item:)` needs an identity. A file URL is its own.
extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}
