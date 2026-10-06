import SwiftUI

struct RootView: View {
    @Environment(AppSession.self) private var appSession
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
        // Once per person on this phone, over the archive rather than before it, so what
        // they are being asked about is right behind the question.
        .fullScreenCover(isPresented: $showingOnboarding) {
            OnboardingView {
                if let userId = appSession.session?.userId { OnboardingRecord.markSeen(userId) }
                showingOnboarding = false
            }
        }
        .task(id: appSession.session?.userId) {
            guard let userId = appSession.session?.userId else { return }
            showingOnboarding = !OnboardingRecord.hasSeen(userId)
        }
    }
}

#Preview {
    RootView().environment(Archive()).environment(AppSession())
}
