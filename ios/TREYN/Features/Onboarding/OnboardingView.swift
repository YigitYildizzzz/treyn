import SwiftUI
import UserNotifications

/// What TREYN asks the first time somebody signs in on a phone: their name, for the card,
/// when the account has none yet; then permission to read their bookings with an AI model,
/// and to send notifications. Once, before there is a booking to read or a trip to remind
/// them of.
///
/// The name comes first, with the one tick the app will not open without — the Terms of
/// Use and the Privacy Policy, read and accepted. Those two are the required answers; the
/// permissions after them are not.
///
/// Both are optional and both say exactly what they are for. Reading a booking sends its
/// text to Anthropic, so the company is named and the limits are stated; the
/// notifications are listed by kind, and there are no others. "Continue" works with
/// either, both or neither, and each answer can be changed later: reading in Account,
/// notifications in the phone's Settings.
struct OnboardingView: View {
    var onDone: () -> Void

    @Environment(\.openURL) private var openURL
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var allowedReading = false
    @State private var savingReading = false
    @State private var readingError: String?
    @State private var notifications: UNAuthorizationStatus = .notDetermined

    private var provider: String { archive.aiConsent?.provider ?? "Anthropic" }
    /// Already allowed on another phone, or a moment ago on this one.
    private var readingIsOn: Bool { allowedReading || archive.aiConsent?.granted == true }

    private var hasName: Bool {
        !(appSession.session?.displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var acceptedTerms: Bool { appSession.session?.termsAccepted == true }

    /// The name and the tick come first, together; the permissions only once both are in.
    private var firstStepDone: Bool { hasName && acceptedTerms }

    /// Somebody this phone has already taken through all of it, back only because the terms
    /// changed. They are told what changed, and once they accept, the app opens again.
    private var backForNewTerms: Bool {
        hasName && appSession.session.map { OnboardingRecord.hasSeen($0.userId) } == true
    }

    var body: some View {
        Group {
            if firstStepDone { permissions } else { nameStep }
        }
        .pageBackground()
        .animation(.snappy(duration: 0.3), value: firstStepDone)
        .onChange(of: acceptedTerms) { _, accepted in
            if accepted && backForNewTerms { onDone() }
        }
        .task {
            notifications = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        }
    }

    private var nameStep: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                VStack(alignment: .leading, spacing: Space.s) {
                    Text(backForNewTerms ? "Our terms have changed" : "Your name")
                        .font(Type.display)
                        .foregroundStyle(Palette.ink)
                        .treynDisplayTracking()
                    Text(backForNewTerms
                        ? "What we read from the bookings you send is kept as your trip archive data. And we now count trips across everyone, in totals that never name anyone, to see how TREYN is used. Both are in the Terms of Use and the Privacy Policy below."
                        : "As it goes on your membership card, here and in Apple Wallet. You can change it in Account.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, Space.xxl)

                NameForm(
                    current: appSession.session?.displayName,
                    actionTitle: "Continue",
                    requireTerms: !acceptedTerms,
                    offersInvite: !backForNewTerms,
                ) { _ in }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxl)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
    }

    private var permissions: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                VStack(alignment: .leading, spacing: Space.s) {
                    Text("Before your first trip")
                        .font(Type.display)
                        .foregroundStyle(Palette.ink)
                        .treynDisplayTracking()
                    Text("Two questions. Both are optional, and you can change either answer later.")
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, Space.xxl)

                permission(
                    symbol: "text.viewfinder",
                    title: "Read your bookings, securely",
                    // Anthropic is named, not "our AI model": the booking leaves TREYN for
                    // them, and Apple (5.1.2) and data protection law both require saying so
                    // before permission is given.
                    text: "When you forward a booking, TREYN reads it with Claude, an AI model made by \(provider), over an encrypted connection. Only the bookings you send are read, and never to train the model. Without this, forwarded bookings wait, unread.",
                ) {
                    if readingIsOn {
                        allowed("Reading is on. Turn it off in Account at any time.")
                    } else {
                        Button {
                            Task { await allowReading() }
                        } label: {
                            HStack(spacing: Space.s) {
                                if savingReading { ProgressView().controlSize(.small) }
                                Text("Allow reading")
                            }
                        }
                        .buttonStyle(SecondaryButtonStyle())
                        .disabled(savingReading)
                        if let readingError {
                            Text(readingError)
                                .font(Type.caption)
                                .foregroundStyle(Palette.alert)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                permission(
                    symbol: "bell",
                    title: "Notifications",
                    text: "A note before each departure — flight, train, bus or ferry — a heads-up when an upcoming trip has a missing leg, say you land in Rome and the hotel is in Florence, a check when the way out and the way home were filed as two trips, and, once you are back, a question: how was it? Nothing else, and never marketing.",
                ) {
                    switch notifications {
                    case .authorized, .provisional, .ephemeral:
                        allowed("Notifications are on.")
                    case .denied:
                        Text("Off. You can turn them on in Settings › Notifications › TREYN.")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    default:
                        Button("Allow notifications") {
                            Task { await allowNotifications() }
                        }
                        .buttonStyle(SecondaryButtonStyle())
                    }
                }

                VStack(spacing: Space.m) {
                    Button("Continue", action: onDone)
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(savingReading)

                    Button("Privacy policy") {
                        openURL(URL(string: "https://www.treyn.app/privacy")!)
                    }
                    .font(Type.caption)
                    .tint(Palette.navy)
                }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxl)
        }
        .scrollIndicators(.hidden)
    }

    private func permission(
        symbol: String,
        title: LocalizedStringKey,
        text: LocalizedStringKey,
        @ViewBuilder answer: () -> some View,
    ) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: Space.s) {
                Image(systemName: symbol)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Palette.navy)
                Text(title)
                    .font(Type.section)
                    .foregroundStyle(Palette.ink)
            }
            Text(text)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
            answer()
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    /// Navy and ink rather than forest green: forest is one colour in both appearances, and
    /// on the dark surface it all but disappears.
    private func allowed(_ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(Palette.navy)
            Text(text)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(Type.callout)
    }

    private func allowReading() async {
        savingReading = true
        readingError = nil
        defer { savingReading = false }
        do throws(APIError) {
            _ = try await appSession.client.setAIConsent(granted: true)
            allowedReading = true
            // Anything forwarded before now is read from this moment; the list should say so.
            await archive.load(using: appSession, force: true)
        } catch {
            appSession.handleExpiry(error)
            readingError = error.message
        }
    }

    /// The system's own question, asked only after this screen has said what it is for.
    /// No badge: there is no count in TREYN worth a red dot on the home screen.
    private func allowNotifications() async {
        let center = UNUserNotificationCenter.current()
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
        notifications = await center.notificationSettings().authorizationStatus
        // Trips already in the archive get theirs now, not at the next refresh.
        await TripNotifications.refresh(journeys: archive.journeys, using: appSession)
    }
}
