import SwiftUI

/// Choosing a card's look and sending it.
///
/// The Night card is free on every plan, because a shared card is how most people will
/// first hear of TREYN. Plus adds the other designs; they are shown to everybody, marked,
/// so the offer is the thing itself rather than a description of it.
struct ShareCardSheet: View {
    let summary: TravelSummary
    let title: String
    let hasPlus: Bool
    var onPlansClosed: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var design: CardDesign = .night
    @State private var image: UIImage?
    @State private var showingPlans = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Space.l) {
                    ShareCardView(summary: summary, title: title, design: design)
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .shadow(color: .black.opacity(0.18), radius: 16, y: 8)
                        .padding(.top, Space.m)

                    HStack(spacing: Space.m) {
                        ForEach(CardDesign.allCases) { option in
                            designChip(option)
                        }
                    }

                    if let image {
                        ShareLink(
                            item: Image(uiImage: image),
                            preview: SharePreview(title, image: Image(uiImage: image)),
                        ) {
                            Label("Share", systemImage: "square.and.arrow.up")
                        }
                        .buttonStyle(PrimaryButtonStyle())
                    }

                    Text("Figures count trips backed by a booking. Trips added by hand are drawn on the map but not counted, so a card is only ever as big as the travel behind it.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, Space.gutter)
                .padding(.bottom, Space.xxl)
            }
            .background(Palette.paper)
            .navigationTitle("Share")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { dismiss() }
                }
            }
            .task(id: design) {
                image = ShareCardView.render(summary: summary, title: title, design: design)
            }
            .sheet(isPresented: $showingPlans, onDismiss: onPlansClosed) {
                PlansView()
            }
        }
    }

    private func designChip(_ option: CardDesign) -> some View {
        let locked = option.isPlus && !hasPlus
        return Button {
            if locked { showingPlans = true } else { design = option }
        } label: {
            VStack(spacing: Space.xs) {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(option.background)
                    .frame(width: 54, height: 40)
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(design == option ? Palette.navy : Palette.rule, lineWidth: design == option ? 2 : 1),
                    )
                    .overlay {
                        if locked {
                            Image(systemName: "lock.fill")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(option.accent)
                        }
                    }
                HStack(spacing: 3) {
                    Text(option.name)
                    if locked { Text("Plus").foregroundStyle(Palette.brass) }
                }
                .font(Type.caption)
                .foregroundStyle(Palette.inkSecondary)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(locked ? Text("\(Text(option.name)), comes with Plus") : Text(option.name))
    }
}
