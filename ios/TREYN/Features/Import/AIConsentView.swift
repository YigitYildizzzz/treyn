import SwiftUI

/// Asking before any booking is read by an AI model.
///
/// Reading a booking means sending its text to Anthropic. That is somebody's travel going
/// to a third party, so it is asked for plainly, once, with the company named and the
/// limits stated — and "Not now" is a real answer: bookings forwarded meanwhile are kept,
/// unread, and nothing is counted against the allowance.
struct AIConsentView: View {
    /// Called with the answer once the server has it.
    var onAnswered: (Bool) -> Void = { _ in }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @State private var saving = false
    @State private var message: String?

    private var provider: String { archive.aiConsent?.provider ?? "Anthropic" }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    VStack(alignment: .leading, spacing: Space.s) {
                        Image(systemName: "text.viewfinder")
                            .font(.system(size: 28, weight: .medium))
                            .foregroundStyle(Palette.navy)
                        Text("Reading your bookings")
                            .font(Type.display)
                            .foregroundStyle(Palette.ink)
                            .treynDisplayTracking()
                        Text("When you forward a booking, TREYN sends the text of that email or document to \(provider), the company that makes the Claude AI model, to read the travel details out of it. What it finds comes back to you as a draft to check.")
                            .font(Type.callout)
                            .foregroundStyle(Palette.inkSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    VStack(alignment: .leading, spacing: Space.m) {
                        point("doc.text", "Only the bookings you send us. Nothing else from your archive or your phone.")
                        point("brain", "\(provider) may not use them to train its models.")
                        point("switch.2", "You can turn this off in Account at any time. Bookings forwarded while it is off wait, unread, and don't count against your allowance.")
                    }
                    .padding(Space.l)
                    .cardSurface()

                    VStack(spacing: Space.m) {
                        Button {
                            Task { await answer(true) }
                        } label: {
                            HStack(spacing: Space.s) {
                                if saving { ProgressView().controlSize(.small).tint(.white) }
                                Text("Allow")
                            }
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        .disabled(saving)

                        Button("Not now") { dismiss() }
                            .buttonStyle(SecondaryButtonStyle())
                            .disabled(saving)

                        if let message {
                            Text(message)
                                .font(Type.caption)
                                .foregroundStyle(Palette.alert)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Button("Privacy policy") {
                            openURL(URL(string: "https://www.treyn.app/privacy")!)
                        }
                        .font(Type.caption)
                        .tint(Palette.navy)
                    }
                }
                .padding(.horizontal, Space.gutter)
                .padding(.vertical, Space.xl)
            }
            .background(Palette.paper)
            .scrollIndicators(.hidden)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }
                }
            }
        }
    }

    private func point(_ symbol: String, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .top, spacing: Space.m) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.navy)
                .frame(width: 22)
            Text(text)
                .font(Type.callout)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func answer(_ granted: Bool) async {
        saving = true
        message = nil
        defer { saving = false }
        do throws(APIError) {
            _ = try await appSession.client.setAIConsent(granted: granted)
            // What was waiting is being read now; the list should show it.
            await archive.load(using: appSession, force: true)
            onAnswered(granted)
            dismiss()
        } catch {
            appSession.handleExpiry(error)
            message = error.message
        }
    }
}
