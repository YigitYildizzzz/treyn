import SwiftUI

struct RootView: View {
    @State private var selection: Destination = .journeys
    @State private var isImporting = false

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
    }
}

#Preview {
    RootView().environment(Archive())
}
