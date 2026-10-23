import SwiftUI

struct RootView: View {
    @Environment(AppSession.self) private var appSession
    @Environment(Archive.self) private var archive
    @Environment(\.scenePhase) private var scenePhase
    @Environment(NotificationRouter.self) private var router
    @State private var selection: Destination = .journeys
    @State private var isImporting = false
    @State private var showingOnboarding = false

    /// Named `Destination` rather than `Tab` so it doesn't shadow SwiftUI's own `Tab`.
    enum Destination: Hashable { case journeys, atlas, card }

    var body: some View {
        TabView(selection: $selection) {
            Tab("Journeys", systemImage: "list.bullet.below.rectangle", value: Destination.journeys) {
                JourneysView(isImporting: $isImporting)
            }
            Tab("Atlas", systemImage: "globe.europe.africa", value: Destination.atlas) {
                AtlasView()
            }
            Tab("Card", systemImage: "creditcard", value: Destination.card) {
                MembershipCardView()
            }
        }
        .sheet(isPresented: $isImporting) {
            ImportFlowView()
        }
        // Back in the app, or back online: a saved copy or an old list is fetched again.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await archive.refreshIfStale(using: appSession) } }
        }
        .task {
            for await online in Connectivity.changes() where online {
                await archive.refreshIfStale(using: appSession)
            }
        }
        // Once per person on this phone, over the archive rather than before it, so what
        // they are being asked about is right behind the question. Again whenever the
        // account has no name yet or the terms are not accepted.
        .fullScreenCover(isPresented: $showingOnboarding) {
            OnboardingView {
                if let userId = appSession.session?.userId { OnboardingRecord.markSeen(userId) }
                showingOnboarding = false
            }
        }
        .onChange(of: router.journeyToOpen) { _, id in
            if id != nil { selection = .journeys }
        }
        .task(id: appSession.session?.userId) {
            guard let userId = appSession.session?.userId else { return }
            // Seen before or not, it comes back while the account has no name or has not
            // accepted the current terms: the card needs the one, the app the other.
            let named = !(appSession.session?.displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let accepted = appSession.session?.termsAccepted == true
            showingOnboarding = !OnboardingRecord.hasSeen(userId) || !named || !accepted
            // Accepted here once, but the terms may have changed since: only the server knows.
            if accepted, let account = try? await appSession.client.account(), account.termsAccepted == false {
                appSession.markTermsOutdated()
                showingOnboarding = true
            }
        }
    }
}

#Preview {
    RootView().environment(Archive()).environment(AppSession()).environment(NotificationRouter())
}
