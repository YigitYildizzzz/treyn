import SwiftUI

/// "Same trip?" — the way out and the way home, filed as two journeys because their
/// emails came a week apart.
///
/// Asked, never done silently: two trips to the same city a week apart are as real as one
/// long one, and only the person knows which this was. A "keep apart" is remembered by the
/// server, so the question does not come back on this phone or another.
struct MergeSuggestionCard: View {
    let suggestion: MergeSuggestionDTO

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @State private var working = false
    @State private var message: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                Image(systemName: "arrow.triangle.merge")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.navy)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Same trip?")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text("\(suggestion.first.title) on \(Fmt.dayMonth(suggestion.first.startsAt)) and \(suggestion.second.title) on \(Fmt.dayMonth(suggestion.second.startsAt)) look like the way out and the way home.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if let message {
                Text(message)
                    .font(Type.caption)
                    .foregroundStyle(Palette.alert)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: Space.m) {
                Button("Keep apart") {
                    Task { await archive.keepApart(suggestion, using: appSession) }
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(working)

                Button {
                    working = true
                    message = nil
                    Task {
                        message = await archive.merge(suggestion, using: appSession)
                        working = false
                    }
                } label: {
                    HStack(spacing: Space.s) {
                        if working { ProgressView().controlSize(.small).tint(.white) }
                        Text("Make it one trip")
                    }
                }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(working)
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.navy.opacity(0.07))
        )
    }
}
