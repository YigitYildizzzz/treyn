import SwiftUI
import UserNotifications

/// What TREYN asks for the first time somebody signs in on a phone: permission to read
/// their bookings with an AI model, and to send notifications. Together, once, before
/// there is a booking to read or a trip to remind them of.
///
/// Both are optional and both say exactly what they are for. Reading a booking sends its
/// text to Anthropic, so the company is named and the limits are stated; the
/// notifications are three kinds, listed, and there are no others. "Continue" works with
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

    var body: some View {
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
                    title: "Read your bookings",
                    text: "When you forward a booking, its text goes to \(provider), the company that makes the Claude AI model, to read the travel details out of it. Only the bookings you send, and \(provider) may not use them to train its models. Without this, forwarded bookings wait, unread.",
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
                    text: "A note before each flight, a heads-up when a trip is missing a connection — no way from the airport to the hotel, say — and, once you are back, a question: how was it? Nothing else, and never marketing.",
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
        .background(Palette.paper)
        .scrollIndicators(.hidden)
        .task {
            notifications = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        }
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
    }
}
